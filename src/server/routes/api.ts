import { Hono } from 'hono';
import { context, reddit, redis } from '@devvit/web/server';
import type {
  CommentRequest,
  CommentResponse,
  ErrorResponse,
  InitResponse,
  Prefs,
  PrefsRequest,
  PrefsResponse,
  PrintRequest,
  PrintResponse,
  ResultRequest,
  ResultResponse,
} from '../../shared/api';
import { findEdition, utcDay } from '../../shared/editions';
import type { EditionStats, LineKind, PlayResult, Streak } from '../../shared/types';
import { editionFromPostData } from '../core/post';

export const api = new Hono();

const EMPTY_STREAK: Streak = { current: 0, best: 0, lastDay: null };

const readJson = async <T>(key: string, fallback: T): Promise<T> => {
  const raw = await redis.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
};

const readStats = async (editionId: string): Promise<EditionStats> => {
  const h = await redis.hGetAll(`stats:${editionId}`);
  const plays = Number(h.plays ?? 0);
  const sum = Number(h.sum10 ?? 0) / 10;
  return {
    plays,
    average: plays ? Math.round((sum / plays) * 100) / 100 : 0,
    distribution: [0, 1, 2, 3].map((i) => Number(h[`d${i}`] ?? 0)) as EditionStats['distribution'],
  };
};

const EMPTY_PREFS: Prefs = { intro: false, sound: null, practice: {} };

/** One hash per player: `intro`, `sound`, and a `p:<editionId>` field for each practice best. */
const readPrefs = async (userId: string | undefined): Promise<Prefs> => {
  if (!userId) return EMPTY_PREFS;
  const h = await redis.hGetAll(`prefs:${userId}`);
  const practice: Record<string, number> = {};
  for (const [k, v] of Object.entries(h)) if (k.startsWith('p:') && Number.isFinite(Number(v))) practice[k.slice(2)] = Number(v);
  const s = h.sound;
  return { intro: h.intro === '1', sound: s === 'all' || s === 'sfx' || s === 'off' ? s : null, practice };
};

/** A filed print is kept for this long, then Redis drops it. */
const PRINT_TTL = 60 * 86_400;
const PRINT_MAX = 400_000;

const yesterday = (day: string) => utcDay(new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000));

/** Validates the client-reported result shape and clamps every number. */
const sanitize = (r: PlayResult, editionId: string): PlayResult | null => {
  const ed = findEdition(editionId);
  if (!ed || !r || r.editionId !== editionId || !Array.isArray(r.steps)) return null;
  // the work order the player wrote, the treatment steps, then the year they dated it to
  const kinds: LineKind[] = ['diagnose', ...ed.steps.map((s) => s.kind), 'date'];
  const steps = kinds.flatMap((kind) => {
    const found = r.steps.find((x) => x && x.kind === kind);
    if (!found && (kind === 'diagnose' || kind === 'date')) return [];
    return [
      {
        kind,
        stars: Math.max(0, Math.min(3, Math.round(Number(found?.stars ?? 0)))),
        note: String(found?.note ?? '').slice(0, 240),
      },
    ];
  });
  const grade = Math.round((steps.reduce((a, s) => a + s.stars, 0) / steps.length) * 10) / 10;
  const year = Math.round(Number(r.guessYear));
  return { editionId, grade, steps, finishedAt: Date.now(), ...(year >= 1800 && year <= 2100 ? { guessYear: year } : {}) };
};

api.get('/init', async (c) => {
  const { postId, userId, postData } = context;
  const { edition, playDay } = editionFromPostData(postData);
  try {
    const [username, result, streak, stats, prefs] = await Promise.all([
      reddit.getCurrentUsername(),
      userId ? readJson<PlayResult | null>(`result:${edition.id}:${userId}`, null) : Promise.resolve(null),
      userId ? readJson<Streak>(`streak:${userId}`, EMPTY_STREAK) : Promise.resolve(EMPTY_STREAK),
      readStats(edition.id),
      readPrefs(userId),
    ]);
    return c.json<InitResponse>({
      type: 'init',
      postId: postId ?? null,
      editionId: edition.id,
      playDay,
      username: username ?? null,
      result,
      streak,
      stats,
      prefs,
    });
  } catch (error) {
    console.error('init failed', error);
    return c.json<ErrorResponse>({ status: 'error', message: 'Could not load the archive.' }, 500);
  }
});

api.post('/result', async (c) => {
  const { userId, postData } = context;
  if (!userId) return c.json<ErrorResponse>({ status: 'error', message: 'Log in to file a result.' }, 401);
  const body = await c.req.json<ResultRequest>();
  const { edition, playDay } = editionFromPostData(postData);
  const result = sanitize(body.result, edition.id);
  if (!result) return c.json<ErrorResponse>({ status: 'error', message: 'Bad result.' }, 400);

  const key = `result:${edition.id}:${userId}`;
  // First result wins; retries and second tabs get the stored one back.
  const stored = await redis.set(key, JSON.stringify(result), { nx: true });
  if (!stored) {
    const [prior, streak, stats] = await Promise.all([
      readJson<PlayResult>(key, result),
      readJson<Streak>(`streak:${userId}`, EMPTY_STREAK),
      readStats(edition.id),
    ]);
    return c.json<ResultResponse>({ type: 'result', accepted: false, result: prior, streak, stats });
  }

  const prev = await readJson<Streak>(`streak:${userId}`, EMPTY_STREAK);
  // Streaks count consecutive UTC days on which a daily post was filed.
  const today = playDay <= utcDay() ? playDay : utcDay();
  let streak = prev;
  if (prev.lastDay !== today) {
    const current = prev.lastDay === yesterday(today) ? prev.current + 1 : 1;
    streak = { current, best: Math.max(prev.best, current), lastDay: today };
    await redis.set(`streak:${userId}`, JSON.stringify(streak));
  }
  await Promise.all([
    redis.hIncrBy(`stats:${edition.id}`, 'plays', 1),
    redis.hIncrBy(`stats:${edition.id}`, 'sum10', Math.round(result.grade * 10)),
    redis.hIncrBy(`stats:${edition.id}`, `d${Math.max(0, Math.min(3, Math.round(result.grade)))}`, 1),
  ]);
  const stats = await readStats(edition.id);
  return c.json<ResultResponse>({ type: 'result', accepted: true, result, streak, stats });
});

api.post('/prefs', async (c) => {
  const { userId } = context;
  if (!userId) return c.json<ErrorResponse>({ status: 'error', message: 'Log in to save settings.' }, 401);
  const body = await c.req.json<PrefsRequest>();
  const key = `prefs:${userId}`;
  const fields: Record<string, string> = {};
  if (body.intro === true) fields.intro = '1';
  if (body.sound === 'all' || body.sound === 'sfx' || body.sound === 'off') fields.sound = body.sound;
  const ed = findEdition(body.practice?.editionId);
  const grade = Number(body.practice?.grade);
  if (ed && Number.isFinite(grade)) {
    const field = `p:${ed.id}`;
    const best = Number((await redis.hGet(key, field)) ?? 0);
    fields[field] = String(Math.max(best, Math.max(0, Math.min(3, Math.round(grade * 10) / 10))));
  }
  if (Object.keys(fields).length) await redis.hSet(key, fields);
  return c.json<PrefsResponse>({ type: 'prefs', prefs: await readPrefs(userId) });
});

api.get('/print', async (c) => {
  const { userId, postData } = context;
  const { edition } = editionFromPostData(postData);
  const url = userId ? await redis.get(`print:${edition.id}:${userId}`) : null;
  return c.json<PrintResponse>({ type: 'print', url: url ?? null });
});

api.post('/print', async (c) => {
  const { userId, postData } = context;
  if (!userId) return c.json<ErrorResponse>({ status: 'error', message: 'Log in to keep a print.' }, 401);
  const { url } = await c.req.json<PrintRequest>();
  if (typeof url !== 'string' || !url.startsWith('data:image/jpeg;base64,') || url.length > PRINT_MAX) {
    return c.json<ErrorResponse>({ status: 'error', message: 'Bad print.' }, 400);
  }
  const { edition } = editionFromPostData(postData);
  const key = `print:${edition.id}:${userId}`;
  // only a player who has filed this print keeps a copy of it, and the first copy stays
  if (!(await redis.get(`result:${edition.id}:${userId}`))) return c.json<ErrorResponse>({ status: 'error', message: 'File the print first.' }, 409);
  const stored = await redis.set(key, url, { nx: true });
  if (stored) await redis.expire(key, PRINT_TTL);
  return c.json<PrintResponse>({ type: 'print', url: stored ? url : ((await redis.get(key)) ?? null) });
});

api.post('/comment', async (c) => {
  const { postId, userId } = context;
  if (!postId || !userId) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Log in to comment.' }, 401);
  const { text } = await c.req.json<CommentRequest>();
  const body = String(text ?? '').slice(0, 600).trim();
  if (!body) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Nothing to post.' }, 400);
  // one result comment per player per post, also after the game is reopened
  const key = `commented:${postId}:${userId}`;
  const claimed = await redis.set(key, '1', { nx: true });
  if (!claimed) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Already posted to the discussion' }, 409);
  try {
    await reddit.submitComment({ id: postId, text: body, runAs: 'USER' });
    return c.json<CommentResponse>({ type: 'comment', ok: true });
  } catch (error) {
    await redis.del(key);
    console.error('comment failed', error);
    return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Reddit did not accept the comment.' }, 500);
  }
});

import { Hono } from 'hono';
import { context, reddit, redis } from '@devvit/web/server';
import type {
  CommentRequest,
  CommentResponse,
  DraftRequest,
  DraftResponse,
  ErrorResponse,
  InitResponse,
  Prefs,
  PrefsRequest,
  PrefsResponse,
  PrintRequest,
  PrintResponse,
  ResultRequest,
  ResultResponse,
  RevealRequest,
  RevealResponse,
} from '../../shared/api';
import { dateLine, findEntry, utcDay } from '../../shared/editions';
import type { Draft, EditionStats, LineKind, PlayResult, StepResult, Streak } from '../../shared/types';
import { CATALOG_ROWS } from '../../shared/catalog';
import { editionFromPostData } from '../core/post';
import { SEALED } from '../core/sealed';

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

/**
 * Everything stored under a player's id expires 30 days after it was last written.
 * Devvit has no account-deletion event, so expiry is how a deleted account's id leaves Redis.
 */
const USER_TTL = 30 * 86_400;
const userExpiry = () => new Date(Date.now() + USER_TTL * 1000);

/**
 * Records written before expiry was added have none. Redis here cannot list keys, so each player's
 * own records are given one when that player next opens a post: every edition's result and kept
 * print, the streak, the settings and this post's comment marker.
 *
 * A player with no streak has never filed a print and has nothing to sweep, so a new player pays
 * for two reads. The sweep is marked done only after it finishes, and a failure never reaches the
 * caller: the game loads either way and the sweep is tried again on the next visit.
 */
const backfillExpiry = async (userId: string, postId: string | undefined): Promise<void> => {
  try {
    const [done, streak] = await Promise.all([redis.get(`swept:${userId}`), redis.get(`streak:${userId}`)]);
    if (done || !streak) return;
    const keys = [
      `streak:${userId}`,
      `prefs:${userId}`,
      ...(postId ? [`commented:${postId}:${userId}`] : []),
      ...CATALOG_ROWS.flatMap(([id]) => [`result:${id}:${userId}`, `print:${id}:${userId}`]),
    ];
    for (let i = 0; i < keys.length; i += 100) {
      await Promise.all(keys.slice(i, i + 100).map((k) => redis.expire(k, USER_TTL)));
    }
    await redis.set(`swept:${userId}`, '1', { expiration: userExpiry() });
  } catch (error) {
    console.error('expiry backfill failed', error);
  }
};

/** A filed print is kept for this long, then Redis drops it. */
const PRINT_TTL = 30 * 86_400;
const PRINT_MAX = 400_000;

/** A half-finished print is kept for three days, and only if its action log is a reasonable size. */
const DRAFT_TTL = 3 * 86_400;
const DRAFT_MAX = 1_500_000;

const yesterday = (day: string) => utcDay(new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000));

const validYear = (v: unknown): number | null => {
  const year = Math.round(Number(v));
  return year >= 1800 && year <= 2100 ? year : null;
};

/** Year and title of the prints a player has practised: enough to label their folders. */
const knownFrom = (practice: Record<string, number>): InitResponse['known'] => {
  const known: InitResponse['known'] = {};
  for (const id of Object.keys(practice)) {
    const rec = SEALED[id];
    if (rec) known[id] = { year: rec.year, title: rec.title };
  }
  return known;
};

/**
 * Validates the client-reported result shape and clamps every number.
 * The dating line is not taken from the client: the browser never has the year, so it is worked out here.
 */
const sanitize = (r: PlayResult, editionId: string): PlayResult | null => {
  const ed = findEntry(editionId);
  if (!ed || !r || r.editionId !== editionId || !Array.isArray(r.steps)) return null;
  // the work order the player wrote, the treatment steps, then the year they dated it to
  const kinds: LineKind[] = ['diagnose', ...ed.steps, 'date'];
  const year = validYear(r.guessYear);
  const actual = SEALED[editionId]?.year;
  const steps = kinds.flatMap((kind): StepResult[] => {
    if (kind === 'date') return year !== null && actual !== undefined ? [dateLine(year, actual)] : [];
    const found = r.steps.find((x) => x && x.kind === kind);
    if (!found && kind === 'diagnose') return [];
    return [
      {
        kind,
        stars: Math.max(0, Math.min(3, Math.round(Number(found?.stars ?? 0)))),
        note: String(found?.note ?? '').slice(0, 240),
      },
    ];
  });
  const grade = Math.round((steps.reduce((a, s) => a + s.stars, 0) / steps.length) * 10) / 10;
  return { editionId, grade, steps, finishedAt: Date.now(), ...(year !== null ? { guessYear: year } : {}), ...(r.blind === true ? { blind: true } : {}) };
};

api.get('/init', async (c) => {
  const { postId, userId, postData } = context;
  const { edition, playDay } = editionFromPostData(postData);
  try {
    const [username, result, streak, stats, prefs, draft] = await Promise.all([
      reddit.getCurrentUsername(),
      userId ? readJson<PlayResult | null>(`result:${edition.id}:${userId}`, null) : Promise.resolve(null),
      userId ? readJson<Streak>(`streak:${userId}`, EMPTY_STREAK) : Promise.resolve(EMPTY_STREAK),
      readStats(edition.id),
      readPrefs(userId),
      userId ? readJson<Draft | null>(`draft:${edition.id}:${userId}`, null) : Promise.resolve(null),
      // alongside the reads, not ahead of them
      userId ? backfillExpiry(userId, postId) : Promise.resolve(),
    ]);
    return c.json<InitResponse>({
      type: 'init',
      postId: postId ?? null,
      editionId: edition.id,
      playDay,
      username: username ?? null,
      result,
      draft: result ? null : draft,
      // the record is released only to a player who has already filed this print
      record: result ? (SEALED[edition.id] ?? null) : null,
      known: knownFrom(prefs.practice),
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
  const stored = await redis.set(key, JSON.stringify(result), { nx: true, expiration: userExpiry() });
  if (!stored) {
    const [prior, streak, stats] = await Promise.all([
      readJson<PlayResult>(key, result),
      readJson<Streak>(`streak:${userId}`, EMPTY_STREAK),
      readStats(edition.id),
    ]);
    return c.json<ResultResponse>({ type: 'result', accepted: false, result: prior, record: SEALED[edition.id] ?? null, streak, stats });
  }

  await redis.del(`draft:${edition.id}:${userId}`);
  const prev = await readJson<Streak>(`streak:${userId}`, EMPTY_STREAK);
  // Streaks count consecutive UTC days on which a daily post was filed.
  const today = playDay <= utcDay() ? playDay : utcDay();
  let streak = prev;
  if (prev.lastDay !== today) {
    const current = prev.lastDay === yesterday(today) ? prev.current + 1 : 1;
    streak = { current, best: Math.max(prev.best, current), lastDay: today };
    await redis.set(`streak:${userId}`, JSON.stringify(streak), { expiration: userExpiry() });
  }
  // an active player keeps their streak and settings: filing a print renews both
  await Promise.all([redis.expire(`streak:${userId}`, USER_TTL), redis.expire(`prefs:${userId}`, USER_TTL)]);
  await Promise.all([
    redis.hIncrBy(`stats:${edition.id}`, 'plays', 1),
    redis.hIncrBy(`stats:${edition.id}`, 'sum10', Math.round(result.grade * 10)),
    redis.hIncrBy(`stats:${edition.id}`, `d${Math.max(0, Math.min(3, Math.round(result.grade)))}`, 1),
  ]);
  const stats = await readStats(edition.id);
  return c.json<ResultResponse>({ type: 'result', accepted: true, result, record: SEALED[edition.id] ?? null, streak, stats });
});

/** Keeps a daily print the player has started, so reopening the post picks it up at the same step. */
api.post('/draft', async (c) => {
  const { userId, postData } = context;
  if (!userId) return c.json<ErrorResponse>({ status: 'error', message: 'Log in to keep your place.' }, 401);
  const { edition } = editionFromPostData(postData);
  const { draft } = await c.req.json<DraftRequest>();
  const raw = JSON.stringify(draft ?? null);
  // the bench checks the draft when it loads it; here only its owner, its print and its size are checked
  if (!draft || draft.editionId !== edition.id || !Array.isArray(draft.ops) || raw.length > DRAFT_MAX) {
    return c.json<DraftResponse>({ type: 'draft', saved: false });
  }
  if (await redis.get(`result:${edition.id}:${userId}`)) return c.json<DraftResponse>({ type: 'draft', saved: false });
  const key = `draft:${edition.id}:${userId}`;
  await redis.set(key, raw);
  await redis.expire(key, DRAFT_TTL);
  return c.json<DraftResponse>({ type: 'draft', saved: true });
});

/** Practice on an older print: the player's guess comes up, the record and the dating line go back. */
api.post('/reveal', async (c) => {
  const { userId, postData } = context;
  const body = await c.req.json<RevealRequest>();
  const ed = findEntry(body.editionId);
  const record = ed ? SEALED[ed.id] : undefined;
  if (!ed || !record) return c.json<ErrorResponse>({ status: 'error', message: 'Unknown print.' }, 404);
  // the print of this post is the daily: its record is released by filing it, not by asking here
  const { edition } = editionFromPostData(postData);
  if (ed.id === edition.id && !(userId && (await redis.get(`result:${edition.id}:${userId}`)))) {
    return c.json<ErrorResponse>({ status: 'error', message: 'File the print first.' }, 409);
  }
  const year = validYear(body.guessYear);
  return c.json<RevealResponse>({ type: 'reveal', record, date: year !== null ? dateLine(year, record.year) : null });
});

api.post('/prefs', async (c) => {
  const { userId } = context;
  if (!userId) return c.json<ErrorResponse>({ status: 'error', message: 'Log in to save settings.' }, 401);
  const body = await c.req.json<PrefsRequest>();
  const key = `prefs:${userId}`;
  const fields: Record<string, string> = {};
  if (body.intro === true) fields.intro = '1';
  if (body.sound === 'all' || body.sound === 'sfx' || body.sound === 'off') fields.sound = body.sound;
  const ed = findEntry(body.practice?.editionId);
  const grade = Number(body.practice?.grade);
  if (ed && Number.isFinite(grade)) {
    const field = `p:${ed.id}`;
    const best = Number((await redis.hGet(key, field)) ?? 0);
    fields[field] = String(Math.max(best, Math.max(0, Math.min(3, Math.round(grade * 10) / 10))));
  }
  if (Object.keys(fields).length) {
    await redis.hSet(key, fields);
    await redis.expire(key, USER_TTL);
  }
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
  const stored = await redis.set(key, url, { nx: true, expiration: new Date(Date.now() + PRINT_TTL * 1000) });
  return c.json<PrintResponse>({ type: 'print', url: stored ? url : ((await redis.get(key)) ?? null) });
});

const isCommentId = (id: string): id is `t1_${string}` => id.startsWith('t1_');

/**
 * The post's stickied "results" comment, made by the app the first time a player posts a result.
 * A score is only ever posted as a reply to a comment that is stickied: if there is none and one
 * cannot be made and stickied, this returns null and nothing is posted.
 */
const scoreThread = async (postId: `t3_${string}`): Promise<`t1_${string}` | null> => {
  const key = `scores:${postId}`;
  const known = await redis.get(key);
  if (known && isCommentId(known)) {
    try {
      const thread = await reddit.getCommentById(known);
      if (thread.removed) return null;
      // a moderator may have unstickied it since
      if (!thread.stickied) await thread.distinguish(true);
      return known;
    } catch (error) {
      console.error('results comment unavailable', error);
      return null;
    }
  }
  // one maker at a time: a second sticky would unseat the first
  const mine = await redis.set(key, 'pending', { nx: true, expiration: new Date(Date.now() + 60_000) });
  if (!mine) return null;
  try {
    const thread = await reddit.submitComment({
      id: postId,
      text: 'Results for this print. Players who choose "Comment my score" in the game reply here. No years, no spoilers.',
    });
    try {
      await thread.distinguish(true);
    } catch (error) {
      await thread.delete();
      throw error;
    }
    // recorded only once it is stickied
    await redis.set(key, thread.id);
    return thread.id;
  } catch (error) {
    await redis.del(key);
    console.error('could not make the stickied results comment', error);
    return null;
  }
};

api.post('/comment', async (c) => {
  const { postId, userId } = context;
  if (!postId || !userId) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Log in to comment.' }, 401);
  const { text } = await c.req.json<CommentRequest>();
  const body = String(text ?? '').slice(0, 600).trim();
  if (!body) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Nothing to post.' }, 400);
  // one result comment per player per post, also after the game is reopened
  const key = `commented:${postId}:${userId}`;
  const claimed = await redis.set(key, '1', { nx: true, expiration: userExpiry() });
  if (!claimed) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Already posted to the discussion' }, 409);
  try {
    // Reddit asks for score comments to sit under one stickied comment, out of the way of the discussion
    const thread = await scoreThread(postId);
    if (!thread) {
      // no stickied parent, no public score: the player still has Share to copy it
      await redis.del(key);
      return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'The results comment is not available. Use Share to copy your score.' }, 503);
    }
    await reddit.submitComment({ id: thread, text: body, runAs: 'USER' });
    return c.json<CommentResponse>({ type: 'comment', ok: true });
  } catch (error) {
    await redis.del(key);
    console.error('comment failed', error);
    return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Reddit did not accept the comment.' }, 500);
  }
});

import { Hono } from 'hono';
import { context, reddit, redis } from '@devvit/web/server';
import type { CommentRequest, CommentResponse, ErrorResponse, InitResponse, ResultRequest, ResultResponse } from '../../shared/api';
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
    const [username, result, streak, stats] = await Promise.all([
      reddit.getCurrentUsername(),
      userId ? readJson<PlayResult | null>(`result:${edition.id}:${userId}`, null) : Promise.resolve(null),
      userId ? readJson<Streak>(`streak:${userId}`, EMPTY_STREAK) : Promise.resolve(EMPTY_STREAK),
      readStats(edition.id),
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

api.post('/comment', async (c) => {
  const { postId, userId } = context;
  if (!postId || !userId) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Log in to comment.' }, 401);
  const { text } = await c.req.json<CommentRequest>();
  const body = String(text ?? '').slice(0, 600).trim();
  if (!body) return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Nothing to post.' }, 400);
  try {
    await reddit.submitComment({ id: postId, text: body, runAs: 'USER' });
    return c.json<CommentResponse>({ type: 'comment', ok: true });
  } catch (error) {
    console.error('comment failed', error);
    return c.json<CommentResponse>({ type: 'comment', ok: false, message: 'Reddit did not accept the comment.' }, 500);
  }
});

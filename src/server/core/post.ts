import { context, reddit, redis } from '@devvit/web/server';
import { editionForDay, findEntry, formatMonthDay, invitationFor, utcDay } from '../../shared/editions';
import type { Entry } from '../../shared/editions';

export const postTitle = (ed: Entry) => `${formatMonthDay(ed.day)}, year unknown · ${invitationFor(ed.steps)}`;

/** Creates the interactive post for an edition. postData pins the edition so old posts never change. */
export const createEditionPost = async (ed: Entry, day: string = utcDay()) => {
  const post = await reddit.submitCustomPost({
    title: postTitle(ed),
    postData: { editionId: ed.id, playDay: day },
    textFallback: { text: `The Dayprint Archive: an unidentified print from ${formatMonthDay(ed.day)}. ${invitationFor(ed.steps)}.` },
  });
  return post;
};

/**
 * Posts today's edition once per subreddit per UTC day. The NX key makes a
 * retried scheduler run or a double menu tap harmless.
 */
export const postToday = async (force = false) => {
  const day = utcDay();
  const key = `daily-post:${context.subredditName ?? 'sub'}:${day}`;
  if (!force) {
    const claimed = await redis.set(key, 'pending', { nx: true, expiration: new Date(Date.now() + 3 * 86_400_000) });
    if (!claimed) {
      const existing = await redis.get(key);
      return { created: false, postId: existing && existing !== 'pending' ? existing : null };
    }
  }
  const ed = editionForDay(day);
  try {
    const post = await createEditionPost(ed, day);
    await redis.set(key, post.id, { expiration: new Date(Date.now() + 3 * 86_400_000) });
    return { created: true, postId: post.id };
  } catch (error) {
    // release the claim, or one failed attempt would block the whole day
    if (!force) await redis.del(key);
    throw error;
  }
};

export const editionFromPostData = (data: unknown): { edition: Entry; playDay: string } => {
  const d = (data ?? {}) as { editionId?: string; playDay?: string };
  const day = typeof d.playDay === 'string' ? d.playDay : utcDay();
  const ed = findEntry(d.editionId) ?? editionForDay(day);
  return { edition: ed, playDay: day };
};

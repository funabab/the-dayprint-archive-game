import { Hono } from 'hono';
import type { TriggerResponse } from '@devvit/web/shared';
import { postToday } from '../core/post';

export const triggers = new Hono();

triggers.post('/on-app-install', async (c) => {
  try {
    const r = await postToday();
    return c.json<TriggerResponse>({ status: 'success', message: `installed; post ${r.postId ?? 'exists'}` }, 200);
  } catch (error) {
    console.error('install post failed', error);
    return c.json<TriggerResponse>({ status: 'error', message: 'Failed to create post' }, 400);
  }
});

export const scheduler = new Hono();

/** Runs daily at 00:05 UTC; the NX key in postToday prevents duplicates on retries. */
scheduler.post('/daily', async (c) => {
  try {
    const r = await postToday();
    console.log('daily post', r);
    return c.json({ status: 'ok' }, 200);
  } catch (error) {
    console.error('daily post failed', error);
    return c.json({ status: 'error' }, 500);
  }
});

import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context } from '@devvit/web/server';
import { CATALOG, findEntry, formatFullDate } from '../../shared/editions';
import { SEALED } from '../core/sealed';
import { createEditionPost, postToday } from '../core/post';

export const menu = new Hono();

const go = (postId: string) => `https://reddit.com/r/${context.subredditName}/comments/${postId}`;

menu.post('/post-today', async (c) => {
  try {
    const r = await postToday(true);
    return c.json<UiResponse>(r.postId ? { navigateTo: go(r.postId) } : { showToast: 'Posted today’s print' }, 200);
  } catch (error) {
    console.error('post-today failed', error);
    return c.json<UiResponse>({ showToast: 'Failed to create post' }, 400);
  }
});

menu.post('/post-edition', async (c) =>
  c.json<UiResponse>(
    {
      showForm: {
        name: 'editionForm',
        form: {
          title: 'Post an edition',
          acceptLabel: 'Post',
          fields: [
            {
              name: 'editionId',
              label: 'Edition',
              type: 'select',
              required: true,
              options: CATALOG.map((e) => ({ label: `${formatFullDate(e.day, SEALED[e.id]?.year ?? 0)} · ${SEALED[e.id]?.title ?? e.id}`, value: e.id })),
            },
          ],
        },
      },
    },
    200,
  ),
);

export const forms = new Hono();

forms.post('/edition-submit', async (c) => {
  const body = await c.req.json<{ editionId?: string[] | string }>();
  const id = Array.isArray(body.editionId) ? body.editionId[0] : body.editionId;
  const ed = findEntry(id);
  if (!ed) return c.json<UiResponse>({ showToast: 'Unknown edition' }, 400);
  const post = await createEditionPost(ed);
  return c.json<UiResponse>({ navigateTo: go(post.id) }, 200);
});

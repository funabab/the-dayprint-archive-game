import type { EditionStats, PlayResult, Streak } from './types';

export type InitResponse = {
  type: 'init';
  postId: string | null;
  editionId: string;
  /** UTC day this post was published for, yyyy-mm-dd. */
  playDay: string;
  username: string | null;
  result: PlayResult | null;
  streak: Streak;
  stats: EditionStats;
};

export type ResultRequest = { result: PlayResult; playDay: string };

export type ResultResponse = {
  type: 'result';
  accepted: boolean;
  result: PlayResult;
  streak: Streak;
  stats: EditionStats;
};

export type CommentRequest = { text: string };
export type CommentResponse = { type: 'comment'; ok: boolean; message?: string };

export type ErrorResponse = { status: 'error'; message: string };

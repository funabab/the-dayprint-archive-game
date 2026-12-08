import type { EditionStats, PlayResult, Streak } from './types';

/** What the game remembers about a player between visits. Kept in Redis: browser storage does not survive an app update. */
export type Prefs = {
  /** The player has seen the introduction. */
  intro: boolean;
  sound: 'all' | 'sfx' | 'off' | null;
  /** Best practice grade for each edition id. */
  practice: Record<string, number>;
};

export type PrefsRequest = { intro?: boolean; sound?: 'all' | 'sfx' | 'off'; practice?: { editionId: string; grade: number } };
export type PrefsResponse = { type: 'prefs'; prefs: Prefs };

/** The player's filed print for this post, as a JPEG data URL. */
export type PrintRequest = { url: string };
export type PrintResponse = { type: 'print'; url: string | null };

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
  prefs: Prefs;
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

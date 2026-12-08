import type { Draft, EditionStats, PlayResult, Sealed, StepResult, Streak } from './types';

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
  /** A print this player started and has not filed. */
  draft: Draft | null;
  /** The print's sealed record, when this player has already filed it. */
  record: Sealed | null;
  /** Year and title of each print the player has practised, by edition id. */
  known: Record<string, { year: number; title: string }>;
  streak: Streak;
  stats: EditionStats;
  prefs: Prefs;
};

export type DraftRequest = { draft: Draft };
export type DraftResponse = { type: 'draft'; saved: boolean };

export type ResultRequest = { result: PlayResult; playDay: string };

export type ResultResponse = {
  type: 'result';
  accepted: boolean;
  result: PlayResult;
  /** Released with the result: the player has now dated the print. */
  record: Sealed | null;
  streak: Streak;
  stats: EditionStats;
};

/** Practice on an older print: the guess goes up, the record and the dating line come back. */
export type RevealRequest = { editionId: string; guessYear: number | null };
export type RevealResponse = { type: 'reveal'; record: Sealed; date: StepResult | null };

export type CommentRequest = { text: string };
export type CommentResponse = { type: 'comment'; ok: boolean; message?: string };

export type ErrorResponse = { status: 'error'; message: string };

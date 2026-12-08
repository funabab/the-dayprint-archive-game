/** Normalized image coordinate: [x, y] with 0..1 across the photograph (not the paper margin). */
export type Vec2 = [number, number];

export type StepKind = 'tear' | 'dust' | 'heal' | 'tone' | 'cast' | 'colorize';

export type ToolId =
  | 'tweezers'
  | 'bulb'
  | 'brush'
  | 'pen'
  | 'tint'
  | 'levels'
  | 'balance'
  | 'loupe';

export type Landmark = { label: string; at: Vec2 };

export type TearDamage = {
  /** Cut line from the top edge to the bottom edge, in normalized image coordinates. */
  path: Vec2[];
  /** Two features on the loose (right) piece that must continue across the seam. */
  landmarks: [Landmark, Landmark];
  /** Starting pose of the loose piece: offset as a fraction of image width, rotation in degrees. */
  start: { dx: number; dy: number; rot: number };
};

export type DustCluster = { at: Vec2; radius: number; count: number };

export type Scratch = { points: Vec2[]; width: number };

export type DamageRecipe = {
  seed: number;
  /** Faded tonal range applied to the working copy. 0..1 output levels. */
  fade?: { black: number; white: number; gamma: number };
  /** Multiplicative channel gains for a colour cast (dye fade, yellowing). */
  cast?: { r: number; g: number; b: number };
  dust?: DustCluster[];
  /** Pale marks printed into the emulsion: they look like dust but a puff won't move them. */
  fixedSpecks?: DustCluster[];
  scratches?: Scratch[];
  tear?: TearDamage;
};

export type Evidence = {
  /** Plain-language observation the player reads. */
  note: string;
  source: string;
  url: string;
};

export type ColorRegion = {
  id: string;
  label: string;
  polygon: Vec2[];
  /** Swatch the player applies (sRGB hex). */
  swatch: string;
  /** Acceptable hue range in degrees (HSL hue), inclusive; may wrap. */
  hue: [number, number];
  evidence: Evidence;
};

export type UnknownRegion = { label: string; polygon: Vec2[]; note: string };

export type StepSpec = {
  kind: StepKind;
  /** Checklist label in plain language, e.g. "Rejoin the torn print". */
  label: string;
  /** Short contextual hint shown while the step is active. */
  hint: string;
};

/**
 * What a print is: its year, its name and its story. This is the answer to the game, so it is kept
 * on the server and reaches the browser only after the player has dated the print.
 */
export type Sealed = {
  year: number;
  title: string;
  caption: string;
  credit: string;
  rights: string;
  sourceUrl: string;
  readMoreUrl: string;
  readMoreLabel: string;
};

export type Edition = {
  /** An opaque key: it says nothing about the date or the subject. */
  id: string;
  /** Month and day the picture was taken, mm-dd. Empty for a practice sheet. */
  day: string;
  /** Only practice sheets carry a title in the open. */
  title?: string;
  /** Invitation on the feed card, naming the change. */
  invitation: string;
  origin: 'Archival photograph' | 'Illustrated reconstruction';
  image: { src: string; width: number; height: number; mono: boolean };
  /** Adds a printed control strip (neutral patches) under the image. */
  controlStrip?: boolean;
  damage: DamageRecipe;
  steps: StepSpec[];
  colorize?: { regions: ColorRegion[]; unknown: UnknownRegion[] };
  /** Named details for the loupe windows and tone checks. */
  details?: Landmark[];
  slip: { medium: string; copy: string; clue: string };
  /** Describes the picture for screen readers without naming its year. */
  alt: string;
  /** The sealed record, once the server has released it. */
  record?: Sealed;
  /** Lab fixtures are single-tool practice sheets, never official dailies. */
  lab?: boolean;
};

/** A print's data file: the edition without what the code works out (step wording, invitation). */
export type EditionFile = Omit<Edition, 'steps' | 'invitation'> & { steps: StepKind[] };

/** A line on the result: a treatment step, the work order the player wrote, or the year they dated the print to. */
export type LineKind = StepKind | 'diagnose' | 'date';

export type StepResult = { kind: LineKind; stars: number; note: string };

export type PlayResult = {
  editionId: string;
  /** Average stars across steps, 0..3, one decimal. */
  grade: number;
  steps: StepResult[];
  /** The year the player dated the print to, when they were asked. */
  guessYear?: number;
  /** Treated with the gauges hidden. */
  blind?: boolean;
  finishedAt: number;
};

export type Streak = { current: number; best: number; lastDay: string | null };

export type EditionStats = { plays: number; average: number; distribution: [number, number, number, number] };

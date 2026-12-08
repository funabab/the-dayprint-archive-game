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

export type Edition = {
  id: string;
  /** Event date, ISO yyyy-mm-dd. */
  eventDate: string;
  /** Short title for the archive drawer. */
  title: string;
  /** One-line, verified accession line shown before play. */
  dispatch: string;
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
  reveal: {
    caption: string;
    credit: string;
    rights: string;
    sourceUrl: string;
    readMoreUrl: string;
    readMoreLabel: string;
    alt: string;
  };
  /** Lab fixtures are single-tool practice sheets, never official dailies. */
  lab?: boolean;
};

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
  finishedAt: number;
};

export type Streak = { current: number; best: number; lastDay: string | null };

export type EditionStats = { plays: number; average: number; distribution: [number, number, number, number] };

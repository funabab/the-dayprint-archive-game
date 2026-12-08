import { CATALOG_ROWS, LAB_ROWS } from './catalog';
import type { Edition, EditionFile, StepKind, StepResult, StepSpec } from './types';

/*
 * The prints. Each one is a data file under public/editions/data, built by
 * tools/editions/build.py and fetched when it is needed. This module holds
 * only the catalogue (key, month-day, steps) and what is the same for every print.
 * A print's year, title and story are not here: see src/server/core/sealed.ts.
 */

export const STEP: Record<StepKind, StepSpec> = {
  tear: {
    kind: 'tear',
    label: 'Rejoin the torn print',
    hint: 'Drag the loose piece with the tweezers. Tap a feature to pin it, then swing the far end until a second feature lines up.',
  },
  dust: {
    kind: 'dust',
    label: 'Lift the loose dust',
    hint: 'Tilt the print: loose dust casts a shadow. Squeeze the air bulb near a cluster. Marks that stay put are in the emulsion.',
  },
  heal: {
    kind: 'heal',
    label: 'Retouch the scratches',
    hint: 'Tap clean texture right beside the damage to set the source, then paint over the scratch. The source follows the pen.',
  },
  tone: {
    kind: 'tone',
    label: 'Recover the tonal range',
    hint: 'The print has faded to grey. Slide the black and white markers in to the ends of the hill, and stop before detail clips.',
  },
  cast: {
    kind: 'cast',
    label: 'Neutralise the colour cast',
    hint: 'Drag the puck until the grey patches along the bottom of the print read neutral.',
  },
  colorize: {
    kind: 'colorize',
    label: 'Colour from the record',
    hint: 'Pick a colour that has a record, then tint only that object. Hatched areas have no record: leave them as photographed.',
  },
};

/** What the catalogue knows about a print without loading its file. */
export type Entry = { id: string; day: string; title: string; steps: StepKind[]; lab: boolean };

const CODES: Record<string, StepKind> = { t: 'tear', d: 'dust', h: 'heal', n: 'tone', c: 'cast', z: 'colorize' };
const entry = (lab: boolean) => ([id, second, steps]: [string, string, string]): Entry => ({
  id,
  // a print's row gives its month and day, a practice sheet's gives its title
  day: lab ? '' : second,
  title: lab ? second : '',
  steps: [...steps].map((c) => CODES[c]!),
  lab,
});

export const CATALOG: Entry[] = CATALOG_ROWS.map(entry(false));
export const LAB: Entry[] = LAB_ROWS.map(entry(true));

export const findEntry = (id: string | undefined | null): Entry | undefined =>
  CATALOG.find((e) => e.id === id) ?? LAB.find((e) => e.id === id);

/** The line on the post title and the feed card, from the print's first fault. */
const INVITATION: Record<StepKind, string> = {
  tear: 'Put this photo back together',
  dust: 'Dust off a piece of history',
  heal: 'Can you erase the scratches?',
  tone: 'Can you pull this one out of the fade?',
  cast: 'Can you bring back the true colour?',
  colorize: 'Colour it from the record',
};
const LEAD: StepKind[] = ['tear', 'colorize', 'cast', 'tone', 'heal', 'dust'];
/** The fault a print is known by: the most visible one it has. */
export const leadFault = (steps: StepKind[]): StepKind => LEAD.find((k) => steps.includes(k)) ?? 'dust';
export const invitationFor = (steps: StepKind[]): string => INVITATION[leadFault(steps)];

export const editionFileUrl = (id: string): string => `editions/data/${id}.json`;

/** Turns a print's data file into the edition the bench works on. */
export const hydrate = (file: EditionFile): Edition => ({
  ...file,
  invitation: invitationFor(file.steps),
  steps: file.steps.map((k) => STEP[k]),
});

/** yyyy-mm-dd in UTC. */
export const utcDay = (d: Date = new Date()): string => d.toISOString().slice(0, 10);

/**
 * Picks the print for a UTC play day: one taken on the same month and day.
 * A date with no print of its own falls back to a rotation through the set.
 */
export const editionForDay = (day: string): Entry => {
  const md = day.slice(5);
  const year = Number(day.slice(0, 4));
  const same = CATALOG.filter((e) => e.day === md);
  // a date with several prints takes turns year by year
  if (same.length) return same[year % same.length]!;
  const index = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
  return CATALOG[((index % CATALOG.length) + CATALOG.length) % CATALOG.length]!;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Month and day only, from mm-dd: the year is what the player works out. */
export const formatMonthDay = (md: string): string => `${MONTHS[Number(md.slice(0, 2)) - 1]} ${Number(md.slice(3))}`;

/** The full date, once the year is known. */
export const formatFullDate = (md: string, year: number): string => `${formatMonthDay(md)}, ${year}`;

/** Stars for dating a print, and the line that goes with them. Used by the server, and by the local preview. */
export const dateLine = (guess: number, actual: number): StepResult => {
  const off = Math.abs(guess - actual);
  return {
    kind: 'date',
    stars: off <= 1 ? 3 : off <= 5 ? 2 : off <= 15 ? 1 : 0,
    note: off === 0 ? `You said ${guess}. Exactly right.` : `You said ${guess}. It was ${actual}: ${off} year${off === 1 ? '' : 's'} out.`,
  };
};

/** What a player can be told about a print before they have dated it. */
export const UNIDENTIFIED = 'Unidentified print';

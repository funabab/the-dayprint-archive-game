import type { Edition, Landmark, StepSpec } from './types';

/*
 * Curated editions. Every factual line here is meant to be checked against the
 * linked holding institution before an edition is scheduled publicly.
 * Damage is always game-simulated on a clean public-domain derivative.
 */

const STEP: Record<string, StepSpec> = {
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

const ARIZONA_TEAR = {
  path: [
    [0.505, -0.02],
    [0.49, 0.12],
    [0.515, 0.27],
    [0.5, 0.42],
    [0.525, 0.58],
    [0.51, 0.74],
    [0.535, 0.88],
    [0.52, 1.02],
  ] as [number, number][],
  landmarks: [
    { label: 'the tilted foremast', at: [0.53, 0.32] as [number, number] },
    { label: 'the waterline', at: [0.56, 0.895] as [number, number] },
  ] as [Landmark, Landmark],
  start: { dx: 0.07, dy: 0.035, rot: 6.5 },
};

const ARIZONA_SCRATCHES = [
  {
    points: [
      [0.31, 0.63],
      [0.42, 0.6],
      [0.52, 0.575],
      [0.62, 0.54],
      [0.71, 0.505],
    ] as [number, number][],
    width: 3.2,
  },
  {
    points: [
      [0.08, 0.3],
      [0.15, 0.33],
      [0.24, 0.355],
    ] as [number, number][],
    width: 2.6,
  },
];

const APOLLO_REVEAL: Edition['reveal'] = {
  caption:
    'On December 7, 1972, about five hours after launch, the crew of Apollo 17 photographed the whole Earth, fully lit by the Sun, on their way to the Moon. Africa, the Arabian Peninsula, Madagascar and the Antarctic ice cap are all visible. It became one of the most reproduced photographs ever made.',
  credit: 'NASA / Apollo 17 crew · frame AS17-148-22727',
  rights: 'NASA imagery is generally not subject to copyright in the United States.',
  sourceUrl: 'https://www.nasa.gov/image-article/blue-marble-image-of-earth-from-apollo-17/',
  readMoreUrl: 'https://en.wikipedia.org/wiki/The_Blue_Marble',
  readMoreLabel: 'Read the record',
  alt: 'The full disc of Earth: Africa and Arabia at top, swirling white clouds, and the Antarctic ice cap at the bottom.',
};

const ARIZONA_REVEAL: Edition['reveal'] = {
  caption:
    'On the morning of December 7, 1941, Japanese naval aircraft attacked the U.S. Pacific Fleet at Pearl Harbor, Hawaii. The battleship USS Arizona exploded and sank; 1,177 of her crew were killed, nearly half of all Americans who died in the attack. Her wreck is now the USS Arizona Memorial.',
  credit: 'U.S. Navy photograph · National Archives, NAID 195617',
  rights: 'Work of the U.S. federal government, public domain.',
  sourceUrl: 'https://catalog.archives.gov/id/195617',
  readMoreUrl: 'https://en.wikipedia.org/wiki/USS_Arizona_(BB-39)',
  readMoreLabel: 'Read the record',
  alt: 'The forward mast of USS Arizona leans over as thick black smoke pours across the harbour.',
};

const WRIGHT_REVEAL: Edition['reveal'] = {
  caption:
    'On December 17, 1903, near Kitty Hawk, North Carolina, Orville Wright flew the Wright Flyer for 12 seconds and 120 feet: the first controlled, sustained flight of a powered, heavier-than-air machine. Wilbur runs alongside. John T. Daniels of the nearby lifesaving station took the photograph with the brothers’ camera.',
  credit: 'John T. Daniels · Library of Congress, LC-DIG-ppprs-00626',
  rights: 'No known restrictions on publication (public domain).',
  sourceUrl: 'https://hdl.loc.gov/loc.pnp/ppprs.00626',
  readMoreUrl: 'https://en.wikipedia.org/wiki/Wright_Flyer',
  readMoreLabel: 'Read the record',
  alt: 'The Wright Flyer, a white biplane, hovers a few feet over flat sand while Wilbur Wright watches from the right.',
};

const WRIGHT_COLORIZE: Edition['colorize'] = {
  regions: [
    {
      id: 'wings',
      label: 'Upper wing',
      swatch: '#efe2c4',
      hue: [30, 60],
      polygon: [
        [0.285, 0.392],
        [0.484, 0.358],
        [0.822, 0.333],
        [0.822, 0.349],
        [0.484, 0.374],
        [0.285, 0.407],
      ],
      evidence: {
        note: 'This aircraft survives in a museum. Its wings are covered in unbleached muslin, a pale cream cotton, not white paint.',
        source: 'Smithsonian National Air and Space Museum',
        url: 'https://airandspace.si.edu/collection-objects/1903-wright-flyer/nasm_A19610048000',
      },
    },
    {
      id: 'lower-wing',
      label: 'Lower wing',
      swatch: '#efe2c4',
      hue: [30, 60],
      polygon: [
        [0.2875, 0.514],
        [0.484, 0.492],
        [0.825, 0.473],
        [0.825, 0.489],
        [0.484, 0.509],
        [0.2875, 0.532],
      ],
      evidence: {
        note: 'Both wings carry the same muslin covering as the upper wing.',
        source: 'Smithsonian National Air and Space Museum',
        url: 'https://airandspace.si.edu/collection-objects/1903-wright-flyer/nasm_A19610048000',
      },
    },
    {
      id: 'sand',
      label: 'Sand',
      swatch: '#cdb48a',
      hue: [25, 50],
      polygon: [
        [0, 0.472],
        [0.28, 0.468],
        [0.28, 0.548],
        [0.84, 0.548],
        [0.84, 0.46],
        [1, 0.456],
        [1, 1],
        [0, 1],
      ],
      evidence: {
        note: 'The flight site is preserved as a national memorial. Photographs of the same ground today show pale tan quartz sand.',
        source: 'National Park Service, Wright Brothers National Memorial',
        url: 'https://www.nps.gov/wrbr/index.htm',
      },
    },
  ],
  unknown: [
    {
      label: 'Sky',
      note: 'No record tells us the colour of the sky that morning. It stays as photographed.',
      polygon: [
        [0, 0],
        [1, 0],
        [1, 0.452],
        [0.84, 0.455],
        [0.84, 0.33],
        [0.28, 0.39],
        [0.28, 0.462],
        [0, 0.466],
      ],
    },
    {
      label: 'The man watching',
      note: 'His clothing colour is not documented. It stays as photographed.',
      polygon: [
        [0.882, 0.44],
        [0.94, 0.44],
        [0.94, 0.595],
        [0.882, 0.595],
      ],
    },
  ],
};

export const EDITIONS: Edition[] = [
  {
    id: '1941-12-07-arizona',
    eventDate: '1941-12-07',
    title: 'USS Arizona, Pearl Harbor',
    dispatch: 'December 7, 1941 · Pearl Harbor, Hawaii',
    invitation: 'Put their photo back together',
    origin: 'Archival photograph',
    image: { src: 'editions/arizona.webp', width: 1024, height: 810, mono: true },
    damage: {
      seed: 1941,
      tear: ARIZONA_TEAR,
      dust: [
        { at: [0.2, 0.55], radius: 0.08, count: 12 },
        { at: [0.66, 0.72], radius: 0.07, count: 10 },
        { at: [0.8, 0.36], radius: 0.06, count: 8 },
        { at: [0.36, 0.2], radius: 0.06, count: 7 },
      ],
      fixedSpecks: [{ at: [0.27, 0.45], radius: 0.035, count: 4 }],
      scratches: ARIZONA_SCRATCHES,
    },
    steps: [STEP.tear!, STEP.dust!, STEP.heal!],
    details: ARIZONA_TEAR.landmarks,
    slip: {
      medium: 'Gelatin silver print, working copy',
      copy: 'Torn across the mast. Game-simulated damage.',
      clue: 'A scratch runs across the tear and dust lies in the scratches. Join and clean before you retouch.',
    },
    reveal: ARIZONA_REVEAL,
  },
  {
    id: '1972-12-07-apollo17',
    eventDate: '1972-12-07',
    title: 'Earth from Apollo 17',
    dispatch: 'December 7, 1972 · Apollo 17, en route to the Moon',
    invitation: 'Can you bring back the clouds?',
    origin: 'Archival photograph',
    image: { src: 'editions/apollo.webp', width: 800, height: 800, mono: false },
    controlStrip: true,
    damage: {
      seed: 1972,
      fade: { black: 0.17, white: 0.79, gamma: 1.12 },
      cast: { r: 1.1, g: 0.93, b: 0.84 },
      dust: [
        { at: [0.12, 0.14], radius: 0.07, count: 10 },
        { at: [0.88, 0.2], radius: 0.06, count: 8 },
        { at: [0.1, 0.86], radius: 0.07, count: 9 },
        { at: [0.87, 0.88], radius: 0.06, count: 7 },
        { at: [0.42, 0.34], radius: 0.05, count: 5 },
      ],
    },
    steps: [STEP.dust!, STEP.tone!, STEP.cast!],
    details: [
      { label: 'Cloud bands south of Africa', at: [0.5, 0.6] },
      { label: 'Antarctic ice', at: [0.6, 0.86] },
    ],
    slip: {
      medium: 'Chromogenic colour print, faded copy',
      copy: 'Dyes have shifted warm. Game-simulated damage.',
      clue: 'The dyes shifted first, then the whole print faded. Undo the latest damage first. Check the grey patches.',
    },
    reveal: APOLLO_REVEAL,
  },
  {
    id: '1903-12-17-wright',
    eventDate: '1903-12-17',
    title: 'First flight, Kitty Hawk',
    dispatch: 'December 17, 1903 · Kill Devil Hills, North Carolina',
    invitation: 'Colour it from the record',
    origin: 'Archival photograph',
    image: { src: 'editions/wright.webp', width: 1024, height: 664, mono: true },
    controlStrip: true,
    damage: {
      seed: 1903,
      fade: { black: 0.12, white: 0.86, gamma: 1.05 },
      cast: { r: 1.07, g: 0.99, b: 0.78 },
    },
    steps: [STEP.cast!, STEP.tone!, STEP.colorize!],
    colorize: WRIGHT_COLORIZE,
    details: [
      { label: 'Upper wing', at: [0.55, 0.36] },
      { label: 'Sand in the foreground', at: [0.3, 0.8] },
    ],
    slip: {
      medium: 'Glass-plate negative, yellowed modern print',
      copy: 'Interpretive colour study. Game-simulated damage.',
      clue: 'It faded first and yellowed after. Undo the latest damage first, and tint last or the tint will drift.',
    },
    reveal: WRIGHT_REVEAL,
  },
];

/* ---- Lab fixtures: one tool at a time, unlimited retries, never official ---- */

const lab = (base: Edition, id: string, title: string, patch: Partial<Edition>): Edition => ({
  ...base,
  ...patch,
  id,
  title,
  lab: true,
});

const arizona = EDITIONS[0]!;
const apollo = EDITIONS[1]!;
const wright = EDITIONS[2]!;

export const LAB: Edition[] = [
  lab(arizona, 'lab-tear', 'Tweezers · rejoin a tear', {
    damage: { seed: 11, tear: ARIZONA_TEAR },
    steps: [STEP.tear!],
  }),
  lab(apollo, 'lab-dust', 'Air bulb · lift loose dust', {
    controlStrip: false,
    damage: { seed: 12, dust: apollo.damage.dust!, fixedSpecks: [{ at: [0.86, 0.5], radius: 0.04, count: 4 }] },
    steps: [STEP.dust!],
  }),
  lab(arizona, 'lab-heal', 'Retouch pen · heal a scratch', {
    damage: { seed: 13, scratches: ARIZONA_SCRATCHES, fixedSpecks: arizona.damage.fixedSpecks! },
    steps: [STEP.heal!],
  }),
  lab(apollo, 'lab-tone', 'Levels · recover the tone', {
    damage: { seed: 14, fade: apollo.damage.fade! },
    steps: [STEP.tone!],
  }),
  lab(wright, 'lab-cast', 'Balance · remove a cast', {
    damage: { seed: 15, cast: wright.damage.cast! },
    steps: [STEP.cast!],
  }),
  lab(wright, 'lab-colorize', 'Tint brush · colour from evidence', {
    controlStrip: false,
    damage: { seed: 16 },
    steps: [STEP.colorize!],
  }),
];

export const ALL_EDITIONS: Edition[] = [...EDITIONS, ...LAB];

export const findEdition = (id: string | undefined | null): Edition | undefined =>
  ALL_EDITIONS.find((e) => e.id === id);

/** yyyy-mm-dd in UTC. */
export const utcDay = (d: Date = new Date()): string => d.toISOString().slice(0, 10);

/**
 * Picks the edition for a UTC play day: an event on the same month/day wins
 * (the first listed when several share a date); otherwise rotate through the set.
 */
export const editionForDay = (day: string): Edition => {
  const md = day.slice(5);
  const same = EDITIONS.find((e) => e.eventDate.slice(5) === md);
  if (same) return same;
  const index = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
  return EDITIONS[((index % EDITIONS.length) + EDITIONS.length) % EDITIONS.length]!;
};

/** Month and day only: the year is what the player works out. */
export const formatMonthDay = (iso: string): string => formatEventDate(iso).split(',')[0]!;

/** What a player can be told about a print before they have dated it. */
export const UNIDENTIFIED = 'Unidentified print';

export const formatEventDate = (iso: string): string => {
  const [y, m, d] = iso.split('-').map(Number);
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return `${months[(m ?? 1) - 1]} ${d}, ${y}`;
};

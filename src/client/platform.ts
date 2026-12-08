import * as devvit from '@devvit/web/client';
import type { CommentResponse, InitResponse, Prefs, PrefsRequest, PrintResponse, ResultResponse, RevealResponse } from '../shared/api';
import { dateLine, editionFileUrl, editionForDay, hydrate, utcDay } from '../shared/editions';
import type { Draft, Edition, EditionFile, EditionStats, PlayResult, Sealed, StepResult, Streak } from '../shared/types';

/**
 * Thin wrapper over Devvit client effects and the server API.
 * On Reddit everything a player keeps lives in Redis behind the server API:
 * the webview's address changes with every app version, so browser storage
 * there does not last. localStorage is used only by the local preview, so the
 * whole loop stays testable in a plain browser.
 */

export const onReddit = (): boolean => !!(globalThis as { devvit?: { context?: unknown } }).devvit?.context;

const local = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem(`dayprint:${k}`);
      return v ? (JSON.parse(v) as T) : d;
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    localStorage.setItem(`dayprint:${k}`, JSON.stringify(v));
  },
};

/** The player's remembered settings, as last read from or sent to the server. */
let prefs: Prefs = { intro: false, sound: null, practice: {} };

const localPrefs = (): Prefs => ({
  intro: local.get('intro', false),
  sound: local.get<Prefs['sound']>('sound', null),
  practice: local.get<Record<string, number>>('practice', {}),
});

const savePrefs = (change: PrefsRequest) => {
  if (!onReddit()) {
    local.set('intro', prefs.intro);
    local.set('sound', prefs.sound);
    local.set('practice', prefs.practice);
    return;
  }
  void fetch('/api/prefs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }).catch(() => {
    /* the setting still holds for this visit */
  });
};

const loaded = new Map<string, Promise<Edition>>();

/** Fetches a print's data file (once) and makes it ready for the bench. */
export const loadEdition = (id: string): Promise<Edition> => {
  let p = loaded.get(id);
  if (!p) {
    p = fetch(editionFileUrl(id)).then(async (r) => {
      if (!r.ok) throw new Error(`No print ${id}`);
      const file: EditionFile = await r.json();
      return hydrate(file);
    });
    p.catch(() => loaded.delete(id));
    loaded.set(id, p);
  }
  return p;
};

/**
 * The sealed records, for the local preview only. On Reddit the browser never has them: the server
 * releases one print's record when the player files it. The preview's dev server stands in for that.
 */
let sealedLocal: Promise<Record<string, Sealed>> | null = null;
const localRecords = (): Promise<Record<string, Sealed>> =>
  (sealedLocal ??= fetch('/__sealed.json')
    .then((r) => (r.ok ? (r.json() as Promise<Record<string, Sealed>>) : {}))
    .catch(() => ({})));

const meanStars = (steps: StepResult[]) => Math.round((steps.reduce((a, s) => a + s.stars, 0) / steps.length) * 10) / 10;

const emptyStats = (): EditionStats => ({ plays: 0, average: 0, distribution: [0, 0, 0, 0] });

const yesterday = (day: string) => utcDay(new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000));

export const nextStreak = (s: Streak, day: string): Streak => {
  if (s.lastDay === day) return s;
  const current = s.lastDay === yesterday(day) ? s.current + 1 : 1;
  return { current, best: Math.max(s.best, current), lastDay: day };
};

export const addToStats = (s: EditionStats, grade: number): EditionStats => {
  const plays = s.plays + 1;
  const bucket = Math.max(0, Math.min(3, Math.round(grade)));
  const distribution = [...s.distribution] as EditionStats['distribution'];
  distribution[bucket] = (distribution[bucket] ?? 0) + 1;
  return { plays, average: Math.round(((s.average * s.plays + grade) / plays) * 100) / 100, distribution };
};

export const api = {
  async init(): Promise<InitResponse> {
    try {
      const r = await fetch('/api/init');
      if (!r.ok) throw new Error(String(r.status));
      const init = (await r.json()) as InitResponse;
      prefs = init.prefs;
      return init;
    } catch {
      prefs = localPrefs();
      const params = new URLSearchParams(location.search);
      const day = params.get('day') ?? utcDay();
      const editionId = params.get('edition') ?? editionForDay(day).id;
      const records = await localRecords();
      const result = local.get<PlayResult | null>(`result:${editionId}`, null);
      const known: InitResponse['known'] = {};
      for (const id of Object.keys(prefs.practice)) {
        const rec = records[id];
        if (rec) known[id] = { year: rec.year, title: rec.title };
      }
      return {
        type: 'init',
        postId: null,
        editionId,
        playDay: day,
        username: null,
        result,
        draft: result ? null : local.get<Draft | null>(`draft:${editionId}`, null),
        record: result ? (records[editionId] ?? null) : null,
        known,
        streak: local.get<Streak>('streak', { current: 0, best: 0, lastDay: null }),
        stats: local.get<EditionStats>(`stats:${editionId}`, emptyStats()),
        prefs,
      };
    }
  },

  async submit(result: PlayResult, playDay: string): Promise<ResultResponse> {
    try {
      if (!onReddit()) throw new Error('local');
      const r = await fetch('/api/result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ result, playDay }),
      });
      if (!r.ok) throw new Error(String(r.status));
      return (await r.json()) as ResultResponse;
    } catch {
      const record = (await localRecords())[result.editionId] ?? null;
      const prior = local.get<PlayResult | null>(`result:${result.editionId}`, null);
      if (prior) {
        return {
          type: 'result',
          accepted: false,
          result: prior,
          record,
          streak: local.get<Streak>('streak', { current: 0, best: 0, lastDay: null }),
          stats: local.get<EditionStats>(`stats:${result.editionId}`, emptyStats()),
        };
      }
      // as the server does: the dating line is worked out from the sealed year, then the grade
      if (record && result.guessYear !== undefined) {
        const steps = [...result.steps.filter((s) => s.kind !== 'date'), dateLine(result.guessYear, record.year)];
        result = { ...result, steps, grade: meanStars(steps) };
      }
      const streak = nextStreak(local.get<Streak>('streak', { current: 0, best: 0, lastDay: null }), playDay);
      const stats = addToStats(local.get<EditionStats>(`stats:${result.editionId}`, emptyStats()), result.grade);
      local.set(`result:${result.editionId}`, result);
      local.set(`draft:${result.editionId}`, null);
      local.set('streak', streak);
      local.set(`stats:${result.editionId}`, stats);
      return { type: 'result', accepted: true, result, record, streak, stats };
    }
  },

  /** Keeps a half-finished daily print. Losing a save only costs the player their place, so failures are silent. */
  async saveDraft(draft: Draft): Promise<void> {
    try {
      if (!onReddit()) throw new Error('local');
      await fetch('/api/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ draft }) });
    } catch {
      if (onReddit()) return;
      try {
        local.set(`draft:${draft.editionId}`, draft);
      } catch {
        /* no room: the print simply starts over next time */
      }
    }
  },

  /** Practice on an older print: sends the guess, gets the print's record and the dating line back. */
  async reveal(editionId: string, guessYear: number | null): Promise<{ record: Sealed; date: StepResult | null } | null> {
    try {
      if (!onReddit()) throw new Error('local');
      const r = await fetch('/api/reveal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ editionId, guessYear }),
      });
      if (!r.ok) return null;
      const { record, date } = (await r.json()) as RevealResponse;
      return { record, date };
    } catch {
      const record = (await localRecords())[editionId];
      return record ? { record, date: guessYear !== null ? dateLine(guessYear, record.year) : null } : null;
    }
  },

  async comment(text: string): Promise<CommentResponse> {
    if (!onReddit()) return { type: 'comment', ok: false, message: 'Comments work inside Reddit.' };
    try {
      const r = await fetch('/api/comment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      return (await r.json()) as CommentResponse;
    } catch {
      return { type: 'comment', ok: false, message: 'Could not post the comment.' };
    }
  },
};

/**
 * The player's finished daily print, kept so the result screen can show their own
 * work when they come back. On Reddit it is stored with their result.
 */
export const keptPrint = {
  save(editionId: string, canvas: HTMLCanvasElement) {
    try {
      const k = Math.min(1, 720 / canvas.width);
      const c = document.createElement('canvas');
      c.width = Math.round(canvas.width * k);
      c.height = Math.round(canvas.height * k);
      c.getContext('2d')?.drawImage(canvas, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', 0.8);
      if (onReddit()) {
        void fetch('/api/print', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }).catch(() => {
          /* the result screen falls back to the print as it arrived */
        });
      } else local.set('print', { editionId, url });
    } catch {
      /* storage full or blocked: the result screen falls back to the print as it arrived */
    }
  },
  async load(editionId: string, like: HTMLCanvasElement): Promise<HTMLCanvasElement | null> {
    try {
      let url: string | null = null;
      if (onReddit()) {
        const r = await fetch('/api/print');
        if (r.ok) url = ((await r.json()) as PrintResponse).url;
      } else {
        const kept = local.get<{ editionId: string; url: string } | null>('print', null);
        if (kept?.editionId === editionId) url = kept.url;
      }
      if (!url) return null;
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = like.width;
      c.height = like.height;
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
      return c;
    } catch {
      return null;
    }
  },
};

export const practice = {
  history(): Record<string, number> {
    return prefs.practice;
  },
  record(editionId: string, grade: number) {
    prefs.practice = { ...prefs.practice, [editionId]: Math.max(prefs.practice[editionId] ?? 0, grade) };
    savePrefs({ practice: { editionId, grade } });
  },
  seenIntro(): boolean {
    return prefs.intro;
  },
  markIntro() {
    if (prefs.intro) return;
    prefs.intro = true;
    savePrefs({ intro: true });
  },
};

/** The sound mode the player last chose, or null when they never chose one. */
export const soundPref = {
  get: (): Prefs['sound'] => prefs.sound,
  set(mode: NonNullable<Prefs['sound']>) {
    prefs.sound = mode;
    savePrefs({ sound: mode });
  },
};

export const openExternal = (url: string) => {
  try {
    if (onReddit()) {
      devvit.navigateTo(url);
      return;
    }
  } catch {
    /* fall through */
  }
  window.open(url, '_blank', 'noopener');
};

export const expand = (e: MouseEvent, entry = 'game') => {
  try {
    if (onReddit()) {
      devvit.requestExpandedMode(e, entry);
      return true;
    }
  } catch (err) {
    console.warn('expand failed', err);
  }
  const params = new URLSearchParams(location.search);
  location.href = `game.html?${params.toString()}`;
  return false;
};

export const toast = (text: string) => {
  try {
    if (onReddit()) {
      devvit.showToast(text);
      return;
    }
  } catch {
    /* fall through */
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
};

export const share = async (text: string) => {
  try {
    if (onReddit()) {
      await devvit.showShareSheet({ title: 'The Dayprint Archive', text, data: text.slice(0, 1000) });
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('Result copied to clipboard');
    return true;
  } catch {
    return false;
  }
};

export const isExpanded = () => {
  try {
    return onReddit() ? devvit.getWebViewMode() === 'expanded' : true;
  } catch {
    return true;
  }
};

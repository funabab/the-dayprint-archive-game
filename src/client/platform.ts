import * as devvit from '@devvit/web/client';
import type { CommentResponse, InitResponse, ResultResponse } from '../shared/api';
import { editionForDay, utcDay } from '../shared/editions';
import type { EditionStats, PlayResult, Streak } from '../shared/types';

/**
 * Thin wrapper over Devvit client effects and the server API.
 * When the page runs outside Reddit (local preview), it falls back to
 * localStorage so the whole loop stays testable in a plain browser.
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
      return (await r.json()) as InitResponse;
    } catch {
      const params = new URLSearchParams(location.search);
      const day = params.get('day') ?? utcDay();
      const editionId = params.get('edition') ?? editionForDay(day).id;
      return {
        type: 'init',
        postId: null,
        editionId,
        playDay: day,
        username: null,
        result: local.get<PlayResult | null>(`result:${editionId}`, null),
        streak: local.get<Streak>('streak', { current: 0, best: 0, lastDay: null }),
        stats: local.get<EditionStats>(`stats:${editionId}`, emptyStats()),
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
      const prior = local.get<PlayResult | null>(`result:${result.editionId}`, null);
      if (prior) {
        return {
          type: 'result',
          accepted: false,
          result: prior,
          streak: local.get<Streak>('streak', { current: 0, best: 0, lastDay: null }),
          stats: local.get<EditionStats>(`stats:${result.editionId}`, emptyStats()),
        };
      }
      const streak = nextStreak(local.get<Streak>('streak', { current: 0, best: 0, lastDay: null }), playDay);
      const stats = addToStats(local.get<EditionStats>(`stats:${result.editionId}`, emptyStats()), result.grade);
      local.set(`result:${result.editionId}`, result);
      local.set('streak', streak);
      local.set(`stats:${result.editionId}`, stats);
      return { type: 'result', accepted: true, result, streak, stats };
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
 * The player's finished daily print, kept on this device so the result screen can show
 * their own work when they come back. Only the latest one is kept.
 */
export const keptPrint = {
  save(editionId: string, canvas: HTMLCanvasElement) {
    try {
      const k = Math.min(1, 720 / canvas.width);
      const c = document.createElement('canvas');
      c.width = Math.round(canvas.width * k);
      c.height = Math.round(canvas.height * k);
      c.getContext('2d')!.drawImage(canvas, 0, 0, c.width, c.height);
      localStorage.setItem('dayprint:print', JSON.stringify({ editionId, url: c.toDataURL('image/jpeg', 0.82) }));
    } catch {
      /* storage full or blocked: the result screen falls back to the print as it arrived */
    }
  },
  async load(editionId: string, like: HTMLCanvasElement): Promise<HTMLCanvasElement | null> {
    try {
      const raw = localStorage.getItem('dayprint:print');
      if (!raw) return null;
      const kept: unknown = JSON.parse(raw);
      if (typeof kept !== 'object' || kept === null || !('editionId' in kept) || !('url' in kept)) return null;
      if (kept.editionId !== editionId || typeof kept.url !== 'string') return null;
      const img = new Image();
      img.src = kept.url;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = like.width;
      c.height = like.height;
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      return c;
    } catch {
      return null;
    }
  },
};

export const practice = {
  history(): Record<string, number> {
    return local.get<Record<string, number>>('practice', {});
  },
  record(editionId: string, grade: number) {
    const h = practice.history();
    h[editionId] = Math.max(h[editionId] ?? 0, grade);
    local.set('practice', h);
  },
  seenIntro(): boolean {
    return local.get('intro', false);
  },
  markIntro() {
    local.set('intro', true);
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

import { formatEventDate } from '../../shared/editions';
import type { Edition, EditionStats, PlayResult, StepKind, Streak } from '../../shared/types';
import { sound } from '../audio';
import { gradeLabel } from '../engine/score';
import { api, onReddit, openExternal, share, toast } from '../platform';
import { h, ICONS, starRow } from './dom';

const STEP_SHORT: Record<StepKind, string> = {
  tear: 'Rejoin',
  dust: 'Dust',
  heal: 'Retouch',
  tone: 'Tone',
  cast: 'Colour balance',
  colorize: 'Colour study',
};

export type ResultView = {
  ed: Edition;
  result: PlayResult;
  mode: 'daily' | 'practice' | 'lab';
  streak: Streak | null;
  stats: EditionStats | null;
  /** Labelled comparison images, first one shown by default. */
  images: [string, HTMLCanvasElement][];
  /** Notes from the final inspection (steps that got worse after their proof). */
  changes: string[];
  onPractice: () => void;
  onArchive: () => void;
  previously?: boolean;
};

const starText = (n: number) => '★'.repeat(Math.round(n)) + '☆'.repeat(3 - Math.round(n));

export const shareText = (ed: Edition, r: PlayResult) =>
  [
    `The Dayprint Archive · ${formatEventDate(ed.eventDate)}`,
    r.steps.map((s) => `${STEP_SHORT[s.kind]} ${starText(s.stars)}`).join(' · '),
    `${gradeLabel(r.grade)} (${r.grade.toFixed(1)}/3)`,
  ].join('\n');

export const renderResult = (v: ResultView): HTMLElement => {
  const { ed, result } = v;
  const frame = h('div', { class: 'result-frame' });
  const showImage = (i: number) => {
    const entry = v.images[i];
    if (!entry) return;
    frame.replaceChildren(entry[1]);
    tabs.querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === i));
  };
  const tabs = h(
    'div',
    { class: 'seg', role: 'tablist' },
    v.images.map(([label], i) => h('button', { role: 'tab', onclick: () => (sound.play('tap'), showImage(i)) }, label)),
  );

  const statsBlock = v.stats && v.mode === 'daily'
    ? h(
        'div',
        { class: 'community' },
        h('div', { class: 'community-head' }, `${v.stats.plays} restorer${v.stats.plays === 1 ? '' : 's'} filed this print`, h('span', {}, `avg ${v.stats.average.toFixed(1)}★`)),
        h(
          'div',
          { class: 'bars' },
          v.stats.distribution.map((n, i) => {
            const max = Math.max(1, ...v.stats!.distribution);
            const mine = Math.round(result.grade) === i;
            return h(
              'div',
              { class: `bar ${mine ? 'mine' : ''}` },
              h('span', { class: 'bar-fill', style: `height:${Math.max(6, (n / max) * 100)}%` }),
              h('span', { class: 'bar-label' }, `${i}★`),
            );
          }),
        ),
      )
    : null;

  const streakBlock =
    v.streak && v.mode === 'daily'
      ? h(
          'div',
          { class: 'streak' },
          h('span', { class: 'flame', html: ICONS.flame }),
          h('strong', {}, `${v.streak.current}-day streak`),
          h('span', { class: 'muted' }, `best ${v.streak.best}`),
        )
      : null;

  const el = h(
    'section',
    { class: 'result', role: 'dialog', 'aria-label': 'Restoration filed' },
    h(
      'header',
      { class: 'result-head' },
      h('div', { class: 'kicker' }, v.mode === 'daily' ? (v.previously ? 'Already filed today' : 'Filed to the archive') : v.mode === 'lab' ? 'Tool lab result' : 'Practice result'),
      h('h2', {}, gradeLabel(result.grade)),
      starRow(result.grade, 3, 'stars big'),
      h('div', { class: 'grade-num' }, `${result.grade.toFixed(1)} / 3`),
    ),
    v.images.length ? h('div', { class: 'result-compare' }, frame, tabs) : null,
    h(
      'div',
      { class: 'record' },
      h('div', { class: 'record-date' }, formatEventDate(ed.eventDate)),
      h('h3', {}, ed.title),
      h('p', {}, ed.reveal.caption),
      h('p', { class: 'credit' }, ed.reveal.credit, h('br'), h('span', { class: 'muted' }, `${ed.reveal.rights} Damage on the working copy was simulated for the game.`)),
      h(
        'div',
        { class: 'links' },
        h('button', { class: 'btn primary', onclick: () => openExternal(ed.reveal.readMoreUrl) }, ed.reveal.readMoreLabel, h('span', { class: 'ico', html: ICONS.external })),
        h('button', { class: 'btn ghost', onclick: () => openExternal(ed.reveal.sourceUrl) }, 'Holding institution', h('span', { class: 'ico', html: ICONS.external })),
      ),
    ),
    h(
      'ul',
      { class: 'step-results' },
      result.steps.map((s) =>
        h('li', {}, h('div', { class: 'sr-top' }, h('strong', {}, STEP_SHORT[s.kind]), starRow(s.stars)), h('p', {}, s.note)),
      ),
    ),
    v.changes.length ? h('div', { class: 'changes' }, h('strong', {}, 'Final inspection'), v.changes.map((c) => h('p', {}, c))) : null,
    streakBlock,
    statsBlock,
    h(
      'div',
      { class: 'result-actions' },
      v.mode === 'daily'
        ? h('button', {
            class: 'btn primary',
            onclick: () => {
              sound.play('tap');
              void share(shareText(ed, result));
            },
          }, 'Share result')
        : null,
      v.mode === 'daily' && onReddit()
        ? h('button', {
            class: 'btn',
            onclick: async (e: Event) => {
              const b = e.currentTarget as HTMLButtonElement;
              b.disabled = true;
              const r = await api.comment(shareText(ed, result));
              toast(r.ok ? 'Posted to the discussion' : r.message ?? 'Could not post');
              b.disabled = r.ok;
            },
          }, 'Post to discussion')
        : null,
      h('button', { class: 'btn', onclick: () => (sound.play('tap'), v.onPractice()) }, v.mode === 'daily' ? 'Practice this print' : 'Try again'),
      h('button', { class: 'btn ghost', onclick: () => (sound.play('tap'), v.onArchive()) }, h('span', { class: 'ico', html: ICONS.drawer }), 'Archive drawer'),
    ),
  );
  showImage(0);
  return el;
};

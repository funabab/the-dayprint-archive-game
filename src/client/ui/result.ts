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
  /** The print as it arrived, the archive original, and the player's finished print when there is one. */
  images: { before: HTMLCanvasElement; archive: HTMLCanvasElement; yours: HTMLCanvasElement | null };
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

/** Before and after under one sliding divider, with the archive original a button away. */
const compare = (v: ResultView) => {
  const { before, archive, yours } = v.images;
  let showArchive = !yours;
  const after = h('div', { class: 'cmp-after' });
  const tagL = h('span', { class: 'cmp-tag l' }, 'Before');
  const tagR = h('span', { class: 'cmp-tag r' });
  const box = h(
    'div',
    { class: 'cmp', role: 'slider', tabindex: 0, 'aria-label': 'Slide to compare before and after', 'aria-valuemin': 0, 'aria-valuemax': 100 },
    after,
    h('div', { class: 'cmp-clip' }, before),
    h('div', { class: 'cmp-bar' }, h('span', { class: 'cmp-grip', html: ICONS.swipe })),
    tagL,
    tagR,
  );
  const toggle = yours
    ? h('button', {
        class: 'btn ghost cmp-toggle',
        onclick: () => {
          sound.play('paper');
          showArchive = !showArchive;
          paint();
        },
      })
    : null;
  const paint = () => {
    after.replaceChildren(showArchive ? archive : (yours ?? archive));
    tagR.textContent = showArchive ? 'Archive original' : 'Your print';
    if (toggle) toggle.textContent = showArchive ? 'Show your print' : 'Show the archive original';
  };
  let at = 0.5;
  const set = (p: number) => {
    at = Math.max(0, Math.min(1, p));
    box.style.setProperty('--at', `${at * 100}%`);
    box.setAttribute('aria-valuenow', String(Math.round(at * 100)));
  };
  let held = -1;
  const from = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    set((e.clientX - r.left) / r.width);
  };
  box.addEventListener('pointerdown', (e) => {
    held = e.pointerId;
    try {
      box.setPointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    box.classList.remove('demo');
    from(e);
  });
  box.addEventListener('pointermove', (e) => {
    if (held === e.pointerId) from(e);
  });
  const drop = () => (held = -1);
  box.addEventListener('pointerup', drop);
  box.addEventListener('pointercancel', drop);
  box.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowLeft' ? -0.05 : e.key === 'ArrowRight' ? 0.05 : 0;
    if (!d) return;
    e.preventDefault();
    box.classList.remove('demo');
    set(at + d);
  });
  paint();
  set(0.5);
  // one sweep on arrival shows that the divider moves
  box.classList.add('demo');
  return h('div', { class: 'res-compare' }, h('div', { class: 'res-mat' }, box), toggle);
};

/** Types a caption out letter by letter. The full text holds its space from the start; a tap finishes it. */
const typed = (text: string) => {
  const done = h('span', {});
  const rest = h('span', { class: 'type-rest' }, text);
  const el = h('p', { class: 'type', title: 'Tap to finish' }, done, h('span', { class: 'type-caret' }), rest);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    done.textContent = text;
    rest.textContent = '';
    return el;
  }
  let i = 0;
  const finish = () => {
    i = text.length;
    done.textContent = text;
    rest.textContent = '';
    el.classList.add('done');
  };
  const step = () => {
    if (i >= text.length || !el.isConnected) return finish();
    i = Math.min(text.length, i + 2);
    done.textContent = text.slice(0, i);
    rest.textContent = text.slice(i);
    if (i % 6 === 0) sound.play('tick');
    const ch = text[i - 1];
    window.setTimeout(step, ch === '.' || ch === ';' || ch === ':' ? 190 : ch === ',' ? 90 : 26);
  };
  el.addEventListener('click', finish);
  window.setTimeout(step, 900);
  return el;
};

export const renderResult = (v: ResultView): HTMLElement => {
  const { ed, result } = v;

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

  const kicker = v.mode === 'daily' ? (v.previously ? 'Already filed today' : 'Filed to the archive') : v.mode === 'lab' ? 'Tool lab result' : 'Practice result';

  return h(
    'section',
    { class: 'result', role: 'dialog', 'aria-label': 'Restoration filed' },
    compare(v),
    h(
      'div',
      { class: 'res-story' },
      h(
        'header',
        { class: 'res-grade' },
        h('div', { class: 'res-kicker' }, kicker),
        h('h2', { class: 'res-ribbon' }, gradeLabel(result.grade)),
        starRow(result.grade, 3, 'stars big'),
        h('div', { class: 'grade-num' }, `${result.grade.toFixed(1)} / 3`),
      ),
      h(
        'div',
        { class: 'res-card record' },
        h('div', { class: 'record-date' }, formatEventDate(ed.eventDate)),
        h('h3', {}, ed.title),
        typed(ed.reveal.caption),
        h(
          'div',
          { class: 'record-foot' },
          h('button', { class: 'btn primary', onclick: () => openExternal(ed.reveal.sourceUrl) }, 'Read the record', h('span', { class: 'ico', html: ICONS.external })),
          h('span', { class: 'credit' }, `Photo: ${ed.reveal.credit.split(' · ')[0]}`),
        ),
      ),
    ),
    h(
      'div',
      { class: 'res-score' },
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
    ),
  );
};

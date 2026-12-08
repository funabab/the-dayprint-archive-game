import { formatFullDate, formatMonthDay } from '../../shared/editions';
import type { Edition, EditionStats, LineKind, PlayResult, Streak } from '../../shared/types';
import { sound } from '../audio';
import { gradeLabel } from '../engine/score';
import { api, onReddit, openExternal, share, toast } from '../platform';
import { h, ICONS, starRow } from './dom';

const STEP_SHORT: Record<LineKind, string> = {
  diagnose: 'Work order',
  date: 'Dating',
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
    // no year and no title: other players have not dated it yet
    `The Dayprint Archive · ${formatMonthDay(ed.day)}`,
    r.steps.map((s) => `${STEP_SHORT[s.kind]} ${starText(s.stars)}`).join(' · '),
    `${gradeLabel(r.grade)} (${r.grade.toFixed(1)}/3)${r.blind ? ' · worked blind' : ''}`,
  ].join('\n');

/**
 * The player's print against the archive original, under one sliding divider.
 * A button swaps the player's side for the print as it arrived.
 */
const compare = (v: ResultView) => {
  const { before, archive, yours } = v.images;
  let showBefore = !yours;
  const left = h('div', { class: 'cmp-clip' });
  const tagL = h('span', { class: 'cmp-tag l' });
  const box = h(
    'div',
    { class: 'cmp', role: 'slider', tabindex: 0, 'aria-label': 'Slide to compare with the archive original', 'aria-valuemin': 0, 'aria-valuemax': 100 },
    h('div', { class: 'cmp-after' }, archive),
    left,
    h('div', { class: 'cmp-bar' }, h('span', { class: 'cmp-grip', html: ICONS.swipe })),
    tagL,
    h('span', { class: 'cmp-tag r' }, 'Archive original'),
  );
  const toggle = yours
    ? h('button', {
        class: 'cmp-toggle',
        onclick: () => {
          sound.play('paper');
          showBefore = !showBefore;
          paint();
        },
      })
    : null;
  const paint = () => {
    left.replaceChildren(showBefore ? before : (yours ?? before));
    tagL.textContent = showBefore ? 'As it arrived' : 'Your print';
    if (toggle) toggle.textContent = showBefore ? 'Show mine' : 'Show before';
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
  const rec = ed.record;

  const kicker = v.mode === 'daily' ? (v.previously ? 'Already filed today' : 'Filed to the archive') : v.mode === 'lab' ? 'Tool lab result' : 'Practice result';

  const community =
    v.mode === 'daily' && (v.streak || v.stats)
      ? h(
          'div',
          { class: 'res-foot' },
          v.streak ? h('span', { class: 'streak' }, h('span', { class: 'flame', html: ICONS.flame }), `${v.streak.current}-day streak`) : null,
          v.stats
            ? h(
                'span',
                { class: 'community' },
                h(
                  'span',
                  { class: 'bars', 'aria-hidden': 'true' },
                  v.stats.distribution.map((n, i) => {
                    const max = Math.max(1, ...v.stats!.distribution);
                    return h('span', { class: `bar ${Math.round(result.grade) === i ? 'mine' : ''}`, style: `height:${Math.max(12, (n / max) * 100)}%` });
                  }),
                ),
                `${v.stats.plays} filed · avg ${v.stats.average.toFixed(1)}★`,
              )
            : null,
        )
      : null;

  return h(
    'section',
    { class: 'result', role: 'dialog', 'aria-label': 'Restoration filed' },
    compare(v),
    h(
      'div',
      { class: 'res-side' },
      h(
        'header',
        { class: 'res-grade' },
        h('div', { class: 'res-kicker' }, kicker),
        h('h2', { class: 'res-ribbon' }, gradeLabel(result.grade)),
        starRow(result.grade, 3, 'stars big'),
        result.blind ? h('div', { class: 'res-blind' }, 'Worked blind') : null,
      ),
      h(
        'div',
        { class: 'res-card' },
        h(
          'ul',
          { class: 'step-results' },
          result.steps.map((s) => h('li', { title: s.note }, h('span', { class: 'sr-name' }, STEP_SHORT[s.kind]), h('span', { class: 'sr-note' }, s.note), starRow(s.stars, 3, 'stars small'))),
        ),
        v.changes.length ? h('div', { class: 'changes' }, v.changes.map((c) => h('p', {}, c))) : null,
        community,
      ),
      // the print's story: present once the server has released its record
      rec
        ? h(
            'div',
            { class: 'record' },
            h('div', { class: 'record-date' }, ed.day ? `${formatFullDate(ed.day, rec.year)} · ${rec.title}` : rec.title),
            typed(rec.caption),
            h(
              'div',
              { class: 'record-foot' },
              h('button', { class: 'link', onclick: () => openExternal(rec.sourceUrl) }, 'Read the record', h('span', { class: 'ico', html: ICONS.external })),
              h('span', { class: 'credit' }, `Photo: ${rec.credit.split(' · ')[0]}`),
            ),
          )
        : null,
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
            }, 'Share')
          : null,
        v.mode === 'daily' && onReddit()
          ? h('button', {
              class: 'btn ghost',
              onclick: async (e: Event) => {
                const b = e.currentTarget as HTMLButtonElement;
                b.disabled = true;
                const r = await api.comment(shareText(ed, result));
                toast(r.ok ? 'Posted under the results comment, from your account' : r.message ?? 'Could not post');
                b.disabled = r.ok;
              },
            }, 'Comment my score')
          : null,
        h('button', { class: 'btn ghost', onclick: () => (sound.play('tap'), v.onPractice()) }, v.mode === 'daily' ? 'Practice' : 'Retry'),
        h('button', { class: 'btn ghost', onclick: () => (sound.play('tap'), v.onArchive()) }, h('span', { class: 'ico', html: ICONS.drawer }), 'Archive'),
      ),
    ),
  );
};

import type { InitResponse } from '../shared/api';
import { CATALOG, editionForDay, findEntry, formatFullDate, formatMonthDay, LAB, STEP, UNIDENTIFIED, utcDay } from '../shared/editions';
import type { Entry } from '../shared/editions';
import type { Draft, Edition, PlayResult, StepKind, StepResult, StepSpec, Vec2 } from '../shared/types';
import { sound } from './audio';
import { loadImage } from './engine/damage';
import { luma } from './engine/raster';
import { gradeLabel, gradeOf, scoreCast, scoreColorize, scoreHeal, scoreStep, scoreTone, stripPatches, type Verdict } from './engine/score';
import { applyPose, IDENTITY_CAST, IDENTITY_TONE, Workbench } from './engine/workbench';
import { loadModels, type ModelName } from './scene/assets';
import { Bench, type HeldTool, type Hit } from './scene/bench';
import { $, h, ICONS, starRow } from './ui/dom';
import { renderResult } from './ui/result';
import { api, keptPrint, loadEdition, onReddit, openExternal, practice, soundPref, toast } from './platform';

/** Where a player reports a problem with a print or the game: the community's moderators. */
const REPORT_URL = 'https://www.reddit.com/message/compose?to=r/DayprintArchive';
import type * as THREE from 'three';

type Mode = 'daily' | 'practice' | 'lab';
type ToolKey = 'hand' | 'loupe' | 'tweezers' | 'bulb' | 'brush' | 'pen' | 'levels' | 'balance' | 'tint';

type ToolInfo = { label: string; step: StepKind | null; model: ModelName; held: HeldTool; tip: string };

const TOOLS: Record<ToolKey, ToolInfo> = {
  hand: { label: 'Inspect', step: null, model: 'glove', held: 'glove', tip: 'Look the print over before you treat it. Tap the note pinned to it.' },
  loupe: { label: 'Loupe', step: null, model: 'loupe', held: 'loupe', tip: 'Drag over the print to magnify it.' },
  tweezers: { label: 'Tweezers', step: 'tear', model: 'tweezers', held: 'tweezers', tip: 'Drag the loose piece. Tap a feature to pin it, then swing.' },
  bulb: { label: 'Air bulb', step: 'dust', model: 'air_bulb', held: 'bulb', tip: 'Squeeze near loose dust. Hold and drag to keep puffing.' },
  brush: { label: 'Soft brush', step: 'dust', model: 'soft_brush', held: 'brush', tip: 'Sweeps fast, but bristles can scuff a print.' },
  pen: { label: 'Retouch pen', step: 'heal', model: 'retouch_pen', held: 'pen', tip: 'Pick a clean source, then paint over the damage.' },
  levels: { label: 'Levels', step: 'tone', model: 'step_wedge', held: null, tip: 'Set the black, mid and white points.' },
  balance: { label: 'Balance', step: 'cast', model: 'colour_dial', held: null, tip: 'Pull the colour back to neutral.' },
  tint: { label: 'Tint brush', step: 'colorize', model: 'tint_brush', held: 'tint', tip: 'Tint one documented object at a time.' },
};

const STEP_TOOLS: Record<StepKind, ToolKey[]> = {
  tear: ['tweezers'],
  dust: ['bulb', 'brush'],
  heal: ['pen'],
  tone: ['levels'],
  cast: ['balance'],
  colorize: ['tint'],
};

/** Every fault a print can arrive with. The player decides which of them this print has. */
const FAULTS: { kind: StepKind; name: string; tell: string }[] = [
  { kind: 'tear', name: 'Torn print', tell: 'A piece has come away from the rest.' },
  { kind: 'dust', name: 'Loose dust', tell: 'Flecks that throw a shadow when you tilt the print.' },
  { kind: 'heal', name: 'Scratches', tell: 'Pale lines or specks in the emulsion itself.' },
  { kind: 'tone', name: 'Faded tone', tell: 'The darkest parts are grey, not black.' },
  { kind: 'cast', name: 'Colour cast', tell: 'The paper and the greys lean warm or cool.' },
  { kind: 'colorize', name: 'Colour study', tell: 'Only when the note asks for one.' },
];

const YEAR_MIN = 1840;
const YEAR_MAX = 2000;

const STAMP_TITLE = ['Spoiled', 'Rough', 'Good', 'Clean'];

type Gesture =
  | { kind: 'tilt'; x0: number; y0: number; tx: number; ty: number; t0: number }
  | { kind: 'loupe' }
  | { kind: 'dragB'; last: Vec2; x0: number; y0: number; moved: number; hit: Hit | null; rotate: boolean }
  | { kind: 'tapB'; x0: number; y0: number; hit: Hit | null }
  | { kind: 'puff'; last: number }
  | { kind: 'sweep'; last: Vec2 }
  | { kind: 'paint'; last: Vec2; frag: 0 | 1 }
  | { kind: 'source'; hit: Hit }
  | { kind: 'pending'; x0: number; y0: number; hit: Hit; sx: number; sy: number }
  | { kind: 'pinch'; d0: number; z0: number; mx: number; my: number }
  | { kind: 'none' };

class Game {
  private root = $('#app');
  private stage = $('#stage');
  private ui = {
    title: $('#ed-title'),
    date: $('#ed-date'),
    origin: $('#ed-origin'),
    checklist: $('#checklist'),
    hint: $('#hint'),
    panel: $('#panel'),
    tip: $('#tooltip'),
    dock: $('#dock'),
    proof: $<HTMLButtonElement>('#proof'),
    lens: $('#lens'),
    lensCanvas: $<HTMLCanvasElement>('#lens canvas'),
    overlay: $('#overlay'),
    sound: $<HTMLButtonElement>('#btn-sound'),
  };
  private init!: InitResponse;
  private models!: Record<ModelName, THREE.Object3D>;
  private ed!: Edition;
  private mode: Mode = 'daily';
  private wb!: Workbench;
  private bench: Bench | null = null;
  private results = new Map<StepKind, Verdict>();
  private tool: ToolKey = 'hand';
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: Gesture = { kind: 'none' };
  private brush = { pen: 9, tint: 12 };
  private tintRegion = 0;
  private tintErase = false;
  private raked = false;
  private noteRead = false;
  /** Phone-width stage: the tool roll carries only the current step's tools. */
  private narrow = false;
  private pickingSource = false;
  private sourceFrag: 0 | 1 = 0;
  private lastHover: Hit | null = null;
  private panelRefresh: (() => void) | null = null;
  private combo = 0;
  private comboAt = 0;
  private lastScuffPop = 0;
  private cheered = new Set<string>();
  private refreshQueued = false;
  private warnedFixedA = false;
  /** The result screen of the print on the bench, kept so the archive drawer can hand back to it. */
  private resultSheet: HTMLElement | null = null;
  private toldSeek = false;
  private dwell = 0;
  private lastTouch: PointerEvent | null = null;
  private settleAnim = 0;
  private tourAt = -1;
  private meterAt = 0;
  private finished = false;
  /** The work order in force: the steps to treat, in the order the player signed for. Empty until they sign. */
  private order: StepSpec[] = [];
  /** The faults ticked on the draft work order, in the order they were ticked. */
  private draft: StepKind[] = [];
  private diagnosis: StepResult | null = null;
  /** Working blind: the gauges stay off the bench for this print, chosen on the work order. */
  private blind = false;

  async boot() {
    const faces = ['Patrick Hand', 'Lilita One', 'Special Elite'].map((f) => document.fonts?.load(`16px "${f}"`).catch(() => null));
    const [init, models] = await Promise.all([api.init(), loadModels(''), ...faces]);
    this.init = init;
    this.models = models;
    const remembered = soundPref.get();
    if (remembered) sound.setMode(remembered);
    const soundIcon = () => {
      this.ui.sound.innerHTML = sound.mode === 'all' ? ICONS.music : sound.mode === 'sfx' ? ICONS.sound : ICONS.mute;
      this.ui.sound.setAttribute('aria-label', sound.mode === 'all' ? 'Sound: music and effects' : sound.mode === 'sfx' ? 'Sound: effects only' : 'Sound: off');
    };
    soundIcon();
    this.ui.sound.onclick = () => {
      sound.unlock();
      const mode = sound.cycle();
      soundPref.set(mode);
      soundIcon();
      this.flash(mode === 'all' ? 'Music and sounds on' : mode === 'sfx' ? 'Sounds only, music off' : 'Sound off');
    };
    $('#btn-archive').onclick = () => (sound.unlock(), sound.play('tap'), this.openArchive());
    $('#btn-help').onclick = () => (sound.unlock(), sound.play('tap'), this.showIntro(true));
    $('#btn-fit').onclick = () => this.bench?.setZoom(1);
    $('#btn-list').onclick = () => (sound.play('paper'), this.toggleList());
    this.ui.proof.onclick = () => this.proof();
    window.addEventListener('pointerdown', () => sound.unlock(), { capture: true });
    window.addEventListener('keydown', (e) => this.onKey(e));
    // the hint can wrap onto a second line once the fonts load or the text changes: the print must move down with it
    const relayout = new ResizeObserver(() => this.layout());
    for (const el of [this.root, $('#topbar'), this.ui.dock]) relayout.observe(el);

    const params = new URLSearchParams(location.search);
    const asked = findEntry(params.get('edition'));
    const mode = (params.get('mode') as Mode | null) ?? (asked?.lab ? 'lab' : asked && asked.id !== init.editionId ? 'practice' : 'daily');
    const ed = await loadEdition((asked ?? findEntry(init.editionId) ?? CATALOG[0]!).id);
    if (mode === 'daily' && init.result) {
      // already filed: the server has released this print's record
      if (init.record) ed.record = init.record;
      await this.start(ed, 'daily');
      await this.showPreviousResult(init.result);
      return;
    }
    await this.start(ed, mode);
    if (mode === 'daily' && init.draft && this.resume(init.draft)) return;
    if (mode === 'daily' && !practice.seenIntro()) this.showIntro(false);
    else this.showAccession();
  }

  /* ================================================================ session */

  async start(ed: Edition, mode: Mode) {
    this.root.classList.add('loading');
    this.ed = ed;
    this.mode = mode;
    this.results.clear();
    this.cheered.clear();
    this.combo = 0;
    this.finished = false;
    this.resultSheet = null;
    this.order = mode === 'lab' ? ed.steps : [];
    this.draft = [];
    this.diagnosis = null;
    this.blind = false;
    this.root.classList.remove('blind');
    this.tool = 'hand';
    this.pickingSource = false;
    this.tintRegion = 0;
    this.tintErase = false;
    this.ui.overlay.replaceChildren();
    this.bench?.dispose();
    this.bench = null;
    const img = await loadImage(ed.image.src);
    this.wb = new Workbench(ed, img);
    this.bench = new Bench(this.stage, this.wb, this.models);
    this.bench.onFrame = () => {
      this.positionLens();
      this.positionNote();
      $('#btn-fit').hidden = (this.bench?.getZoom() ?? 1) < 1.02;
    };
    this.wb.on((e) => {
      if (e.type === 'warning') {
        sound.play('warn');
        this.flash(e.message, 'warn');
      }
      if (e.type === 'pixels') this.queuePanelRefresh();
    });
    this.wb.refresh();
    this.bindPointers(this.bench.canvas);
    this.ui.title.textContent = mode === 'lab' ? (ed.title ?? '') : UNIDENTIFIED;
    this.ui.date.textContent = mode === 'lab' ? 'Tool lab' : `${formatMonthDay(ed.day)}, year unknown`;
    this.ui.origin.textContent = mode === 'daily' ? ed.origin : mode === 'practice' ? 'Practice copy' : 'Practice sheet';
    this.root.dataset.mode = mode;
    this.renderTray();
    this.selectTool(this.defaultTool());
    this.root.classList.remove('loading');
    this.layout();
  }

  /** The step the work order says comes next. */
  private nextStep(): StepSpec | undefined {
    return this.order.find((s) => !this.results.has(s.kind));
  }

  private defaultTool(): ToolKey {
    const next = this.nextStep();
    return next ? STEP_TOOLS[next.kind][0]! : 'hand';
  }

  /* ================================================================ layout */

  private layout() {
    if (!this.bench) return;
    const W = this.root.clientWidth;
    const H = this.root.clientHeight;
    this.root.classList.toggle('wide', W >= 620);
    const top = $('#topbar').getBoundingClientRect().height || 56;
    const dock = this.ui.dock.getBoundingClientRect().height;
    this.root.style.setProperty('--top-h', `${top}px`);
    // the print and the tool roll share the stage between the hint and the dock
    this.bench.setLayout(8, top - 8, W - 16, Math.max(140, H - top - dock - 6));
    const narrow = W < 620;
    if (narrow !== this.narrow) {
      this.narrow = narrow;
      this.renderTray();
    }
    if (this.tourAt >= 0 && this.ui.overlay.querySelector('.tour')) this.tour(this.tourAt);
  }

  private toggleList(open = !this.root.classList.contains('list-open')) {
    this.root.classList.toggle('list-open', open);
    $('#btn-list').setAttribute('aria-expanded', String(open));
    $('#btn-list').classList.toggle('on', open);
  }

  /* ================================================================ tray / checklist */

  /** Tools proofed already: they stay on the roll but cannot be picked up. */
  private doneTools(): ToolKey[] {
    return this.rackKeys().filter((k) => {
      const step = TOOLS[k].step;
      return step ? this.results.has(step) : false;
    });
  }

  private rackKeys(): ToolKey[] {
    const keys: ToolKey[] = ['hand', 'loupe'];
    // the order is binding, so on a phone only the step in hand is laid out and the print gets the room
    const next = this.nextStep();
    const steps = this.narrow ? (next ? [next] : []) : this.order;
    for (const s of steps) for (const t of STEP_TOOLS[s.kind]) if (!keys.includes(t)) keys.push(t);
    return keys;
  }

  /** Lays this print's tools out on the roll below the mat. */
  private renderTray() {
    this.bench?.setRack(this.rackKeys().map((k) => ({ key: k, model: TOOLS[k].model, label: TOOLS[k].label })), this.tool, this.doneTools());
    this.renderChecklist();
  }

  private renderChecklist() {
    const active = TOOLS[this.tool].step;
    const total = this.order.length;
    const all = total > 0 && this.results.size === total;
    const next = this.nextStep();
    this.ui.checklist.replaceChildren(h('div', { class: 'cl-paper' },
      h('div', { class: 'cl-head' }, h('span', {}, 'Work order'), total ? h('span', { class: `cl-count ${all ? 'all' : ''}` }, `${this.results.size}/${total}`) : null),
      ...(total
        ? this.order.map((s, i) => {
            const v = this.results.get(s.kind);
            return h(
              'button',
              {
                class: `cl-item ${active === s.kind ? 'on' : ''} ${v ? 'done' : ''}`,
                onclick: () => {
                  sound.play('tap');
                  this.toggleList(false);
                  if (!v) this.takeTool(STEP_TOOLS[s.kind][0]!, true);
                },
              },
              h('span', { class: 'cl-num' }, v ? '✓' : String(i + 1)),
              h('span', { class: 'cl-label' }, s.label),
              v ? starRow(v.stars, 3, 'stars small') : h('span', { class: 'cl-todo' }, s === next ? 'next' : 'later'),
            );
          })
        : [
            h('p', { class: 'cl-blank' }, 'Nothing written yet. Examine the print, then list its faults in the order you will treat them.'),
            h('button', { class: 'btn primary', onclick: () => (sound.play('paper'), this.toggleList(false), this.openDiagnosis()) }, 'Start'),
          ]),
    ));
    $('#btn-list').dataset.count = total ? `${this.results.size}/${total}` : '?';
    $('#btn-list').classList.toggle('all', all);
  }

  private selectTool(k: ToolKey) {
    this.tool = k;
    // the pin belongs to the tweezers: put it away with them
    if (k !== 'tweezers' && this.wb.pin) {
      this.wb.pin = null;
      this.wb.emit({ type: 'pose' });
    }
    this.pickingSource = k === 'pen' && !this.wb.source;
    if (this.raked || k === 'hand') {
      this.raked = false;
      this.bench?.setTilt(0, 0);
    }
    this.bench?.hold(TOOLS[k].held);
    this.bench?.showCursor(null);
    this.bench?.showRegions(k === 'tint' ? this.tintRegion : null);
    this.bench?.showSource(k === 'pen' ? this.sourceWorld() : null);
    this.bench?.setRackState(k, this.doneTools());
    this.ui.tip.hidden = true;
    const step = TOOLS[k].step ? this.order.find((s) => s.kind === TOOLS[k].step) : null;
    const examine = !this.order.length && k === 'hand' ? 'Examine the print: tilt it, magnify it, read its note. Then write the work order.' : null;
    this.ui.hint.replaceChildren(h('span', { class: 'hint-tool' }, TOOLS[k].label), h('span', {}, step?.hint ?? examine ?? TOOLS[k].tip));
    this.renderPanel();
    this.renderChecklist();
    this.updateProof();
    this.layout();
  }

  private updateProof() {
    const step = TOOLS[this.tool].step;
    const b = this.ui.proof;
    const main = b.querySelector('.proof-main')!;
    const sub = b.querySelector('.proof-sub')!;
    // before the work order is signed, the key opens it
    if (!this.order.length) {
      b.hidden = false;
      b.disabled = false;
      main.textContent = 'Start';
      sub.textContent = '';
      return;
    }
    main.textContent = 'Submit';
    sub.textContent = '';
    const spec = step ? this.order.find((s) => s.kind === step) : null;
    // the stamp is only on the bench while there is something to proof
    b.hidden = !step || !spec;
    if (!step || !spec) return;
    const done = this.results.has(step);
    b.disabled = done || !this.wb.touched.has(step);
    if (done) main.textContent = 'Done';
  }

  /* ================================================================ panels */

  private queuePanelRefresh() {
    if (this.refreshQueued || !this.panelRefresh) return;
    this.refreshQueued = true;
    requestAnimationFrame(() => {
      this.refreshQueued = false;
      this.panelRefresh?.();
    });
  }

  /** A gesture written out: what the hand does, and what it does to the print. */
  private how(icon: string, act: string, what: string) {
    return h('span', { class: 'how' }, h('span', { class: 'how-ico', html: icon }), h('b', {}, act), ` ${what}`);
  }

  /** A round bench button with its name under it. */
  private knob(icon: string, label: string, onclick: () => void, opts: { on?: boolean; disabled?: boolean } = {}) {
    return h('button', { class: `knob ${opts.on ? 'on' : ''}`, disabled: !!opts.disabled, onclick },
      h('span', { class: 'knob-cap', html: icon }),
      h('small', {}, label),
    );
  }

  private gauge(label: string, fill: number, id = '') {
    return h('div', { class: 'gauge' }, h('span', {}, label), h('div', { class: 'meter', id }, h('span', { class: 'meter-fill', style: `width:${fill * 100}%` })));
  }

  private renderPanel() {
    this.panelRefresh = null;
    const p = this.ui.panel;
    const wb = this.wb;
    const reset = (kind: StepKind, label = 'Reset') =>
      this.knob(ICONS.undo, label, () => {
        sound.play('tap');
        wb.resetStep(kind);
        if (kind === 'heal') {
          this.pickingSource = true;
          this.bench?.showSource(null);
        }
        this.renderPanel();
        this.updateProof();
      });
    // inspecting needs no controls, only a reminder of the gestures
    p.dataset.kind = this.tool === 'hand' || this.tool === 'loupe' ? 'hows' : 'tools';

    switch (this.tool) {
      case 'hand':
        p.replaceChildren(
          this.how(ICONS.drag, 'Drag', 'to tilt'),
          this.how(ICONS.pinch, 'Pinch or scroll', 'to zoom'),
        );
        break;
      case 'loupe':
        p.replaceChildren(
          this.how(ICONS.press, 'Press and drag', 'to magnify'),
          this.how(ICONS.pinch, 'Pinch or scroll', 'to zoom'),
        );
        break;
      case 'tweezers': {
        const tear = this.ed.damage.tear;
        p.replaceChildren(
          h('div', { class: 'knobs' },
            this.knob(ICONS.rotL, 'Turn left', () => this.nudgeRotate(-0.2)),
            this.knob(ICONS.rotR, 'Turn right', () => this.nudgeRotate(0.2)),
            this.knob(ICONS.pin, wb.pin ? 'Unpin' : 'No pin', () => {
              wb.pin = null;
              wb.emit({ type: 'pose' });
              sound.play('tap');
              this.renderPanel();
            }, { on: !!wb.pin, disabled: !wb.pin }),
            reset('tear'),
          ),
          h('p', { class: 'panel-note' }, wb.pin
            ? 'Pinned. Drag the loose piece to swing it around the pin.'
            : tear ? `Line up ${tear.landmarks[0].label}, tap it to pin, then swing until ${tear.landmarks[1].label} meets too.` : ''),
        );
        break;
      }
      case 'bulb':
      case 'brush': {
        const lifted = () => 1 - wb.aliveDust() / Math.max(1, wb.dust.length);
        const g = this.gauge('Dust lifted', lifted());
        p.replaceChildren(
          this.knob(ICONS.lamp, 'Rake light', () => {
            sound.play('tap');
            this.raked = !this.raked;
            this.bench?.setTilt(0, this.raked ? -20 : 0);
            this.renderPanel();
          }, { on: this.raked }),
          g,
          ...(this.tool === 'brush' ? [h('p', { class: 'panel-note warn' }, 'Bristles drag grit across the emulsion. Lift loose dust with air first.')] : []),
        );
        this.panelRefresh = () => {
          g.querySelector<HTMLElement>('.meter-fill')!.style.width = `${lifted() * 100}%`;
        };
        break;
      }
      case 'pen':
        p.replaceChildren(
          this.knob(ICONS.target, this.pickingSource || !wb.source ? 'Tap print' : 'New source', () => {
            sound.play('tap');
            this.pickingSource = !this.pickingSource;
            this.renderPanel();
          }, { on: this.pickingSource || !wb.source }),
          this.slider('Size', 3, 26, this.brush.pen, (v) => (this.brush.pen = v)),
          this.gauge('Retouched', 1 - wb.healLeft(), 'heal-meter'),
          reset('heal', 'Undo'),
        );
        break;
      case 'levels':
        this.levelsPanel(reset('tone'));
        break;
      case 'balance':
        this.balancePanel(reset('cast'));
        break;
      case 'tint':
        this.tintPanel(reset('colorize', 'Clear'));
        break;
    }
  }

  private slider(label: string, min: number, max: number, value: number, onInput: (v: number) => void, step = 1) {
    const input = h('input', {
      type: 'range',
      min,
      max,
      step,
      value,
      'aria-label': label,
      oninput: (e: Event) => {
        onInput(Number((e.target as HTMLInputElement).value));
        sound.play('tick');
      },
    });
    return h('label', { class: 'slider' }, h('span', {}, label), input);
  }

  /**
   * Levels as one strip: the faded print's histogram is a hill squeezed into the
   * middle, and three markers under it set where black, mid grey and white fall.
   */
  private levelsPanel(resetBtn: HTMLElement) {
    const wb = this.wb;
    const t = { ...wb.tone };
    const W = 280;
    const H = 54;
    const hist = h('canvas', { class: 'hist', width: W, height: H });
    // the hill is drawn from the print as it lies, before any levels are applied
    const bins = new Float32Array(70);
    {
      const d = wb.work.data;
      const n = wb.w * wb.prep.photoHeight;
      for (let i = 0; i < n; i += 3) {
        const o = i * 4;
        bins[Math.min(69, Math.floor((luma(d[o]!, d[o + 1]!, d[o + 2]!) / 256) * 70))]! += 1;
      }
    }
    const peak = Math.max(...bins);
    const midAt = () => t.black + (t.white - t.black) * Math.pow(0.5, t.gamma);
    const drawHist = () => {
      const x = hist.getContext('2d')!;
      x.clearRect(0, 0, W, H);
      const bw = W / bins.length;
      bins.forEach((v, i) => {
        const at = (i + 0.5) / bins.length;
        // whatever lies outside the markers is cut off to solid black or white
        x.fillStyle = at < t.black || at > t.white ? '#e8543d' : '#fff3d6';
        const bh = Math.pow(v / peak, 0.5) * (H - 4);
        x.fillRect(i * bw + 0.5, H - bh, bw - 1, bh);
      });
    };
    const mark = (cls: string, label: string) => h('button', { class: `lv-mark ${cls}`, role: 'slider', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100 });
    const marks = { black: mark('black', 'Black point'), mid: mark('mid', 'Midtones'), white: mark('white', 'White point') };
    const track = h('div', { class: 'lv-track' }, marks.black, marks.mid, marks.white);
    const place = () => {
      marks.black.style.left = `${t.black * 100}%`;
      marks.white.style.left = `${t.white * 100}%`;
      marks.mid.style.left = `${midAt() * 100}%`;
      for (const [el, v] of [[marks.black, t.black], [marks.white, t.white], [marks.mid, midAt()]] as const) {
        el.setAttribute('aria-valuenow', String(Math.round(v * 100)));
      }
    };
    const apply = (which: keyof typeof marks, at: number) => {
      if (which === 'black') t.black = Math.max(0, Math.min(0.5, at, t.white - 0.08));
      else if (which === 'white') t.white = Math.min(1, Math.max(0.5, at, t.black + 0.08));
      else {
        const u = Math.max(0.02, Math.min(0.98, (at - t.black) / Math.max(0.01, t.white - t.black)));
        t.gamma = Math.max(0.5, Math.min(2, Math.log(u) / Math.log(0.5)));
      }
      place();
      drawHist();
      wb.setTone({ ...t });
    };
    (Object.keys(marks) as (keyof typeof marks)[]).forEach((which) => {
      const el = marks[which];
      const from = (e: PointerEvent) => {
        const r = track.getBoundingClientRect();
        apply(which, (e.clientX - r.left) / r.width);
        sound.play('tick');
      };
      let held = -1;
      el.addEventListener('pointerdown', (e) => {
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* pointer already released */
        }
        held = e.pointerId;
        e.preventDefault();
        el.focus();
      });
      el.addEventListener('pointermove', (e) => {
        if (held === e.pointerId) from(e);
      });
      const drop = () => (held = -1);
      el.addEventListener('pointerup', drop);
      el.addEventListener('pointercancel', drop);
      el.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowLeft' ? -0.01 : e.key === 'ArrowRight' ? 0.01 : 0;
        if (!d) return;
        e.preventDefault();
        apply(which, (which === 'black' ? t.black : which === 'white' ? t.white : midAt()) + d);
      });
    });
    const lamp = h('span', { class: 'lv-lamp' });
    const g = this.gauge('Range', 0);
    this.ui.panel.replaceChildren(
      h('div', { class: 'lv' }, h('div', { class: 'hist-wrap' }, hist), track),
      h('div', { class: 'lv-side' }, g, lamp),
      resetBtn,
    );
    place();
    drawHist();
    this.panelRefresh = () => {
      const v = scoreTone(wb);
      const clipped = /clipped|crushed/i.test(v.note);
      g.querySelector<HTMLElement>('.meter-fill')!.style.width = `${v.quality * 100}%`;
      lamp.textContent = clipped ? 'Detail is clipping!' : v.stars === 3 ? 'Full range' : v.quality < 0.38 ? 'Still flat and grey' : 'Opening up';
      lamp.className = `lv-lamp ${clipped ? 'bad' : v.stars === 3 ? 'ok' : ''}`;
      this.updateProof();
    };
    this.panelRefresh();
  }

  private balancePanel(resetBtn: HTMLElement) {
    const wb = this.wb;
    const cast = { ...wb.cast };
    const pad = h('div', { class: 'puck-pad', role: 'slider', 'aria-label': 'Colour balance', 'aria-valuemin': 0, 'aria-valuemax': 100, tabindex: 0 },
      h('span', { class: 'axis-l' }, 'Cool'),
      h('span', { class: 'axis-r' }, 'Warm'),
      h('span', { class: 'axis-t' }, 'Green'),
      h('span', { class: 'axis-b' }, 'Pink'),
    );
    const puck = h('span', { class: 'puck' });
    pad.append(puck);
    const place = () => {
      puck.style.left = `${50 + cast.temp * 46}%`;
      puck.style.top = `${50 + cast.tint * 46}%`;
      const side = (v: number, lo: string, hi: string) => (Math.abs(v) < 0.015 ? 'centre' : `${Math.round(Math.abs(v) * 100)} ${v < 0 ? lo : hi}`);
      pad.setAttribute('aria-valuenow', String(Math.round(50 + cast.temp * 50)));
      pad.setAttribute('aria-valuetext', `${side(cast.temp, 'cool', 'warm')}, ${side(cast.tint, 'green', 'pink')}`);
    };
    const setFrom = (e: PointerEvent) => {
      const r = pad.getBoundingClientRect();
      cast.temp = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) / 0.46));
      cast.tint = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) / 0.46));
      place();
      wb.setCast({ ...cast });
      sound.play('tick');
    };
    pad.addEventListener('pointerdown', (e) => {
      try {
        pad.setPointerCapture(e.pointerId);
      } catch {
        /* pointer already released */
      }
      setFrom(e);
    });
    pad.addEventListener('pointermove', (e) => {
      if (pad.hasPointerCapture(e.pointerId)) setFrom(e);
    });
    pad.addEventListener('keydown', (e) => {
      const step = 0.03;
      if (e.key === 'ArrowLeft') cast.temp -= step;
      else if (e.key === 'ArrowRight') cast.temp += step;
      else if (e.key === 'ArrowUp') cast.tint -= step;
      else if (e.key === 'ArrowDown') cast.tint += step;
      else return;
      e.preventDefault();
      cast.temp = Math.max(-1, Math.min(1, cast.temp));
      cast.tint = Math.max(-1, Math.min(1, cast.tint));
      place();
      wb.setCast({ ...cast });
    });
    place();
    const swatch = h('span', { class: 'swatch' });
    const lamp = h('span', { class: 'lv-lamp' });
    this.ui.panel.replaceChildren(
      pad,
      h('div', { class: 'lv-side' }, h('div', { class: 'gauge patch' }, h('span', {}, 'Grey patches'), swatch), lamp),
      resetBtn,
    );
    this.panelRefresh = () => {
      const mid = stripPatches(wb, wb.display.data)[3];
      if (mid) swatch.style.background = `rgb(${mid.map(Math.round).join(',')})`;
      // the same reading the proof is graded on, so "Neutral" here means a clean proof
      const v = scoreCast(wb);
      const ok = v.stars === 3;
      const lean = /warm/.test(v.note) ? 'Too warm' : /cool/.test(v.note) ? 'Too cool' : /green/.test(v.note) ? 'Too green' : /magenta/.test(v.note) ? 'Too pink' : 'Nearly there';
      lamp.textContent = ok ? 'Neutral' : `${lean} · off by ${v.detail ?? '?'}`;
      lamp.className = `lv-lamp ${ok ? 'ok' : ''}`;
      this.updateProof();
    };
    this.panelRefresh();
  }

  private tintPanel(resetBtn: HTMLElement) {
    const regions = this.ed.colorize?.regions ?? [];
    const unknown = this.ed.colorize?.unknown ?? [];
    const cur = regions[this.tintRegion];
    this.ui.panel.replaceChildren(
      h('div', { class: 'pots' },
        regions.map((r, i) =>
          h('button', {
            class: `pot ${i === this.tintRegion ? 'on' : ''}`,
            title: r.evidence.note,
            onclick: () => {
              sound.play('pick');
              this.tintRegion = i;
              this.tintErase = false;
              this.bench?.showRegions(i);
              this.renderPanel();
            },
          }, h('span', { class: 'pot-ink', style: `background:${r.swatch}` }), h('small', {}, r.label)),
        ),
        unknown.map((u) => h('span', { class: 'pot none', title: u.note }, h('span', { class: 'pot-ink hatch' }), h('small', {}, u.label))),
      ),
      ...(cur ? [h('div', { class: 'slip' }, h('p', {}, h('b', {}, `${cur.label}: `), cur.evidence.note, h('em', {}, ` ${cur.evidence.source}`)))] : []),
      h('div', { class: 'tint-ctl' },
        this.slider('Size', 3, 30, this.brush.tint, (v) => (this.brush.tint = v)),
        this.slider('Strength', 0.2, 1, this.wb.tintStrength, (v) => this.wb.setTintStrength(v), 0.05),
        this.gauge('Filled', this.wb.tintCoverage(this.tintRegion), 'tint-meter'),
        this.knob(ICONS.eraser, 'Eraser', () => {
          sound.play('tap');
          this.tintErase = !this.tintErase;
          this.renderPanel();
        }, { on: this.tintErase }),
        resetBtn,
      ),
    );
    this.panelRefresh = () => this.updateProof();
  }

  /* ================================================================ pointer input */

  private bindPointers(canvas: HTMLCanvasElement) {
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('pointercancel', (e) => this.onUp(e, true));
    canvas.addEventListener('pointerleave', () => {
      if (!this.pointers.size) {
        this.bench?.aimTool(null, false);
        this.bench?.showCursor(null);
      }
      this.hoverRoll(null);
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.bench?.zoomAt(this.bench.getZoom() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY);
    }, { passive: false });
    canvas.addEventListener('dblclick', () => this.bench?.setZoom(1));
  }

  private onDown(e: PointerEvent) {
    if (!this.bench || this.finished) return;
    if (!this.pointers.size && this.bench.noteAt(e.clientX, e.clientY)) {
      this.openNote();
      return;
    }
    const canvas = this.bench.canvas;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic or already-released pointer */
    }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) {
      this.cancelGesture();
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      this.gesture = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), z0: this.bench.getZoom(), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      return;
    }
    if (this.pointers.size > 2) return;
    const hit = this.bench.pick(e.clientX, e.clientY);
    const onRoll = hit ? null : this.bench.rackAt(e.clientX, e.clientY);
    if (onRoll) {
      this.pointers.delete(e.pointerId);
      this.takeTool(onRoll as ToolKey);
      return;
    }
    const wb = this.wb;
    switch (this.tool) {
      case 'hand':
      case 'levels':
      case 'balance': {
        const t = this.bench.getTilt();
        this.gesture = { kind: 'tilt', x0: e.clientX, y0: e.clientY, tx: t.x, ty: t.y, t0: performance.now() };
        // the gloved hand rests on the print while it tilts it
        if (this.tool === 'hand') this.bench.aimTool(hit?.world ?? null, true);
        break;
      }
      case 'loupe':
        this.gesture = { kind: 'loupe' };
        this.showLens(e.clientX, e.clientY, hit);
        break;
      case 'tweezers': {
        if (!wb.pose) {
          this.flash('This print isn’t torn.');
          break;
        }
        if (hit?.frag === 0 && !this.warnedFixedA) {
          this.warnedFixedA = true;
          this.flash('That half is held down by a weight. Lift the loose piece.');
        }
        const plane = this.bench.pickPlane(e.clientX, e.clientY);
        if (hit?.frag === 1 && plane) {
          this.gesture = { kind: 'dragB', last: plane, x0: e.clientX, y0: e.clientY, moved: 0, hit, rotate: !!wb.pin };
          this.bench.setLift(1, 0.07);
          sound.play('paper');
        } else this.gesture = { kind: 'tapB', x0: e.clientX, y0: e.clientY, hit };
        this.bench.aimTool(hit?.world ?? plane, true);
        break;
      }
      case 'bulb': {
        if (!hit) break;
        this.pressStroke(e, hit);
        break;
      }
      case 'brush': {
        if (!hit) break;
        this.gesture = { kind: 'sweep', last: hit.world };
        this.bench.aimTool(hit.world, true);
        this.touchLens(e, hit, 40);
        break;
      }
      case 'pen': {
        if (!hit) break;
        if (e.pointerType === 'touch' && (this.pickingSource || !wb.source)) {
          // a finger hides the spot: aim in the bubble, and the sample is taken on release
          this.gesture = { kind: 'source', hit };
          this.bench.aimTool(hit.world, true);
          this.bench.showCursor(hit.world, this.brush.pen, '#e2533f');
          this.touchLens(e, hit, this.brush.pen, '#e2533f');
          break;
        }
        if (this.pickingSource || !wb.source) {
          wb.setSource(hit.local);
          this.sourceFrag = hit.frag;
          this.pickingSource = false;
          sound.play('pin');
          this.bench.showSource(this.sourceWorld());
          this.renderPanel();
          break;
        }
        this.pressStroke(e, hit);
        break;
      }
      case 'tint': {
        if (!hit) break;
        this.pressStroke(e, hit);
        break;
      }
    }
    this.updateProof();
  }

  /**
   * A press with the bulb, the pen or the tint brush. A mouse starts work at once. A finger may be
   * the first of a pinch, so by touch the work waits until the finger moves or lifts: a pinch then
   * leaves no puff, no dab, and the pen's sample where it was.
   */
  private pressStroke(e: PointerEvent, hit: Hit) {
    if (e.pointerType !== 'touch') {
      this.beginStroke(e, hit);
      return;
    }
    this.gesture = { kind: 'pending', x0: e.clientX, y0: e.clientY, hit, sx: e.clientX, sy: e.clientY };
    if (this.tool === 'pen') {
      this.seek(e, hit);
      if (!this.toldSeek) {
        this.toldSeek = true;
        this.flash('Slide onto the scratch. The pen starts when it touches it.');
      }
      return;
    }
    this.bench?.aimTool(hit.world, true);
    this.touchLens(e, hit, this.tool === 'bulb' ? 55 : this.brush.tint, this.tool === 'tint' ? '#e8a35a' : '#ffffff');
  }

  /** How close the middle of the pen's ring must come to a scratch before the pen starts. */
  private penReach() {
    return this.brush.pen * 0.6;
  }

  /**
   * The pen under a finger, on its way to a scratch: it shows where it is and paints nothing.
   * It starts by itself on the first damage it touches, or where it has been held still.
   */
  private seek(e: PointerEvent, hit: Hit) {
    const faint = 'rgba(255,255,255,0.45)';
    this.lastTouch = e;
    this.bench?.aimTool(hit.world, true);
    this.bench?.showCursor(hit.world, this.brush.pen, faint);
    this.touchLens(e, hit, this.brush.pen, faint);
    window.clearTimeout(this.dwell);
    this.dwell = window.setTimeout(() => {
      const g = this.gesture;
      if (g.kind === 'pending' && this.tool === 'pen' && this.lastTouch) this.beginStroke(this.lastTouch, g.hit);
    }, 450);
  }

  private beginStroke(e: PointerEvent, hit: Hit) {
    window.clearTimeout(this.dwell);
    const wb = this.wb;
    if (!this.bench) return;
    this.gesture = { kind: 'none' };
    if (this.tool === 'bulb') {
      this.doPuff(hit);
      this.gesture = { kind: 'puff', last: performance.now() };
      this.touchLens(e, hit, 55);
    } else if (this.tool === 'pen') {
      if (!wb.beginHeal(hit.local)) return;
      this.gesture = { kind: 'paint', last: hit.local, frag: hit.frag };
      wb.healDab(hit.local, this.brush.pen);
      sound.play('pen');
      this.bench.aimTool(hit.world, true);
      this.bench.showSource(this.sourceWorld(hit.local, hit.frag));
      this.touchLens(e, hit, this.brush.pen);
    } else if (this.tool === 'tint') {
      this.gesture = { kind: 'paint', last: hit.local, frag: hit.frag };
      wb.tintDab(hit.local, this.brush.tint, this.tintRegion, this.tintErase);
      sound.play('tint');
      this.bench.aimTool(hit.world, true);
      this.touchLens(e, hit, this.brush.tint, '#e8a35a');
    }
  }

  private onMove(e: PointerEvent) {
    if (!this.bench || this.finished) return;
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    let g = this.gesture;
    if (g.kind === 'pinch') {
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number } | undefined];
      if (!b) return;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      // zoom toward the spot between the fingers, as the wheel does toward the cursor
      this.bench.zoomAt(g.z0 * (d / g.d0), mx, my);
      this.bench.panBy(mx - g.mx, my - g.my);
      g.mx = mx;
      g.my = my;
      return;
    }
    const pressed = this.pointers.has(e.pointerId);
    const hit = this.bench.pick(e.clientX, e.clientY);
    const wb = this.wb;

    if (!pressed) {
      // hover preview (mouse)
      this.lastHover = hit;
      this.hoverRoll(hit || e.pointerType !== 'mouse' ? null : (this.bench.rackAt(e.clientX, e.clientY) as ToolKey | null));
      const held = TOOLS[this.tool].held;
      if (this.bench.noteAt(e.clientX, e.clientY)) {
        // the glove reaches for the tag
        this.bench.canvas.style.cursor = 'pointer';
        this.bench.aimTool(this.bench.pickPlane(e.clientX, e.clientY), false);
        this.bench.showCursor(null);
      } else if (held && hit) {
        this.bench.aimTool(hit.world, false);
        const r = this.tool === 'pen' ? this.brush.pen : this.tool === 'tint' ? this.brush.tint : this.tool === 'bulb' ? 55 : this.tool === 'brush' ? 40 : 0;
        this.bench.showCursor(hit.world, r, this.tool === 'pen' && (this.pickingSource || !wb.source) ? '#e2533f' : '#ffffff');
        if (this.tool === 'pen' && wb.source && !this.pickingSource) this.bench.showSource(this.sourceWorld(hit.local, hit.frag));
      } else {
        this.bench.aimTool(null, false);
        this.bench.showCursor(null);
      }
      return;
    }

    if (g.kind === 'pending') {
      if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 8) return;
      // the finger is drawing, not pinching
      if (this.tool === 'pen') {
        if (!hit) return;
        g.hit = hit;
        if (!wb.damageUnder(hit.local, this.penReach())) {
          // still travelling: a finger's tremor does not count as moving
          if (Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 4) {
            g.sx = e.clientX;
            g.sy = e.clientY;
            this.seek(e, hit);
          } else this.touchLens(e, hit, this.brush.pen, 'rgba(255,255,255,0.45)');
          return;
        }
        this.beginStroke(e, hit);
      } else this.beginStroke(e, g.hit);
      g = this.gesture;
    }
    switch (g.kind) {
      case 'tilt': {
        const dx = e.clientX - g.x0;
        const dy = e.clientY - g.y0;
        this.bench.setTilt(g.tx + dy * 0.18, g.ty + dx * 0.22);
        if (this.tool === 'hand') {
          if (hit) this.bench.aimTool(hit.world, true);
        }
        break;
      }
      case 'loupe':
        this.showLens(e.clientX, e.clientY, hit);
        break;
      case 'dragB': {
        const plane = this.bench.pickPlane(e.clientX, e.clientY);
        if (!plane) break;
        g.moved = Math.max(g.moved, Math.hypot(e.clientX - g.x0, e.clientY - g.y0));
        if (g.moved < 4) break;
        if (g.rotate && wb.pin) {
          const a0 = Math.atan2(g.last[1] - wb.pin[1], g.last[0] - wb.pin[0]);
          const a1 = Math.atan2(plane[1] - wb.pin[1], plane[0] - wb.pin[0]);
          let d = a1 - a0;
          if (d > Math.PI) d -= Math.PI * 2;
          if (d < -Math.PI) d += Math.PI * 2;
          // swinging near the pin is twitchy: damp by distance
          const dist = Math.hypot(plane[0] - wb.pin[0], plane[1] - wb.pin[1]);
          if (dist > 18) wb.rotateB(d, wb.pin);
        } else wb.moveB(plane[0] - g.last[0], plane[1] - g.last[1]);
        g.last = plane;
        this.bench.aimTool(plane, true);
        break;
      }
      case 'source': {
        if (!hit) break;
        g.hit = hit;
        this.bench.aimTool(hit.world, true);
        this.bench.showCursor(hit.world, this.brush.pen, '#e2533f');
        this.touchLens(e, hit, this.brush.pen, '#e2533f');
        break;
      }
      case 'puff': {
        if (hit) {
          this.bench.aimTool(hit.world, true);
          this.bench.showCursor(hit.world, 55);
          this.touchLens(e, hit, 55);
          if (performance.now() - g.last > 240) {
            g.last = performance.now();
            this.doPuff(hit);
          }
        }
        break;
      }
      case 'sweep': {
        if (!hit) break;
        const dir: Vec2 = [hit.world[0] - g.last[0], hit.world[1] - g.last[1]];
        const scuffs = wb.scuffs;
        const swept = wb.sweep(hit.world, hit.local, 40, dir);
        if (swept.length) this.bench.puffFx(hit.world, swept);
        if (wb.scuffs > scuffs && performance.now() - this.lastScuffPop > 500) {
          this.lastScuffPop = performance.now();
          this.pop(hit.world, 'scratch!', 'bad');
        }
        if (swept.length && wb.aliveDust() === 0) this.cheer('dust', 'Dust gone');
        if (Math.hypot(dir[0], dir[1]) > 3) sound.play('sweep');
        g.last = hit.world;
        this.bench.aimTool(hit.world, true);
        this.bench.showCursor(hit.world, 40);
        this.touchLens(e, hit, 40);
        break;
      }
      case 'paint': {
        if (!hit) break;
        // pieces that are seated share one coordinate space; an open tear does not
        if (hit.frag !== g.frag && !this.wb.isJoined()) break;
        g.frag = hit.frag;
        const r = this.tool === 'pen' ? this.brush.pen : this.brush.tint;
        const [x0, y0] = g.last;
        const [x1, y1] = hit.local;
        const dist = Math.hypot(x1 - x0, y1 - y0);
        const steps = Math.max(1, Math.ceil(dist / Math.max(1.5, r * 0.35)));
        for (let i = 1; i <= steps; i++) {
          const p: Vec2 = [x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps];
          if (this.tool === 'pen') wb.healDab(p, r);
          else wb.tintDab(p, r, this.tintRegion, this.tintErase);
        }
        g.last = hit.local;
        if (dist > 1) sound.play(this.tool === 'pen' ? 'pen' : 'tint');
        this.bench.aimTool(hit.world, true);
        this.bench.showCursor(hit.world, r, this.tool === 'pen' ? '#ffffff' : '#e8a35a');
        if (this.tool === 'pen') {
          this.bench.showSource(this.sourceWorld(hit.local, hit.frag));
        }
        this.touchLens(e, hit, r, this.tool === 'pen' ? '#ffffff' : '#e8a35a');
        if (performance.now() - this.meterAt > 180) this.strokeMeter();
        break;
      }
    }
  }

  /** Progress bar for the pen and the tint brush; returns how far along the job is. */
  private strokeMeter() {
    this.meterAt = performance.now();
    const pen = this.tool === 'pen';
    const done = pen ? 1 - this.wb.healLeft() : this.wb.tintCoverage(this.tintRegion);
    const fill = document.querySelector<HTMLElement>(`${pen ? '#heal-meter' : '#tint-meter'} .meter-fill`);
    if (fill) fill.style.width = `${done * 100}%`;
    return done;
  }

  private onUp(e: PointerEvent, cancelled = false) {
    if (!this.bench) return;
    window.clearTimeout(this.dwell);
    this.pointers.delete(e.pointerId);
    let g = this.gesture;
    if (g.kind === 'pinch') {
      if (this.pointers.size < 2) this.gesture = { kind: 'none' };
      return;
    }
    if (g.kind === 'pending') {
      // a tap: one puff or one dab where the finger was; the pen dabs only on damage
      if (!cancelled && (this.tool !== 'pen' || this.wb.damageUnder(g.hit.local, this.penReach()))) this.beginStroke(e, g.hit);
      g = this.gesture;
    }
    const wb = this.wb;
    switch (g.kind) {
      case 'tilt': {
        // let go and the print settles flat again
        this.bench.setTilt(0, 0);
        break;
      }
      case 'loupe':
        this.ui.lens.hidden = true;
        break;
      case 'dragB': {
        this.bench.setLift(1, 0);
        if (cancelled) break;
        if (g.moved < 6) this.togglePin(e, g.hit);
        else {
          sound.play('seat');
          this.trySettle();
        }
        this.renderPanel();
        break;
      }
      case 'tapB':
        if (!cancelled && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) < 6) this.togglePin(e, g.hit);
        this.renderPanel();
        break;
      case 'source':
        if (cancelled) break;
        wb.setSource(g.hit.local);
        this.sourceFrag = g.hit.frag;
        this.pickingSource = false;
        sound.play('pin');
        this.bench.showSource(this.sourceWorld());
        this.renderPanel();
        break;
      case 'paint':
        if (this.tool === 'pen') {
          wb.endHeal();
          this.sourceFrag = g.frag;
          this.bench.showSource(this.sourceWorld());
          if (this.strokeMeter() > 0.94) this.cheer('heal', 'Good as new!');
        } else if (this.tool === 'tint') {
          if (this.strokeMeter() > 0.9) this.cheer(`tint${this.tintRegion}`, 'Nicely filled!');
        }
        break;
    }
    this.gesture = { kind: 'none' };
    if (this.lensRing) this.ui.lens.hidden = true;
    if (e.pointerType !== 'mouse') {
      this.bench.aimTool(null, false);
      this.bench.showCursor(null);
    } else if (this.lastHover) this.bench.aimTool(this.lastHover.world, false);
    this.updateProof();
  }

  private cancelGesture() {
    window.clearTimeout(this.dwell);
    const g = this.gesture;
    if (g.kind === 'dragB') this.bench?.setLift(1, 0);
    if (g.kind === 'paint' && this.tool === 'pen') this.wb.endHeal();
    if (g.kind === 'loupe' || this.lensRing) this.ui.lens.hidden = true;
    this.gesture = { kind: 'none' };
  }

  private togglePin(e: PointerEvent, hit: Hit | null) {
    const wb = this.wb;
    if (!this.bench) return;
    if (wb.pin) {
      const s = this.bench.project(wb.pin);
      const r = this.bench.canvas.getBoundingClientRect();
      if (Math.hypot(e.clientX - r.left - s.x, e.clientY - r.top - s.y) < 26) {
        wb.pin = null;
        wb.emit({ type: 'pose' });
        sound.play('tap');
        return;
      }
    }
    if (hit?.frag === 1) {
      wb.pin = hit.world;
      wb.emit({ type: 'pose' });
      sound.play('pin');
    }
  }

  private nudgeRotate(deg: number) {
    const wb = this.wb;
    if (!wb.pose) return;
    const about: Vec2 = wb.pin ?? applyPose(wb.pose, wb.w * 0.75, wb.h * 0.5);
    wb.rotateB((deg * Math.PI) / 180, about);
    sound.play('tick');
    this.trySettle();
    this.updateProof();
  }

  /** Magnetic settle: only once both landmarks are within tolerance. */
  private trySettle() {
    const wb = this.wb;
    if (!wb.pose || !wb.isJoined()) return;
    if (Math.abs(wb.pose.a) < 1e-4 && Math.abs(wb.pose.tx) < 0.05 && Math.abs(wb.pose.ty) < 0.05) return;
    cancelAnimationFrame(this.settleAnim);
    const from = { ...wb.pose };
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 220);
      const e = 1 - Math.pow(1 - k, 3);
      wb.pose = { a: from.a * (1 - e), tx: from.tx * (1 - e), ty: from.ty * (1 - e) };
      wb.emit({ type: 'pose' });
      if (k < 1) this.settleAnim = requestAnimationFrame(step);
      else {
        sound.play('seat');
        wb.pin = null;
        wb.emit({ type: 'pose' });
        if (this.tool === 'tweezers') this.renderPanel();
        this.bench?.bumpPrint();
        this.cheer('tear', 'Snap!');
        this.flash('Seated. Both features continue across the seam.', 'good');
      }
    };
    this.settleAnim = requestAnimationFrame(step);
  }

  private doPuff(hit: Hit) {
    if (!this.bench) return;
    const lifted = this.wb.puff(hit.world, 55);
    this.bench.puffFx(hit.world, lifted);
    this.bench.aimTool(hit.world, true);
    sound.play('puff');
    const now = performance.now();
    if (lifted.length) {
      this.combo = now - this.comboAt < 1800 ? this.combo + 1 : 1;
      this.comboAt = now;
      sound.chime(this.combo - 1);
      this.pop(hit.world, this.combo > 1 ? `+${lifted.length}  x${this.combo}` : `+${lifted.length}`, this.combo > 2 ? 'gold' : '');
      if (this.wb.aliveDust() === 0) this.cheer('dust', 'Spotless!');
    } else this.combo = 0;
    if (!lifted.length) {
      const [x, y] = hit.local;
      const m = this.wb.prep.healMask;
      let near = false;
      for (let dy = -14; dy <= 14 && !near; dy += 2)
        for (let dx = -14; dx <= 14 && !near; dx += 2) {
          const px = Math.round(x + dx);
          const py = Math.round(y + dy);
          if (px >= 0 && py >= 0 && px < this.wb.w && py < this.wb.h && m[py * this.wb.w + px]) near = true;
        }
      if (near) this.flash('That mark didn’t budge: it’s in the emulsion, not on it. The retouch pen can fix it.');
    }
    this.queuePanelRefresh();
    this.updateProof();
  }

  /** Where the retouch source sits on the bench: beside the pen once a stroke has set the distance. */
  private sourceWorld(local: Vec2 | null = null, frag: 0 | 1 = this.sourceFrag): Vec2 | null {
    const wb = this.wb;
    const pt = local ? wb.sourceFor(local) : wb.source;
    if (!pt) return null;
    const f = local ? frag : this.sourceFrag;
    return f === 1 && wb.pose ? applyPose(wb.pose, pt[0], pt[1]) : pt;
  }

  /* ================================================================ loupe lens */

  private lensAt: { x: number; y: number; hit: Hit | null } | null = null;

  /** Set while the lens is the working bubble of a touch tool: the tool's reach in print pixels, and its colour. */
  private lensRing: { r: number; color: string } | null = null;

  private showLens(x: number, y: number, hit: Hit | null, ring: { r: number; color: string } | null = null) {
    this.lensAt = { x, y, hit };
    this.lensRing = ring;
    this.ui.lens.hidden = !hit;
    this.positionLens();
  }

  /**
   * A finger covers the spot a tool is working on, so on a touch screen the lens opens beside the
   * finger and shows what is under it, with the tool's reach drawn as a ring.
   */
  private touchLens(e: PointerEvent, hit: Hit | null, r: number, color = '#ffffff') {
    if (e.pointerType !== 'touch') return;
    this.showLens(e.clientX, e.clientY, hit, { r, color });
  }

  private positionLens() {
    const l = this.lensAt;
    if (!l || this.ui.lens.hidden || !l.hit || !this.bench) return;
    const size = 168;
    const r = this.root.getBoundingClientRect();
    const ring = this.lensRing;
    let left = l.x - r.left - size / 2;
    let top = l.y - r.top - size - 28;
    if (ring) {
      // the working bubble stays on screen: above the finger, or beside it near the top edge
      if (top < 4) {
        top = Math.max(4, l.y - r.top - size / 2);
        left = l.x - r.left > r.width / 2 ? l.x - r.left - size - 44 : l.x - r.left + 44;
      }
      left = Math.max(4, Math.min(r.width - size - 4, left));
    }
    this.ui.lens.style.transform = `translate(${left}px, ${top}px)`;
    const c = this.ui.lensCanvas;
    const x = c.getContext('2d')!;
    // the loupe magnifies hard; the working bubble shows the tool's whole reach and some room round it
    const span = ring ? Math.max(120, ring.r * 2.8) : 64;
    const [lx, ly] = l.hit.local;
    x.imageSmoothingEnabled = !!ring;
    x.clearRect(0, 0, c.width, c.height);
    x.drawImage(this.bench.paper, lx + this.bench.m - span / 2, ly + this.bench.m - span / 2, span, span, 0, 0, c.width, c.height);
    // loose dust is not in the texture; draw it so the lens tells the truth
    x.fillStyle = 'rgba(236,231,219,0.95)';
    for (const s of this.wb.dust) {
      if (!s.alive || s.frag !== l.hit.frag) continue;
      const dx = ((s.x - lx) / span + 0.5) * c.width;
      const dy = ((s.y - ly) / span + 0.5) * c.height;
      if (dx < -20 || dy < -20 || dx > c.width + 20 || dy > c.height + 20) continue;
      x.fillStyle = 'rgba(0,0,0,0.35)';
      x.beginPath();
      x.arc(dx + 3, dy + 3, (s.size / span) * c.width * 0.5, 0, Math.PI * 2);
      x.fill();
      x.fillStyle = 'rgba(236,231,219,0.95)';
      x.beginPath();
      x.arc(dx, dy, (s.size / span) * c.width * 0.5, 0, Math.PI * 2);
      x.fill();
    }
    if (ring) {
      const cx = c.width / 2;
      const cy = c.height / 2;
      const rr = (ring.r / span) * c.width;
      const strokes: [number, string][] = [[4, 'rgba(0,0,0,0.55)'], [2, ring.color]];
      for (const [w, style] of strokes) {
        x.lineWidth = w;
        x.strokeStyle = style;
        x.beginPath();
        x.arc(cx, cy, rr, 0, Math.PI * 2);
        x.stroke();
      }
    }
  }

  /* ================================================================ flip / keys */

  /** Pick a tool up off the roll; picking up the one in hand puts it back. */
  private takeTool(k: ToolKey, keep = false) {
    const step = TOOLS[k].step;
    if (step && this.results.has(step)) {
      sound.play('tick');
      this.flash('That step is already submitted.');
      return;
    }
    // the signed work order is binding: one step at a time, in its order
    const next = this.nextStep();
    if (step && next && step !== next.kind && this.mode !== 'lab') {
      sound.play('tick');
      this.flash(`Your work order has “${next.label}” first.`, 'warn');
      return;
    }
    sound.play('pick');
    this.selectTool(k === this.tool && !keep ? 'hand' : k);
  }

  private hoverRoll(k: ToolKey | null) {
    if (!this.bench) return;
    this.bench.hoverRack(k);
    this.bench.canvas.style.cursor = k ? 'pointer' : '';
    const at = k ? this.bench.rackAnchor(k) : null;
    const tip = this.ui.tip;
    if (!k || !at) {
      tip.hidden = true;
      return;
    }
    if (tip.dataset.tool !== k || tip.hidden) {
      tip.dataset.tool = k;
      tip.replaceChildren(h('strong', {}, TOOLS[k].label), k === this.tool && k !== 'hand' ? 'In hand. Click to put it down.' : TOOLS[k].tip);
      tip.hidden = false;
    }
    tip.dataset.side = at.side;
    const half = tip.offsetWidth / 2;
    const W = this.root.clientWidth;
    // keep the card on screen
    const x = at.side === 'top' ? Math.min(W - half - 6, Math.max(half + 6, at.x)) : at.side === 'left' ? Math.max(tip.offsetWidth + 6, at.x) : Math.min(W - tip.offsetWidth - 6, at.x);
    tip.style.left = `${x}px`;
    tip.style.top = `${at.y}px`;
  }

  /** The note tag lies on the print's top-left corner while the glove is on. */
  private positionNote() {
    this.bench?.setNote(this.tool === 'hand' && !this.finished && !this.ui.overlay.firstChild, !this.noteRead);
  }

  /** Labelled lines typed out one after another. Each line holds its space from the start; a tap finishes them all. */
  private noteRows(rows: [string, string][]) {
    const parts = rows.map(([label, text]) => {
      const done = h('span', {});
      const rest = h('span', { class: 'type-rest' }, text);
      const row = h('div', { class: 'note-row' }, h('span', { class: 'note-k' }, label), h('p', { class: 'note-v' }, done, rest));
      return { row, done, rest, text };
    });
    const el = h('div', { class: 'note-rows', title: 'Tap to finish' }, ...parts.map((p) => p.row));
    let at = 0;
    let i = 0;
    const show = () =>
      parts.forEach((p, n) => {
        const k = n < at ? p.text.length : n === at ? i : 0;
        p.done.textContent = p.text.slice(0, k);
        p.rest.textContent = p.text.slice(k);
        p.row.classList.toggle('on', n <= at);
      });
    const finish = () => {
      at = parts.length;
      show();
    };
    const step = () => {
      const cur = parts[at];
      if (!cur || !el.isConnected) return finish();
      i = Math.min(cur.text.length, i + 2);
      if (i % 6 === 0) sound.play('tick');
      let wait = 22;
      if (i >= cur.text.length) {
        at++;
        i = 0;
        wait = 220;
      }
      show();
      if (at < parts.length) setTimeout(step, wait);
    };
    el.onclick = finish;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) finish();
    else {
      show();
      setTimeout(step, 250);
    }
    return el;
  }

  /** What came in with the print, typed out. */
  private openNote() {
    const ed = this.ed;
    sound.play('paper');
    this.noteRead = true;
    this.bench?.aimTool(null, false);
    const close = () => {
      sound.play('tap');
      this.ui.overlay.replaceChildren();
      this.positionNote();
    };
    const card = h('div', { class: 'note-card' },
      h('div', { class: 'kicker' }, ed.lab ? `Practice sheet ${ed.id}` : `Received ${formatMonthDay(ed.day)} · year unknown`),
      h('h2', {}, 'Note with the print'),
      this.noteRows([['Medium', ed.slip.medium], ['Condition', ed.slip.copy], ['Note', ed.slip.clue]]),
      h('button', { class: 'btn primary', onclick: close }, 'Close'),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim', onclick: (e: Event) => { if (e.target === e.currentTarget) close(); } }, card));
    this.positionNote();
  }

  private onKey(e: KeyboardEvent) {
    if (!this.bench || e.target instanceof HTMLInputElement) return;
    if (this.tourAt >= 0 && this.ui.overlay.querySelector('.tour')) {
      if (e.key === 'Escape') this.tour(-1);
      else if (e.key === 'ArrowRight' || e.key === 'Enter') this.tour(this.tourAt + 1);
      else if (e.key === 'ArrowLeft' && this.tourAt > 0) this.tour(this.tourAt - 1);
      return;
    }
    const wb = this.wb;
    if (this.tool === 'tweezers' && wb.pose) {
      const step = e.shiftKey ? 4 : 1;
      if (e.key === 'ArrowLeft') wb.moveB(-step, 0);
      else if (e.key === 'ArrowRight') wb.moveB(step, 0);
      else if (e.key === 'ArrowUp') wb.moveB(0, -step);
      else if (e.key === 'ArrowDown') wb.moveB(0, step);
      else if (e.key === '[') this.nudgeRotate(-0.2);
      else if (e.key === ']') this.nudgeRotate(0.2);
      else return;
      e.preventDefault();
      this.trySettle();
      this.updateProof();
    }
    if (e.key === 'Escape') {
      this.ui.lens.hidden = true;
      this.cancelGesture();
    }
  }

  /* ================================================================ proofs */

  private proof() {
    if (!this.order.length) {
      sound.play('paper');
      this.openDiagnosis();
      return;
    }
    const kind = TOOLS[this.tool].step;
    if (!kind || this.results.has(kind)) return;
    if (!this.wb.touched.has(kind)) {
      this.flash('Make a change before you submit.');
      return;
    }
    sound.play('stamp');
    this.bench?.bumpPrint();
    const before = kind === 'heal' ? this.wb.snapshot('heal') : null;
    const v = scoreStep(this.wb, kind, before);
    if (kind === 'tone' || kind === 'cast') this.bench?.setTilt(0, 0);
    this.wb.commit(kind);
    this.results.set(kind, v);
    if (kind === 'tone') this.wb.tone = { ...IDENTITY_TONE };
    if (kind === 'cast') this.wb.cast = { ...IDENTITY_CAST };
    this.checkpoint();
    this.renderTray();
    this.showStamp(v);
  }

  /** Saves the daily print at a point worth coming back to: the signed work order, then each submitted step. */
  private checkpoint() {
    if (this.mode !== 'daily' || !this.diagnosis) return;
    void api.saveDraft({
      editionId: this.ed.id,
      order: this.order.map((s) => s.kind),
      diagnosis: this.diagnosis,
      blind: this.blind,
      results: [...this.results].map(([kind, v]) => ({ ...v, kind })),
      ops: this.wb.ops(),
    });
  }

  /**
   * Picks a half-finished daily print up where it was left: replays the bench, then opens the next step.
   * Anything that does not fit this print is ignored and the print starts fresh.
   */
  private resume(d: Draft): boolean {
    const specs = d.order.map((k) => this.ed.steps.find((s) => s.kind === k));
    const order = specs.filter((s) => s !== undefined);
    if (d.editionId !== this.ed.id || order.length !== this.ed.steps.length || new Set(d.order).size !== order.length) return false;
    try {
      this.wb.replay(d.ops);
    } catch {
      return false;
    }
    this.order = order;
    this.diagnosis = d.diagnosis;
    this.blind = d.blind;
    this.root.classList.toggle('blind', this.blind);
    for (const v of d.results) if (order.some((s) => s.kind === v.kind)) this.results.set(v.kind, v);
    this.noteRead = true;
    this.renderTray();
    if (this.nextStep()) {
      this.selectTool(this.defaultTool());
      this.flash('Picked up where you left off.', 'good');
    } else this.askYear();
    return true;
  }

  private showStamp(v: Verdict) {
    const spec = this.order.find((s) => s.kind === v.kind)!;
    const remaining = this.order.filter((s) => !this.results.has(s.kind)).length;
    for (let i = 0; i < v.stars; i++) setTimeout(() => sound.play('star'), 330 + i * 250);
    setTimeout(() => sound.play(v.stars >= 3 ? 'good' : v.stars >= 2 ? 'meh' : 'bad'), 380 + v.stars * 250);
    if (v.stars >= 3) this.bench?.sparkle([this.wb.w / 2, this.wb.h / 2], 26, 1.3);
    const card = h('div', { class: 'stamp-card' },
      h('div', { class: `stamp s${v.stars}` }, STAMP_TITLE[v.stars]),
      h('div', { class: 'stamp-step' }, spec.label),
      starRow(v.stars, 3, 'stars big'),
      h('p', {}, v.note),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          sound.play('tap');
          this.ui.overlay.replaceChildren();
          if (remaining > 0) {
            this.selectTool(this.defaultTool());
            // keyboard players land on the next step's first control
            this.ui.panel.querySelector<HTMLElement>('button, [tabindex]')?.focus();
          } else if (this.mode === 'lab') void this.finish(null);
          else this.askYear();
        },
      }, remaining === 0 && this.mode === 'lab' ? 'Finish' : 'Next'),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
    (card.querySelector('button') as HTMLButtonElement).focus();
  }

  /* ================================================================ work order and dating */

  /** The blank work order: the player ticks the faults they found, in the order they mean to treat them. */
  private openDiagnosis() {
    if (this.order.length) return;
    const rows = h('div', { class: 'wo-rows' });
    const sign = h('button', { class: 'btn primary', onclick: () => this.signOrder() }, 'Confirm');
    const paint = () => {
      rows.replaceChildren(
        ...FAULTS.map((f) => {
          const at = this.draft.indexOf(f.kind);
          return h(
            'button',
            {
              class: `wo-row ${at >= 0 ? 'on' : ''}`,
              'aria-pressed': String(at >= 0),
              onclick: () => {
                sound.play(at >= 0 ? 'tick' : 'tap');
                if (at >= 0) this.draft.splice(at, 1);
                else this.draft.push(f.kind);
                paint();
                // the rows are rebuilt: hand the focus back to the one just ticked
                rows.querySelectorAll('button')[FAULTS.indexOf(f)]?.focus();
              },
            },
            h('span', { class: 'wo-num' }, at >= 0 ? String(at + 1) : ''),
            h('span', { class: 'wo-text' }, h('strong', {}, f.name), h('span', {}, f.tell)),
          );
        }),
      );
      sign.disabled = this.draft.length === 0;
    };
    paint();
    const blind = h('button', {
      class: `wo-blind ${this.blind ? 'on' : ''}`,
      'aria-pressed': String(this.blind),
      onclick: () => {
        this.blind = !this.blind;
        sound.play(this.blind ? 'tap' : 'tick');
        blind.classList.toggle('on', this.blind);
        blind.setAttribute('aria-pressed', String(this.blind));
      },
    }, h('span', { class: 'wo-num' }), h('span', { class: 'wo-text' }, h('strong', {}, 'Work blind'), h('span', {}, 'No gauges on the bench: trust your eye, earn a stamp.')));
    const card = h('div', { class: 'wo-card', role: 'dialog', 'aria-label': 'Write the work order' },
      h('div', { class: 'kicker' }, 'Work order'),
      h('h2', {}, 'What is wrong with it?'),
      h('p', { class: 'wo-lead' }, 'List the faults you found on the print. Tick them in the order you will treat them: that order is binding. A missed fault or a false one costs a star.'),
      rows,
      blind,
      h('div', { class: 'wo-actions' },
        h('button', { class: 'btn ghost', onclick: () => (sound.play('tap'), this.ui.overlay.replaceChildren()) }, 'Back'),
        sign,
      ),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
    rows.querySelector('button')?.focus();
  }

  /** Checks the draft against the print. Faults the player missed are added at the end; false ones are struck out. */
  private signOrder() {
    const real = this.ed.steps;
    const picked = this.draft.flatMap((k) => real.filter((s) => s.kind === k));
    const missed = real.filter((s) => !this.draft.includes(s.kind));
    const wrong = FAULTS.filter((f) => this.draft.includes(f.kind) && !real.some((s) => s.kind === f.kind));
    const stars = Math.max(0, 3 - missed.length - wrong.length);
    const name = (k: StepKind) => FAULTS.find((f) => f.kind === k)!.name.toLowerCase();
    const note =
      stars === 3
        ? 'Every fault found, and nothing listed that was not there.'
        : [
            missed.length ? `Missed: ${missed.map((s) => name(s.kind)).join(', ')}.` : '',
            wrong.length ? `Not on this print: ${wrong.map((f) => f.name.toLowerCase()).join(', ')}.` : '',
          ].filter(Boolean).join(' ');
    this.diagnosis = { kind: 'diagnose', stars, note };
    this.order = [...picked, ...missed];
    this.checkpoint();
    this.root.classList.toggle('blind', this.blind);
    sound.play('stamp');
    for (let i = 0; i < stars; i++) setTimeout(() => sound.play('star'), 330 + i * 250);
    const card = h('div', { class: 'stamp-card' },
      h('div', { class: `stamp s${stars}` }, stars === 3 ? 'Sharp eye' : stars === 2 ? 'Close' : stars === 1 ? 'Look closer' : 'Misread'),
      h('div', { class: 'stamp-step' }, 'Work order checked'),
      starRow(stars, 3, 'stars big'),
      h('ol', { class: 'wo-check' },
        ...this.order.map((s) => h('li', { class: missed.includes(s) ? 'missed' : '' }, s.label, missed.includes(s) ? h('em', {}, 'you missed this') : null)),
        ...wrong.map((f) => h('li', { class: 'wrong' }, h('s', {}, f.name), h('em', {}, 'not on this print'))),
      ),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          sound.play('tap');
          this.ui.overlay.replaceChildren();
          this.renderTray();
          this.selectTool(this.defaultTool());
        },
      }, 'Start'),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
    card.querySelector('button')?.focus();
  }

  /** The last question before filing: which year is this print from? */
  private askYear() {
    let year = Math.round((YEAR_MIN + YEAR_MAX) / 20) * 10;
    const big = h('div', { class: 'yr-num' }, '????');
    const file = h('button', { class: 'btn primary', disabled: true, onclick: () => (sound.play('stamp'), this.ui.overlay.replaceChildren(), void this.finish(year)) }, 'Submit');
    const range = h('input', { type: 'range', min: String(YEAR_MIN), max: String(YEAR_MAX), value: String(year), 'aria-label': 'Year' });
    const set = (y: number) => {
      year = Math.max(YEAR_MIN, Math.min(YEAR_MAX, y));
      range.value = String(year);
      big.textContent = String(year);
      file.disabled = false;
    };
    range.addEventListener('input', () => (sound.play('tick'), set(Number(range.value))));
    const nudge = (d: number, label: string) => h('button', { class: 'btn ghost yr-nudge', 'aria-label': `${d > 0 ? 'Later' : 'Earlier'} by ${Math.abs(d)}`, onclick: () => (sound.play('tick'), set(year + d)) }, label);
    const card = h('div', { class: 'intro-card yr-card', role: 'dialog', 'aria-label': 'Date the print' },
      h('div', { class: 'kicker' }, `Received ${formatMonthDay(this.ed.day)}, year unknown`),
      h('h2', {}, 'Which year was it taken?'),
      h('p', {}, 'You have had it under the loupe. Within a year is three stars, within five is two, within fifteen is one.'),
      h('div', { class: 'yr-row' }, nudge(-10, '−10'), nudge(-1, '−1'), big, nudge(1, '+1'), nudge(10, '+10')),
      range,
      h('div', { class: 'yr-ends' }, h('span', {}, String(YEAR_MIN)), h('span', {}, String(YEAR_MAX))),
      file,
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
  }

  private async finish(guessYear: number | null) {
    if (this.finished) return;
    this.finished = true;
    const wb = this.wb;
    const changes: string[] = [];
    const treated: StepResult[] = this.order.map((s) => {
      const v = this.results.get(s.kind)!;
      let re: Verdict | null = null;
      if (s.kind === 'heal') re = scoreHeal(wb, wb.snapshot('heal'));
      if (s.kind === 'colorize') re = scoreColorize(wb, wb.work);
      // tone and colour are read again off the finished print, so the grade follows the picture
      if (s.kind === 'tone') re = scoreTone(wb);
      if (s.kind === 'cast') re = scoreCast(wb);
      if (re && re.stars < v.stars) {
        changes.push(`${s.label}: ${re.note} (−${v.stars - re.stars}★ after later steps)`);
        return { kind: s.kind, stars: re.stars, note: re.note };
      }
      return { kind: s.kind, stars: v.stars, note: v.note };
    });
    const steps = [...(this.diagnosis ? [this.diagnosis] : []), ...treated];
    // The year is not in the browser. The guess goes to the server, which grades it and releases the print's record.
    const filed = (): PlayResult => ({ editionId: this.ed.id, grade: gradeOf(steps), steps, finishedAt: Date.now(), ...(guessYear !== null ? { guessYear } : {}), ...(this.blind ? { blind: true } : {}) });
    const images = this.comparisonImages(true);
    let result = filed();
    let streak = null;
    let stats = null;
    if (this.mode === 'daily') {
      const r = await api.submit(result, this.init.playDay);
      result = r.result;
      streak = r.streak;
      stats = r.stats;
      this.init.result = r.result;
      this.init.record = r.record;
      if (r.record) this.ed.record = r.record;
      if (images.yours) keptPrint.save(this.ed.id, images.yours);
    } else {
      if (this.mode === 'practice') {
        const r = await api.reveal(this.ed.id, guessYear);
        if (r) {
          this.ed.record = r.record;
          this.init.known[this.ed.id] = { year: r.record.year, title: r.record.title };
          if (r.date) steps.push(r.date);
        }
        result = filed();
      }
      practice.record(this.ed.id, result.grade);
    }
    const grade = result.grade;
    const record = this.ed.record;
    this.ui.title.textContent = record?.title ?? this.ed.title ?? UNIDENTIFIED;
    if (record && this.ed.day) this.ui.date.textContent = formatFullDate(this.ed.day, record.year);
    sound.play(grade >= 2.75 ? 'fanfare' : grade >= 1.5 ? 'good' : 'meh');
    this.showResult(result, images, changes, streak, stats, false);
  }

  private comparisonImages(withYours: boolean) {
    const wb = this.wb;
    const max = 900;
    return {
      yours: withYours ? wb.renderFlat(wb.work, wb.pose, max) : null,
      before: wb.renderFlat(wb.prep.damaged, wb.startPose, max),
      archive: wb.renderFlat(wb.prep.truth, null, max),
    };
  }

  private showResult(
    result: PlayResult,
    images: { before: HTMLCanvasElement; archive: HTMLCanvasElement; yours: HTMLCanvasElement | null },
    changes: string[],
    streak: InitResponse['streak'] | null,
    stats: InitResponse['stats'] | null,
    previously: boolean,
  ) {
    const el = renderResult({
      ed: this.ed,
      result,
      mode: this.mode,
      streak,
      stats,
      images,
      changes,
      previously,
      onPractice: () => void this.start(this.ed, this.mode === 'lab' ? 'lab' : 'practice').then(() => this.showAccession()),
      onArchive: () => this.openArchive(),
    });
    this.resultSheet = h('div', { class: 'sheet' }, el);
    this.ui.overlay.replaceChildren(this.resultSheet);
  }

  private async showPreviousResult(result: PlayResult) {
    this.finished = true;
    const images = this.comparisonImages(false);
    // the print they filed earlier, if it was made on this device
    const yours = await keptPrint.load(this.ed.id, images.archive);
    this.showResult(result, { ...images, yours }, [], this.init.streak, this.init.stats, true);
  }

  /* ================================================================ overlays */

  /** Floating word over a spot on the print. */
  private pop(world: Vec2, text: string, tone = '') {
    if (!this.bench) return;
    const p = this.bench.project(world);
    const r = this.bench.canvas.getBoundingClientRect();
    const el = h('div', { class: `pop ${tone}`, style: `left:${p.x + r.left}px;top:${p.y + r.top}px` }, text);
    $('#app').append(el);
    setTimeout(() => el.remove(), 950);
  }

  /** One-off celebration when a job is visibly finished (before the proof grades it). */
  private cheer(key: string, text: string) {
    // working blind: nothing on the bench says a step is finished
    if (this.blind && key !== 'tear') return;
    if (this.cheered.has(key) || !this.bench) return;
    this.cheered.add(key);
    const centre: Vec2 = [this.wb.w / 2, this.wb.h / 2];
    this.bench.sparkle(centre, 22, 1.2);
    this.pop(centre, text, 'gold big');
    sound.play('sparkle');
  }

  private flash(text: string, tone: 'info' | 'warn' | 'good' = 'info') {
    const el = h('div', { class: `flash ${tone}`, role: 'status' }, text);
    $('#flashes').append(el);
    setTimeout(() => el.classList.add('out'), 3400);
    setTimeout(() => el.remove(), 3900);
  }

  private showAccession() {
    const el = h('div', { class: 'accession', role: 'status' },
      h('span', { class: 'acc-date' }, this.mode === 'lab' ? 'Tool lab' : `Received ${formatMonthDay(this.ed.day)} · year unknown`),
      h('strong', {}, this.mode === 'lab' ? (this.ed.title ?? '') : this.ed.invitation),
    );
    $('#flashes').append(el);
    setTimeout(() => el.classList.add('out'), 3600);
    setTimeout(() => el.remove(), 4200);
  }

  private showIntro(fromHelp: boolean) {
    const card = h('div', { class: 'intro-card' },
      h('div', { class: 'kicker' }, fromHelp ? 'How the bench works' : this.mode === 'lab' ? 'Tool lab' : `Received ${formatMonthDay(this.ed.day)} · year unknown`),
      h('h2', {}, fromHelp ? 'Restore the day’s print' : this.mode === 'lab' ? (this.ed.title ?? '') : this.ed.invitation),
      h('ol', { class: 'intro-steps' },
        h('li', {}, h('strong', {}, 'Examine. '), 'Nobody knows what this print is or what is wrong with it. Tilt it, magnify it, read its note.'),
        h('li', {}, h('strong', {}, 'Write the work order. '), 'List the faults you found, in the order you will treat them. A careless order can undo good work.'),
        h('li', {}, h('strong', {}, 'Treat and submit. '), 'Each fault has its own tool. Each step you submit is graded out of three stars and is final.'),
        h('li', {}, h('strong', {}, 'Date it. '), 'Say which year it is from, then file it to reveal its story.'),
      ),
      h('p', { class: 'muted' }, 'Pinch or scroll to zoom. Damage on the working copy is simulated: the original is safe.'),
      h('button', { class: 'link', onclick: () => openExternal(REPORT_URL) }, 'Report a problem'),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          sound.unlock();
          sound.play('paper');
          practice.markIntro();
          this.tour(0);
        },
      }, 'Tour'),
      h('button', {
        class: 'btn ghost',
        onclick: () => {
          sound.unlock();
          sound.play('paper');
          practice.markIntro();
          this.ui.overlay.replaceChildren();
        },
      }, fromHelp ? 'Close' : 'Skip'),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
  }

  /* ================================================================ walkthrough */

  /** Coach marks: one part of the bench is lit at a time, the rest is dimmed. */
  private tour(i: number) {
    const rect = (r: { x: number; y: number; w: number; h: number } | undefined) => (r ? new DOMRect(r.x, r.y, r.w, r.h) : null);
    const stops: { at: string | DOMRect | null; title: string; text: string }[] = [
      {
        at: rect(this.bench?.frame()),
        title: 'The print',
        text: 'Today’s damaged photograph. With the glove on, drag to tilt it under the light. Scroll or pinch to zoom.',
      },
      {
        at: rect(this.bench?.rackRect()),
        title: 'Tools',
        text: 'Your tools lie on the roll. Tap one to pick it up, tap it again to put it down. The glove and the loupe only look. The treatment tools are laid out once you sign the work order.',
      },
      { at: '#hint', title: 'In hand', text: 'What the tool you are holding does, and what to look for.' },
      { at: '#btn-list', title: 'Work order', text: 'It starts blank. You list the faults you find, in the order you will treat them, and that order is binding.' },
      { at: '.panel-wrap', title: 'Tool controls', text: 'Settings and progress for the tool in your hand.' },
      { at: '#proof', title: 'Start, then Submit', text: 'First this opens the work order for you to write. After that it submits the step you are on: each one is graded out of three stars and is final.' },
      { at: rect(this.bench?.noteRect()), title: 'Note', text: 'What came in with the print. It shows while the glove is on. Read it before you write the work order.' },
      { at: '.top-actions', title: 'Help, sound, archive', text: 'Replay this tour, switch the music and sounds, or open past prints and the Tool lab.' },
    ];
    const rects = stops.flatMap((s) => {
      const r = typeof s.at === 'string' ? document.querySelector(s.at)?.getBoundingClientRect() : s.at;
      return r && r.width > 4 && r.height > 4 ? [{ ...s, r }] : [];
    });
    this.tourAt = i;
    const stop = rects[i];
    if (!stop) {
      this.tourAt = -1;
      this.ui.overlay.replaceChildren();
      return;
    }
    const W = this.root.clientWidth;
    const H = this.root.clientHeight;
    const pad = 7;
    const x0 = Math.max(4, stop.r.left - pad);
    const y0 = Math.max(4, stop.r.top - pad);
    const x1 = Math.min(W - 4, stop.r.right + pad);
    const y1 = Math.min(H - 4, stop.r.bottom + pad);
    const hole = h('div', { class: 'tour-hole', style: `left:${x0}px;top:${y0}px;width:${x1 - x0}px;height:${y1 - y0}px` });
    const last = i === rects.length - 1;
    const go = (to: number) => {
      sound.play('tap');
      this.tour(to);
    };
    const card = h('div', { class: 'tour-card', role: 'dialog', 'aria-label': stop.title },
      h('div', { class: 'tour-count' }, `${i + 1} of ${rects.length}`),
      h('h3', {}, stop.title),
      h('p', {}, stop.text),
      h('div', { class: 'tour-dots' }, ...rects.map((_, k) => h('span', { class: k === i ? 'on' : '' }))),
      h('div', { class: 'tour-actions' },
        h('button', { class: 'btn ghost', onclick: () => go(-1) }, 'Skip'),
        i > 0 ? h('button', { class: 'btn ghost', onclick: () => go(i - 1) }, 'Back') : null,
        h('button', { class: 'btn primary', onclick: () => go(last ? -1 : i + 1) }, last ? 'Start' : 'Next'),
      ),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'tour' }, hole, card));
    // put the card beside the lit part, wherever there is room
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const gap = 16;
    const clampX = (x: number) => Math.min(W - cw - 10, Math.max(10, x));
    const clampY = (y: number) => Math.min(H - ch - 10, Math.max(10, y));
    const midX = clampX((x0 + x1) / 2 - cw / 2);
    const midY = clampY((y0 + y1) / 2 - ch / 2);
    let pos: [number, number];
    if (y1 + gap + ch <= H - 10) pos = [midX, y1 + gap];
    else if (y0 - gap - ch >= 10) pos = [midX, y0 - gap - ch];
    else if (x0 - gap - cw >= 10) pos = [x0 - gap - cw, midY];
    else if (x1 + gap + cw <= W - 10) pos = [x1 + gap, midY];
    else pos = [clampX((x0 + x1) / 2 - cw / 2), clampY((y0 + y1) / 2 - ch / 2)];
    card.style.left = `${pos[0]}px`;
    card.style.top = `${pos[1]}px`;
  }

  /** The archive is an open filing drawer: scroll the folders, pull one up, take its print to the bench. */
  private openArchive() {
    const best = practice.history();
    const close = () => {
      sound.play('tap');
      this.ui.overlay.replaceChildren();
      // a finished print has nothing left to do on the bench: closing the drawer goes back to its result
      if (this.finished && this.resultSheet) this.ui.overlay.replaceChildren(this.resultSheet);
      else if (this.finished && this.mode === 'daily' && this.init.result) void this.showPreviousResult(this.init.result);
    };
    const folder = (ed: Entry, mode: Mode, i: number) => {
      const today = ed.id === this.init.editionId && mode !== 'lab';
      const score = best[ed.id];
      const note = today
        ? this.init.result ? `Filed · ${gradeLabel(this.init.result.grade)}` : 'Today’s print'
        : score !== undefined ? `best ${score.toFixed(1)}` : 'not yet tried';
      // a print keeps its name and year to itself until the player has filed or practised it
      const known = mode === 'lab' || score !== undefined || (today && !!this.init.result);
      // what the server has released about it: the day's record once filed, or the year and title of a practised print
      const told = today && this.init.record ? this.init.record : this.init.known[ed.id];
      const photo = h('img', { alt: '' }) as HTMLImageElement;
      const el = h('article', { class: `folder t${i % 3} ${today ? 'today' : ''}` },
        h('span', { class: 'folder-tab' }, mode === 'lab' ? `Lab ${i + 1}` : told ? formatFullDate(ed.day, told.year) : formatMonthDay(ed.day)),
        h('div', { class: 'folder-body' },
          h('button', {
            class: 'folder-strip',
            'aria-expanded': 'false',
            onclick: (e: Event) => {
              sound.play('paper');
              const open = !el.classList.contains('open');
              well.querySelectorAll('.folder.open').forEach((f) => f.classList.remove('open'));
              el.classList.toggle('open', open);
              (e.currentTarget as HTMLElement).setAttribute('aria-expanded', String(open));
              if (open) well.scrollTo({ top: Math.max(0, el.offsetTop - 40), behavior: 'smooth' });
              // the photograph is fetched only when its folder is pulled up
              if (open && !photo.src) void loadEdition(ed.id).then((full) => (photo.src = full.image.src));
            },
          },
            h('strong', {}, mode === 'lab' ? ed.title : (told?.title ?? UNIDENTIFIED)),
            score !== undefined ? starRow(score, 3, 'stars small') : null,
            h('span', { class: 'folder-note' }, note),
          ),
          h('div', { class: 'folder-inside' },
            h('div', { class: 'folder-photo' }, photo),
            h('div', { class: 'folder-info' },
              h('span', { class: 'typed' }, mode === 'lab' ? 'Practice sheet' : 'Archival photograph'),
              h('span', {}, known ? ed.steps.map((k) => STEP[k].label).join(' · ') : 'Not yet examined.'),
              h('button', {
                class: 'btn primary',
                onclick: () => {
                  sound.play('paper');
                  this.ui.overlay.replaceChildren();
                  void loadEdition(ed.id)
                    .then((full) => this.start(full, today && !this.init.result ? 'daily' : mode))
                    .then(() => this.showAccession());
                },
              }, today && !this.init.result ? 'Play' : 'Practice'),
            ),
          ),
        ),
      );
      return el;
    };
    // the drawer holds the last two weeks of prints, and any older one the player has practised
    const today = this.init.playDay || utcDay();
    const prints: Entry[] = [];
    for (let i = 0; i < 14; i++) {
      const e = editionForDay(utcDay(new Date(Date.parse(`${today}T00:00:00Z`) - i * 86_400_000)));
      if (!prints.includes(e)) prints.push(e);
    }
    for (const id of Object.keys(best)) {
      const e = findEntry(id);
      if (e && !e.lab && !prints.includes(e)) prints.push(e);
    }
    const well = h('div', { class: 'cab-well' },
      h('div', { class: 'guide' }, h('span', {}, 'Prints')),
      ...prints.map((e, i) => folder(e, 'practice', i)),
      h('div', { class: 'guide' }, h('span', {}, 'Tool lab')),
      ...LAB.map((e, i) => folder(e, 'lab', i)),
    );
    const cabinet = h('section', { class: 'cabinet', role: 'dialog', 'aria-label': 'Archive drawer' },
      h('header', { class: 'cab-head' },
        h('div', { class: 'cab-card' }, h('strong', {}, 'The Dayprint Archive'), h('span', {}, 'Practice copies never change your daily result.')),
        h('button', { class: 'icon-btn', 'aria-label': 'Close the drawer', html: ICONS.close, onclick: close }),
      ),
      well,
      h('div', { class: 'cab-front' }, h('span', {}, `${prints.length + LAB.length} folders`)),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'cab-sheet' }, cabinet));
  }
}

const game = new Game();
// A handle for testing in the local preview. It is not set inside Reddit.
if (!onReddit()) (globalThis as { __dayprint?: Game }).__dayprint = game;
void game.boot().catch((err) => {
  console.error(err);
  const app = document.getElementById('app');
  if (app) app.classList.remove('loading');
  toast('The bench could not be set up. Try opening the post again.');
});

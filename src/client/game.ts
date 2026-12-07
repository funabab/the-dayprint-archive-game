import type { InitResponse } from '../shared/api';
import { EDITIONS, findEdition, formatEventDate, LAB } from '../shared/editions';
import type { Edition, PlayResult, StepKind, StepResult, Vec2 } from '../shared/types';
import { sound } from './audio';
import { loadImage } from './engine/damage';
import { luma } from './engine/raster';
import { gradeLabel, gradeOf, scoreColorize, scoreHeal, scoreStep, type Verdict } from './engine/score';
import { applyPose, IDENTITY_CAST, IDENTITY_TONE, Workbench } from './engine/workbench';
import { loadModels, type ModelName } from './scene/assets';
import { Bench, type HeldTool, type Hit } from './scene/bench';
import { $, h, ICONS, starRow } from './ui/dom';
import { renderResult } from './ui/result';
import { api, practice, toast } from './platform';
import type * as THREE from 'three';

type Mode = 'daily' | 'practice' | 'lab';
type ToolKey = 'hand' | 'loupe' | 'tweezers' | 'bulb' | 'brush' | 'pen' | 'levels' | 'balance' | 'tint';

type ToolInfo = { label: string; step: StepKind | null; model?: ModelName; svg?: string; held: HeldTool; tip: string };

const TOOLS: Record<ToolKey, ToolInfo> = {
  hand: { label: 'Inspect', step: null, svg: ICONS.hand, held: null, tip: 'Drag to tilt the print under the lamp. Flip it to read the slip.' },
  loupe: { label: 'Loupe', step: null, model: 'loupe', held: 'loupe', tip: 'Drag over the print to magnify it.' },
  tweezers: { label: 'Tweezers', step: 'tear', model: 'tweezers', held: 'tweezers', tip: 'Drag the loose piece. Tap a feature to pin it, then swing.' },
  bulb: { label: 'Air bulb', step: 'dust', model: 'air_bulb', held: 'bulb', tip: 'Squeeze near loose dust. Hold and drag to keep puffing.' },
  brush: { label: 'Soft brush', step: 'dust', model: 'soft_brush', held: 'brush', tip: 'Sweeps fast, but bristles can scuff a print.' },
  pen: { label: 'Retouch pen', step: 'heal', model: 'retouch_pen', held: 'pen', tip: 'Pick a clean source, then paint over the damage.' },
  levels: { label: 'Levels', step: 'tone', svg: ICONS.levels, held: null, tip: 'Set the black, mid and white points.' },
  balance: { label: 'Balance', step: 'cast', svg: ICONS.balance, held: null, tip: 'Pull the colour back to neutral.' },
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

const STAMP_TITLE = ['Spoiled proof', 'Rough proof', 'Good proof', 'Clean proof'];

type Gesture =
  | { kind: 'tilt'; x0: number; y0: number; tx: number; ty: number }
  | { kind: 'loupe' }
  | { kind: 'dragB'; last: Vec2; x0: number; y0: number; moved: number; hit: Hit | null; rotate: boolean }
  | { kind: 'tapB'; x0: number; y0: number; hit: Hit | null }
  | { kind: 'puff'; last: number }
  | { kind: 'sweep'; last: Vec2 }
  | { kind: 'paint'; last: Vec2; frag: 0 | 1 }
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
    tray: $('#tray'),
    proof: $<HTMLButtonElement>('#proof'),
    lens: $('#lens'),
    lensCanvas: $<HTMLCanvasElement>('#lens canvas'),
    overlay: $('#overlay'),
    side: $('#side'),
    sound: $<HTMLButtonElement>('#btn-sound'),
  };
  private init!: InitResponse;
  private models!: Record<ModelName, THREE.Object3D>;
  private icons = new Map<ModelName, string>();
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
  private pickingSource = false;
  private sourceFrag: 0 | 1 = 0;
  private paintLocal: Vec2 | null = null;
  private lastHover: Hit | null = null;
  private panelRefresh: (() => void) | null = null;
  private combo = 0;
  private comboAt = 0;
  private lastScuffPop = 0;
  private cheered = new Set<string>();
  private refreshQueued = false;
  private warnedFixedA = false;
  private settleAnim = 0;
  private tourAt = -1;
  private meterAt = 0;
  private finished = false;

  async boot() {
    const faces = ['Patrick Hand', 'Lilita One', 'Special Elite'].map((f) => document.fonts?.load(`16px "${f}"`).catch(() => null));
    const [init, models] = await Promise.all([api.init(), loadModels(''), ...faces]);
    this.init = init;
    this.models = models;
    this.ui.sound.innerHTML = sound.enabled ? ICONS.sound : ICONS.mute;
    this.ui.sound.onclick = () => {
      sound.unlock();
      sound.setEnabled(!sound.enabled);
      this.ui.sound.innerHTML = sound.enabled ? ICONS.sound : ICONS.mute;
      this.ui.sound.setAttribute('aria-pressed', String(sound.enabled));
    };
    $('#btn-archive').onclick = () => (sound.unlock(), sound.play('tap'), this.openArchive());
    $('#btn-help').onclick = () => (sound.unlock(), sound.play('tap'), this.showIntro(true));
    $('#btn-zoom').onclick = () => this.bench?.setZoom((this.bench.getZoom() ?? 1) * 1.6);
    $('#btn-fit').onclick = () => this.bench?.setZoom(1);
    $('#btn-flip').onclick = () => this.flip();
    $('#btn-list').onclick = () => this.ui.side.classList.toggle('list-open');
    this.ui.proof.onclick = () => this.proof();
    window.addEventListener('pointerdown', () => sound.unlock(), { capture: true });
    window.addEventListener('keydown', (e) => this.onKey(e));
    new ResizeObserver(() => this.layout()).observe(this.root);

    const params = new URLSearchParams(location.search);
    const asked = findEdition(params.get('edition'));
    const mode = (params.get('mode') as Mode | null) ?? (asked?.lab ? 'lab' : asked && asked.id !== init.editionId ? 'practice' : 'daily');
    const ed = asked ?? findEdition(init.editionId) ?? EDITIONS[0]!;
    if (mode === 'daily' && init.result) {
      await this.start(ed, 'daily');
      this.showPreviousResult(init.result);
      return;
    }
    await this.start(ed, mode);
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
    this.bench.onFrame = () => this.positionLens();
    this.wb.on((e) => {
      if (e.type === 'warning') {
        sound.play('warn');
        this.flash(e.message, 'warn');
      }
      if (e.type === 'pixels') this.queuePanelRefresh();
    });
    this.wb.refresh();
    this.bindPointers(this.bench.canvas);
    if (!this.icons.size) {
      for (const k of ['tweezers', 'air_bulb', 'soft_brush', 'retouch_pen', 'tint_brush', 'loupe'] as ModelName[])
        this.icons.set(k, this.bench.iconFor(k));
    }
    this.ui.title.textContent = ed.title;
    this.ui.date.textContent = mode === 'lab' ? 'Tool lab' : formatEventDate(ed.eventDate);
    this.ui.origin.textContent = mode === 'daily' ? ed.origin : mode === 'practice' ? 'Practice copy' : 'Practice sheet';
    this.root.dataset.mode = mode;
    this.renderTray();
    this.selectTool(this.defaultTool());
    this.root.classList.remove('loading');
    this.layout();
  }

  private defaultTool(): ToolKey {
    const next = this.ed.steps.find((s) => !this.results.has(s.kind));
    return next ? STEP_TOOLS[next.kind][0]! : 'hand';
  }

  /* ================================================================ layout */

  private layout() {
    if (!this.bench) return;
    const W = this.root.clientWidth;
    const H = this.root.clientHeight;
    const side = W >= 720 || (W > H && H < 520);
    this.root.classList.toggle('wide', side);
    const top = ($('#topbar').getBoundingClientRect().height || 52) + 8;
    if (side) {
      const sw = this.ui.side.getBoundingClientRect().width;
      const hintH = this.ui.hint.getBoundingClientRect().height;
      this.bench.setLayout(16, top + hintH + 4, W - sw - 32, H - top - hintH - 20);
    } else {
      const sideH = this.ui.side.getBoundingClientRect().height;
      this.root.style.setProperty('--side-h', `${sideH}px`);
      const hintH = this.ui.hint.getBoundingClientRect().height;
      this.bench.setLayout(8, top + hintH, W - 16, Math.max(120, H - top - hintH - sideH - 8));
    }
    if (this.tourAt >= 0 && this.ui.overlay.querySelector('.tour')) this.tour(this.tourAt);
  }

  /* ================================================================ tray / checklist */

  private renderTray() {
    const keys: ToolKey[] = ['hand', 'loupe'];
    for (const s of this.ed.steps) for (const t of STEP_TOOLS[s.kind]) if (!keys.includes(t)) keys.push(t);
    this.ui.tray.replaceChildren(
      ...keys.map((k) => {
        const info = TOOLS[k];
        const icon = info.model && this.icons.get(info.model);
        const done = info.step ? this.results.has(info.step) : false;
        return h(
          'button',
          {
            class: `tool ${this.tool === k ? 'on' : ''} ${done ? 'done' : ''}`,
            'data-tool': k,
            disabled: done,
            'aria-pressed': this.tool === k,
            title: info.tip,
            onclick: () => {
              sound.play('pick');
              this.selectTool(k);
            },
          },
          icon ? h('img', { src: icon, alt: '' }) : h('span', { class: 'svg', html: info.svg ?? '' }),
          h('span', { class: 'tool-label' }, info.label),
          done ? h('span', { class: 'badge', html: '✓' }) : null,
        );
      }),
    );
    this.renderChecklist();
  }

  private renderChecklist() {
    const active = TOOLS[this.tool].step;
    const all = this.results.size === this.ed.steps.length;
    this.ui.checklist.replaceChildren(h('div', { class: 'cl-paper' },
      h('div', { class: 'cl-head' }, h('span', {}, 'Work order'), h('span', { class: `cl-count ${all ? 'all' : ''}` }, `${this.results.size}/${this.ed.steps.length}`)),
      ...this.ed.steps.map((s, i) => {
        const v = this.results.get(s.kind);
        return h(
          'button',
          {
            class: `cl-item ${active === s.kind ? 'on' : ''} ${v ? 'done' : ''}`,
            onclick: () => {
              sound.play('tap');
              this.ui.side.classList.remove('list-open');
              if (!v) this.selectTool(STEP_TOOLS[s.kind][0]!);
            },
          },
          h('span', { class: 'cl-num' }, v ? '✓' : String(i + 1)),
          h('span', { class: 'cl-label' }, s.label),
          v ? starRow(v.stars, 3, 'stars small') : h('span', { class: 'cl-todo' }, 'to do'),
        );
      }),
    ));
    const done = this.results.size;
    $('#btn-list').dataset.count = `${done}/${this.ed.steps.length}`;
  }

  private selectTool(k: ToolKey) {
    this.tool = k;
    // the pin belongs to the tweezers: put it away with them
    if (k !== 'tweezers' && this.wb.pin) {
      this.wb.pin = null;
      this.wb.emit({ type: 'pose' });
    }
    this.pickingSource = k === 'pen' && !this.wb.source;
    this.bench?.hold(TOOLS[k].held);
    this.bench?.showCursor(null);
    this.bench?.showRegions(k === 'tint' ? this.tintRegion : null);
    this.bench?.showSource(k === 'pen' ? this.sourceWorld() : null);
    this.ui.tray.querySelectorAll<HTMLButtonElement>('.tool').forEach((b) => {
      b.classList.toggle('on', b.dataset.tool === k);
      b.setAttribute('aria-pressed', String(b.dataset.tool === k));
    });
    const step = TOOLS[k].step ? this.ed.steps.find((s) => s.kind === TOOLS[k].step) : null;
    this.ui.hint.replaceChildren(h('span', { class: 'hint-tool' }, TOOLS[k].label), h('span', {}, step?.hint ?? TOOLS[k].tip));
    this.renderPanel();
    this.renderChecklist();
    this.updateProof();
    this.layout();
  }

  private updateProof() {
    const step = TOOLS[this.tool].step;
    const b = this.ui.proof;
    const spec = step ? this.ed.steps.find((s) => s.kind === step) : null;
    if (!step || !spec) {
      b.disabled = true;
      b.querySelector('.proof-sub')!.textContent = 'pick a treatment';
      return;
    }
    const done = this.results.has(step);
    b.disabled = done || !this.wb.touched.has(step);
    b.querySelector('.proof-sub')!.textContent = done ? 'proofed' : spec.label.toLowerCase();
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

  private renderPanel() {
    this.panelRefresh = null;
    const p = this.ui.panel;
    const wb = this.wb;
    const reset = (kind: StepKind, label = 'Reset') =>
      h('button', {
        class: 'chip ghost',
        onclick: () => {
          sound.play('tap');
          wb.resetStep(kind);
          if (kind === 'heal') this.bench?.showSource(null);
          this.renderPanel();
          this.updateProof();
        },
      }, label);

    switch (this.tool) {
      case 'hand': {
        p.replaceChildren(
          h('div', { class: 'row' },
            h('button', { class: 'chip', onclick: () => this.flip() }, h('span', { class: 'ico', html: ICONS.flip }), 'Flip print'),
            h('button', { class: 'chip', onclick: () => (sound.play('tap'), this.bench?.setTilt(0, -24)) }, 'Light from left'),
            h('button', { class: 'chip', onclick: () => (sound.play('tap'), this.bench?.setTilt(0, 24)) }, 'Light from right'),
            h('button', { class: 'chip ghost', onclick: () => (sound.play('tap'), this.bench?.setTilt(0, 0)) }, 'Face on'),
          ),
          h('p', { class: 'panel-note' }, 'Loose dust stands proud of the paper and throws a shadow when the light rakes across. Marks printed in the emulsion stay flat.'),
        );
        break;
      }
      case 'loupe': {
        const details = this.ed.details ?? [];
        p.replaceChildren(
          h('p', { class: 'panel-note' }, 'Press and drag over the print to look closer. Pinch or scroll to zoom the whole bench.'),
          ...(details.length
            ? [h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Worth a look:'), ...details.map((d) => h('span', { class: 'tag' }, d.label)))]
            : []),
        );
        break;
      }
      case 'tweezers': {
        const tear = this.ed.damage.tear;
        p.replaceChildren(
          h('div', { class: 'row' },
            h('button', { class: 'chip', disabled: !wb.pin, onclick: () => { wb.pin = null; wb.emit({ type: 'pose' }); sound.play('tap'); this.renderPanel(); } }, wb.pin ? 'Remove pin' : 'No pin set'),
            h('button', { class: 'chip icon', 'aria-label': 'Rotate left', onclick: () => this.nudgeRotate(-0.2) }, '⟲'),
            h('button', { class: 'chip icon', 'aria-label': 'Rotate right', onclick: () => this.nudgeRotate(0.2) }, '⟳'),
            reset('tear', 'Reset piece'),
          ),
          h('p', { class: 'panel-note' }, wb.pin
            ? 'Pinned. Drag anywhere on the loose piece to swing it around the pin.'
            : tear ? `Line up ${tear.landmarks[0].label}, tap it to pin, then swing until ${tear.landmarks[1].label} meets too.` : ''),
        );
        break;
      }
      case 'bulb':
      case 'brush': {
        const left = wb.aliveDust();
        const status = h('div', { class: 'meter' }, h('span', { class: 'meter-fill', style: `width:${(1 - left / Math.max(1, wb.dust.length)) * 100}%` }));
        p.replaceChildren(
          h('div', { class: 'row' },
            h('button', { class: 'chip', onclick: () => (sound.play('tap'), this.bench?.setTilt(0, -24)) }, 'Rake the light'),
            h('button', { class: 'chip ghost', onclick: () => (sound.play('tap'), this.bench?.setTilt(0, 0)) }, 'Face on'),
          ),
          h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Surface'), status),
          this.tool === 'brush'
            ? h('p', { class: 'panel-note warn' }, 'Bristles drag grit across the emulsion. Conservators lift loose dust with air first.')
            : h('p', { class: 'panel-note' }, 'A puff costs nothing. If a mark won’t move, it isn’t dust.'),
        );
        this.panelRefresh = () => {
          const l = wb.aliveDust();
          (status.firstChild as HTMLElement).style.width = `${(1 - l / Math.max(1, wb.dust.length)) * 100}%`;
        };
        break;
      }
      case 'pen': {
        p.replaceChildren(
          h('div', { class: 'row' },
            h('button', {
              class: `chip ${this.pickingSource ? 'on' : ''}`,
              onclick: () => {
                sound.play('tap');
                this.pickingSource = !this.pickingSource;
                this.renderPanel();
              },
            }, this.pickingSource ? 'Tap a clean source…' : wb.source ? 'Pick new source' : 'Pick source'),
            this.slider('Size', 3, 26, this.brush.pen, (v) => (this.brush.pen = v)),
            reset('heal', 'Undo retouch'),
          ),
          h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Retouched'), h('div', { class: 'meter', id: 'heal-meter' }, h('span', { class: 'meter-fill', style: `width:${(1 - wb.healLeft()) * 100}%` }))),
          h('p', { class: 'panel-note' }, wb.source
            ? 'Paint over the scratch. The crosshair shows where texture is copied from: it moves with your stroke.'
            : 'Choose texture that matches what should be under the scratch, close beside it.'),
        );
        break;
      }
      case 'levels':
        this.levelsPanel(reset('tone'));
        break;
      case 'balance':
        this.balancePanel(reset('cast'));
        break;
      case 'tint':
        this.tintPanel(reset('colorize', 'Clear tint'));
        break;
    }
  }

  private slider(label: string, min: number, max: number, value: number, onInput: (v: number) => void, step = 1) {
    const out = h('output', {}, String(value));
    const input = h('input', {
      type: 'range',
      min,
      max,
      step,
      value,
      'aria-label': label,
      oninput: (e: Event) => {
        const v = Number((e.target as HTMLInputElement).value);
        out.textContent = step < 1 ? v.toFixed(2) : String(v);
        onInput(v);
        sound.play('tick');
      },
    });
    return h('label', { class: 'slider' }, h('span', {}, label), input, out);
  }

  /** Mini loupe windows over two named details, with optional clipping hatch. */
  private detailWindows(showClip: () => boolean) {
    const details = this.ed.details ?? [];
    const wins = details.slice(0, 2).map((d) => {
      const c = h('canvas', { width: 160, height: 104 });
      return { d, c, el: h('figure', { class: 'detail' }, c, h('figcaption', {}, d.label)) };
    });
    const draw = () => {
      const src = this.wb.display;
      for (const { d, c } of wins) {
        const x = c.getContext('2d')!;
        const [cx, cy] = this.wb.px(d.at);
        const scale = 2;
        const sw = c.width / scale;
        const sh = c.height / scale;
        const sx = Math.round(Math.max(0, Math.min(this.wb.w - sw, cx - sw / 2)));
        const sy = Math.round(Math.max(0, Math.min(this.wb.prep.photoHeight - sh, cy - sh / 2)));
        const img = x.createImageData(c.width, c.height);
        for (let y = 0; y < c.height; y++)
          for (let xx = 0; xx < c.width; xx++) {
            const si = ((sy + Math.floor(y / scale)) * this.wb.w + sx + Math.floor(xx / scale)) * 4;
            const o = (y * c.width + xx) * 4;
            let r = src.data[si]!;
            let g = src.data[si + 1]!;
            let b = src.data[si + 2]!;
            if (showClip()) {
              const stripe = (xx + y) % 6 < 3;
              if (r >= 253 && g >= 253 && b >= 253 && stripe) [r, g, b] = [226, 83, 63];
              else if (r <= 2 && g <= 2 && b <= 2 && stripe) [r, g, b] = [80, 120, 230];
            }
            img.data[o] = r;
            img.data[o + 1] = g;
            img.data[o + 2] = b;
            img.data[o + 3] = 255;
          }
        x.putImageData(img, 0, 0);
      }
    };
    return { el: h('div', { class: 'details' }, wins.map((w) => w.el)), draw };
  }

  private levelsPanel(resetBtn: HTMLElement) {
    const wb = this.wb;
    let clip = true;
    const win = this.detailWindows(() => clip);
    const t = { ...wb.tone };
    const set = () => wb.setTone({ ...t });
    const hist = h('canvas', { class: 'hist', width: 240, height: 46 });
    const drawHist = () => {
      const x = hist.getContext('2d')!;
      const bins = new Float32Array(64);
      const d = wb.display.data;
      const n = wb.w * wb.prep.photoHeight;
      for (let i = 0; i < n; i += 3) {
        const o = i * 4;
        bins[Math.min(63, Math.floor(luma(d[o]!, d[o + 1]!, d[o + 2]!) / 4))]! += 1;
      }
      const max = Math.max(...bins);
      x.clearRect(0, 0, 240, 46);
      x.fillStyle = 'rgba(240,236,228,0.75)';
      bins.forEach((v, i) => {
        const bh = Math.pow(v / max, 0.5) * 44;
        x.fillRect(i * 3.75, 46 - bh, 3.2, bh);
      });
    };
    this.ui.panel.replaceChildren(
      win.el,
      h('div', { class: 'hist-wrap' }, hist),
      h('div', { class: 'sliders' },
        this.slider('Shadows', 0, 0.5, t.black, (v) => ((t.black = Math.min(v, t.white - 0.05)), set()), 0.01),
        this.slider('Midtones', 0.5, 2, t.gamma, (v) => ((t.gamma = v), set()), 0.01),
        this.slider('Highlights', 0.5, 1, t.white, (v) => ((t.white = Math.max(v, t.black + 0.05)), set()), 0.01),
      ),
      h('div', { class: 'row' },
        h('button', { class: 'chip on', 'aria-pressed': 'true', onclick: (e: Event) => { clip = !clip; (e.currentTarget as HTMLElement).classList.toggle('on', clip); win.draw(); } }, 'Show clipping'),
        resetBtn,
      ),
    );
    this.panelRefresh = () => {
      win.draw();
      drawHist();
      this.updateProof();
    };
    this.panelRefresh();
  }

  private patchReadout(): [number, number, number] | null {
    const wb = this.wb;
    const stripH = wb.h - wb.prep.photoHeight;
    if (!stripH) return null;
    const pad = Math.round(stripH * 0.18);
    const n = 7;
    const pw = (wb.w - pad * (n + 1)) / n;
    const x0 = Math.round(pad + 3 * (pw + pad) + pw * 0.2);
    const x1 = Math.round(x0 + pw * 0.6);
    const y0 = wb.prep.photoHeight + pad + 2;
    const y1 = wb.h - pad - 2;
    let r = 0;
    let g = 0;
    let b = 0;
    let c = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const o = (y * wb.w + x) * 4;
        r += wb.display.data[o]!;
        g += wb.display.data[o + 1]!;
        b += wb.display.data[o + 2]!;
        c++;
      }
    return [r / c, g / c, b / c];
  }

  private balancePanel(resetBtn: HTMLElement) {
    const wb = this.wb;
    const cast = { ...wb.cast };
    const pad = h('div', { class: 'puck-pad', role: 'slider', 'aria-label': 'Colour balance', tabindex: 0 },
      h('span', { class: 'axis-l' }, 'Cool'),
      h('span', { class: 'axis-r' }, 'Warm'),
      h('span', { class: 'axis-t' }, 'Green'),
      h('span', { class: 'axis-b' }, 'Magenta'),
    );
    const puck = h('span', { class: 'puck' });
    pad.append(puck);
    const place = () => {
      puck.style.left = `${50 + cast.temp * 46}%`;
      puck.style.top = `${50 + cast.tint * 46}%`;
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
    const read = h('div', { class: 'readout' });
    this.ui.panel.replaceChildren(
      h('div', { class: 'balance' }, pad,
        h('div', { class: 'balance-side' },
          h('div', { class: 'muted' }, 'Middle grey patch'),
          h('div', { class: 'row' }, swatch, read),
          h('p', { class: 'panel-note' }, 'A neutral patch has equal red, green and blue.'),
          resetBtn,
        ),
      ),
    );
    this.panelRefresh = () => {
      const v = this.patchReadout();
      if (!v) return;
      const [r, g, b] = v.map(Math.round) as [number, number, number];
      swatch.style.background = `rgb(${r},${g},${b})`;
      const spread = Math.max(r, g, b) - Math.min(r, g, b);
      read.replaceChildren(
        h('span', { class: 'rgb r' }, `R ${r}`),
        h('span', { class: 'rgb g' }, `G ${g}`),
        h('span', { class: 'rgb b' }, `B ${b}`),
        h('span', { class: `neutral ${spread <= 4 ? 'ok' : ''}` }, spread <= 4 ? 'Neutral' : `off by ${spread}`),
      );
      this.updateProof();
    };
    this.panelRefresh();
  }

  private tintPanel(resetBtn: HTMLElement) {
    const regions = this.ed.colorize?.regions ?? [];
    const unknown = this.ed.colorize?.unknown ?? [];
    this.ui.panel.replaceChildren(
      h('div', { class: 'evidence' },
        regions.map((r, i) =>
          h('button', {
            class: `ev-card ${i === this.tintRegion ? 'on' : ''}`,
            onclick: () => {
              sound.play('pick');
              this.tintRegion = i;
              this.tintErase = false;
              this.bench?.showRegions(i);
              this.renderPanel();
            },
          },
            h('span', { class: 'ev-swatch', style: `background:${r.swatch}` }),
            h('span', { class: 'ev-body' }, h('strong', {}, r.label), h('span', {}, r.evidence.note), h('em', {}, r.evidence.source)),
          ),
        ),
        unknown.map((u) => h('div', { class: 'ev-card unknown' }, h('span', { class: 'ev-swatch hatch' }), h('span', { class: 'ev-body' }, h('strong', {}, `${u.label}: colour unknown`), h('span', {}, u.note)))),
      ),
      h('div', { class: 'row' }, h('span', { class: 'muted' }, 'Filled'), h('div', { class: 'meter', id: 'tint-meter' }, h('span', { class: 'meter-fill', style: `width:${this.wb.tintCoverage(this.tintRegion) * 100}%` }))),
      h('div', { class: 'row' },
        this.slider('Size', 3, 30, this.brush.tint, (v) => (this.brush.tint = v)),
        this.slider('Strength', 0.2, 1, this.wb.tintStrength, (v) => this.wb.setTintStrength(v), 0.05),
      ),
      h('div', { class: 'row' },
        h('button', {
          class: `chip ${this.tintErase ? 'on' : ''}`,
          onclick: () => {
            sound.play('tap');
            this.tintErase = !this.tintErase;
            this.renderPanel();
          },
        }, this.tintErase ? 'Erasing' : 'Eraser'),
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
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const hit = this.bench?.pick(e.clientX, e.clientY);
      this.bench?.setZoom(this.bench.getZoom() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), hit?.world ?? null);
    }, { passive: false });
    canvas.addEventListener('dblclick', () => this.bench?.setZoom(1));
  }

  private onDown(e: PointerEvent) {
    if (!this.bench || this.finished) return;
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
    const wb = this.wb;
    switch (this.tool) {
      case 'hand':
      case 'levels':
      case 'balance': {
        const t = this.bench.getTilt();
        this.gesture = { kind: 'tilt', x0: e.clientX, y0: e.clientY, tx: t.x, ty: t.y };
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
        this.doPuff(hit);
        this.gesture = { kind: 'puff', last: performance.now() };
        break;
      }
      case 'brush': {
        if (!hit) break;
        this.gesture = { kind: 'sweep', last: hit.world };
        this.bench.aimTool(hit.world, true);
        break;
      }
      case 'pen': {
        if (!hit) break;
        if (this.pickingSource || !wb.source) {
          wb.setSource(hit.local);
          this.sourceFrag = hit.frag;
          this.pickingSource = false;
          sound.play('pin');
          this.bench.showSource(this.sourceWorld());
          this.renderPanel();
          break;
        }
        if (wb.beginHeal(hit.local)) {
          this.gesture = { kind: 'paint', last: hit.local, frag: hit.frag };
          wb.healDab(hit.local, this.brush.pen);
          this.paintLocal = hit.local;
          sound.play('pen');
          this.bench.aimTool(hit.world, true);
          this.bench.showSource(this.sourceWorld(hit.local, hit.frag));
        }
        break;
      }
      case 'tint': {
        if (!hit) break;
        this.gesture = { kind: 'paint', last: hit.local, frag: hit.frag };
        wb.tintDab(hit.local, this.brush.tint, this.tintRegion, this.tintErase);
        sound.play('tint');
        this.bench.aimTool(hit.world, true);
        break;
      }
    }
    this.updateProof();
  }

  private onMove(e: PointerEvent) {
    if (!this.bench || this.finished) return;
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = this.gesture;
    if (g.kind === 'pinch') {
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number } | undefined];
      if (!b) return;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      this.bench.setZoom(g.z0 * (d / g.d0));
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
      const held = TOOLS[this.tool].held;
      if (held && hit) {
        this.bench.aimTool(hit.world, false);
        const r = this.tool === 'pen' ? this.brush.pen : this.tool === 'tint' ? this.brush.tint : this.tool === 'bulb' ? 55 : this.tool === 'brush' ? 40 : 0;
        this.bench.showCursor(hit.world, r, this.tool === 'pen' && (this.pickingSource || !wb.source) ? '#e2533f' : '#ffffff');
        if (this.tool === 'pen' && wb.source && !this.pickingSource) this.bench.showSource(this.sourceWorld(hit.local, hit.frag, true));
      } else {
        this.bench.aimTool(null, false);
        this.bench.showCursor(null);
      }
      return;
    }

    switch (g.kind) {
      case 'tilt': {
        const dx = e.clientX - g.x0;
        const dy = e.clientY - g.y0;
        this.bench.setTilt(g.tx + dy * 0.18, g.ty + dx * 0.22);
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
      case 'puff': {
        if (hit) {
          this.bench.aimTool(hit.world, true);
          this.bench.showCursor(hit.world, 55);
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
          this.paintLocal = hit.local;
          this.bench.showSource(this.sourceWorld(hit.local, hit.frag));
        }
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
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (g.kind === 'pinch') {
      if (this.pointers.size < 2) this.gesture = { kind: 'none' };
      return;
    }
    const wb = this.wb;
    switch (g.kind) {
      case 'tilt':
        if (this.tool === 'hand' || this.tool === 'levels' || this.tool === 'balance') this.bench.setTilt(0, 0);
        break;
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
      case 'paint':
        if (this.tool === 'pen') {
          wb.endHeal();
          this.paintLocal = null;
          this.bench.showSource(this.sourceWorld());
          if (this.strokeMeter() > 0.94) this.cheer('heal', 'Good as new!');
        } else if (this.tool === 'tint') {
          if (this.strokeMeter() > 0.9) this.cheer(`tint${this.tintRegion}`, 'Nicely filled!');
        }
        break;
    }
    this.gesture = { kind: 'none' };
    if (e.pointerType !== 'mouse') {
      this.bench.aimTool(null, false);
      this.bench.showCursor(null);
    } else if (this.lastHover) this.bench.aimTool(this.lastHover.world, false);
    this.updateProof();
  }

  private cancelGesture() {
    const g = this.gesture;
    if (g.kind === 'dragB') this.bench?.setLift(1, 0);
    if (g.kind === 'paint' && this.tool === 'pen') this.wb.endHeal();
    if (g.kind === 'loupe') this.ui.lens.hidden = true;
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

  private sourceWorld(local: Vec2 | null = null, frag: 0 | 1 = this.sourceFrag, hover = false): Vec2 | null {
    const wb = this.wb;
    const src = local && !hover ? wb.sourceFor(local) : wb.source;
    const pt = hover && local && wb.source && this.paintLocal === null ? wb.source : src;
    if (!pt) return null;
    const f = local ? frag : this.sourceFrag;
    return f === 1 && wb.pose ? applyPose(wb.pose, pt[0], pt[1]) : pt;
  }

  /* ================================================================ loupe lens */

  private lensAt: { x: number; y: number; hit: Hit | null } | null = null;

  private showLens(x: number, y: number, hit: Hit | null) {
    this.lensAt = { x, y, hit };
    this.ui.lens.hidden = !hit;
    this.positionLens();
  }

  private positionLens() {
    const l = this.lensAt;
    if (!l || this.ui.lens.hidden || !l.hit || !this.bench) return;
    const size = 168;
    const r = this.root.getBoundingClientRect();
    this.ui.lens.style.transform = `translate(${l.x - r.left - size / 2}px, ${l.y - r.top - size - 28}px)`;
    const c = this.ui.lensCanvas;
    const x = c.getContext('2d')!;
    const span = 64;
    const [lx, ly] = l.hit.local;
    x.imageSmoothingEnabled = false;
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
  }

  /* ================================================================ flip / keys */

  private flip() {
    if (!this.bench) return;
    sound.play('flip');
    const flipped = this.bench.toggleFlip();
    $('#btn-flip').classList.toggle('on', flipped);
    if (flipped) this.flash(`Reverse: ${this.ed.slip.clue}`);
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
    const kind = TOOLS[this.tool].step;
    if (!kind || this.results.has(kind)) return;
    if (!this.wb.touched.has(kind)) {
      this.flash('Make a change before you proof this step.');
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
    this.renderTray();
    this.showStamp(v);
  }

  private showStamp(v: Verdict) {
    const spec = this.ed.steps.find((s) => s.kind === v.kind)!;
    const remaining = this.ed.steps.filter((s) => !this.results.has(s.kind)).length;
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
          if (remaining === 0) void this.finish();
          else this.selectTool(this.defaultTool());
        },
      }, remaining === 0 ? 'File the print' : 'Next step'),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
    (card.querySelector('button') as HTMLButtonElement).focus();
  }

  private async finish() {
    if (this.finished) return;
    this.finished = true;
    const wb = this.wb;
    const changes: string[] = [];
    const steps: StepResult[] = this.ed.steps.map((s) => {
      const v = this.results.get(s.kind)!;
      let re: Verdict | null = null;
      if (s.kind === 'heal') re = scoreHeal(wb, wb.snapshot('heal'));
      if (s.kind === 'colorize') re = scoreColorize(wb, wb.work);
      if (re && re.stars < v.stars) {
        changes.push(`${s.label}: ${re.note} (−${v.stars - re.stars}★ after later steps)`);
        return { kind: s.kind, stars: re.stars, note: re.note };
      }
      return { kind: s.kind, stars: v.stars, note: v.note };
    });
    const grade = gradeOf(steps);
    const result: PlayResult = { editionId: this.ed.id, grade, steps, finishedAt: Date.now() };
    const images = this.comparisonImages(true);
    let streak = null;
    let stats = null;
    if (this.mode === 'daily') {
      const r = await api.submit(result, this.init.playDay);
      streak = r.streak;
      stats = r.stats;
      this.init.result = r.result;
    } else practice.record(this.ed.id, grade);
    sound.play(grade >= 2.75 ? 'fanfare' : grade >= 1.5 ? 'good' : 'meh');
    this.showResult(result, images, changes, streak, stats, false);
  }

  private comparisonImages(withYours: boolean): [string, HTMLCanvasElement][] {
    const wb = this.wb;
    const max = 900;
    const out: [string, HTMLCanvasElement][] = [];
    if (withYours) out.push(['Your print', wb.renderFlat(wb.work, wb.pose, max)]);
    out.push(['Before your work', wb.renderFlat(wb.prep.damaged, wb.startPose, max)]);
    out.push(['Archive source', wb.renderFlat(wb.prep.truth, null, max)]);
    return out;
  }

  private showResult(
    result: PlayResult,
    images: [string, HTMLCanvasElement][],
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
    this.ui.overlay.replaceChildren(h('div', { class: 'sheet' }, el));
  }

  private showPreviousResult(result: PlayResult) {
    this.finished = true;
    this.showResult(result, this.comparisonImages(false), [], this.init.streak, this.init.stats, true);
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
      h('span', { class: 'acc-date' }, this.mode === 'lab' ? 'Tool lab' : this.ed.dispatch),
      h('strong', {}, this.mode === 'lab' ? this.ed.title : this.ed.invitation),
    );
    $('#flashes').append(el);
    setTimeout(() => el.classList.add('out'), 3600);
    setTimeout(() => el.remove(), 4200);
  }

  private showIntro(fromHelp: boolean) {
    const card = h('div', { class: 'intro-card' },
      h('div', { class: 'kicker' }, fromHelp ? 'How the bench works' : this.mode === 'lab' ? 'Tool lab' : this.ed.dispatch),
      h('h2', {}, fromHelp ? 'Restore the day’s print' : this.mode === 'lab' ? this.ed.title : this.ed.invitation),
      h('ol', { class: 'intro-steps' },
        h('li', {}, h('strong', {}, 'Inspect. '), 'Tilt the print under the lamp, flip it to read the slip, and use the loupe.'),
        h('li', {}, h('strong', {}, 'Treat. '), 'Each line of the work order has its own tool. Order matters: a careless sequence can undo good work.'),
        h('li', {}, h('strong', {}, 'Proof. '), 'Each proof is graded out of three stars and is final. File the print to reveal its story.'),
      ),
      h('p', { class: 'muted' }, 'Pinch or scroll to zoom. Damage on the working copy is simulated: the original is safe.'),
      h('button', {
        class: 'btn primary',
        onclick: () => {
          sound.unlock();
          sound.play('paper');
          practice.markIntro();
          this.tour(0);
        },
      }, 'Show me around'),
      h('button', {
        class: 'btn ghost',
        onclick: () => {
          sound.unlock();
          sound.play('paper');
          practice.markIntro();
          this.ui.overlay.replaceChildren();
        },
      }, fromHelp ? 'Back to the bench' : 'Skip, open the sleeve'),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'scrim' }, card));
  }

  /* ================================================================ walkthrough */

  /** Coach marks: one part of the bench is lit at a time, the rest is dimmed. */
  private tour(i: number) {
    const wide = this.root.classList.contains('wide');
    const frame = this.bench?.frame();
    const stops: { at: string | DOMRect | null; title: string; text: string }[] = [
      {
        at: frame ? new DOMRect(frame.x, frame.y, frame.w, frame.h) : null,
        title: 'The print',
        text: 'Today’s damaged photograph. With Inspect in hand, drag to tilt it under the light. Scroll or pinch to zoom.',
      },
      {
        at: wide ? '#checklist' : '#btn-list',
        title: 'Work order',
        text: 'The faults on this print. Tap a line to pick up its tool. The order you work in matters.',
      },
      { at: '#tray', title: 'Tools', text: 'Every fault has its own tool. Inspect and the Loupe only look: they never change the print.' },
      { at: '#hint', title: 'Hint', text: 'What the tool in your hand does, and what to look for.' },
      { at: '.panel-wrap', title: 'Tool notes', text: 'Settings and progress for the tool in your hand.' },
      { at: '.view-controls', title: 'Handling', text: 'Flip the print to read the slip on its back, zoom in, or fit it to the bench again.' },
      { at: '#proof', title: 'Proof', text: 'When a step looks right, stamp it. Each proof is graded out of three stars and is final.' },
      { at: '.top-actions', title: 'Help, sound, archive', text: 'Replay this tour, mute the bench, or open past prints and the Tool lab.' },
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

  private openArchive() {
    const best = practice.history();
    const card = (ed: Edition, mode: Mode) =>
      h('button', {
        class: 'drawer-card',
        onclick: () => {
          sound.play('paper');
          this.ui.overlay.replaceChildren();
          const isToday = ed.id === this.init.editionId && mode !== 'lab';
          void this.start(ed, isToday && !this.init.result ? 'daily' : mode).then(() => this.showAccession());
        },
      },
        h('img', { src: ed.image.src, alt: '', loading: 'lazy' }),
        h('span', { class: 'dc-body' },
          h('span', { class: 'dc-date' }, mode === 'lab' ? ed.steps.map((s) => s.label).join(' · ') : formatEventDate(ed.eventDate)),
          h('strong', {}, ed.title),
          best[ed.id] !== undefined ? h('span', { class: 'dc-best' }, starRow(best[ed.id]!, 3, 'stars small'), `best ${best[ed.id]!.toFixed(1)}`) : h('span', { class: 'dc-best muted' }, ed.id === this.init.editionId && mode !== 'lab' ? (this.init.result ? `Filed · ${gradeLabel(this.init.result.grade)}` : 'Today’s print') : 'Not yet practised'),
        ),
      );
    const sheet = h('section', { class: 'drawer', role: 'dialog', 'aria-label': 'Archive drawer' },
      h('header', { class: 'drawer-head' },
        h('h2', {}, 'Archive drawer'),
        h('button', { class: 'icon-btn', 'aria-label': 'Close', html: ICONS.close, onclick: () => (sound.play('tap'), this.ui.overlay.replaceChildren(), this.finished && this.mode === 'daily' && this.init.result && this.showPreviousResult(this.init.result)) }),
      ),
      h('p', { class: 'muted' }, 'Practice copies never change your daily result.'),
      h('h3', {}, 'Editions'),
      h('div', { class: 'drawer-grid' }, EDITIONS.map((e) => card(e, 'practice'))),
      h('h3', {}, 'Tool lab'),
      h('p', { class: 'muted' }, 'One tool, one defect. Try each technique on its own.'),
      h('div', { class: 'drawer-grid' }, LAB.map((e) => card(e, 'lab'))),
    );
    this.ui.overlay.replaceChildren(h('div', { class: 'sheet' }, sheet));
  }
}

// Debug handle for local QA only.
const game = new Game();
(globalThis as { __dayprint?: Game }).__dayprint = game;
void game.boot().catch((err) => {
  console.error(err);
  const app = document.getElementById('app');
  if (app) app.classList.remove('loading');
  toast('The bench could not be set up. Try opening the post again.');
});

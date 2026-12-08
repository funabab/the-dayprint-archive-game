import type { BenchOp, Edition, StepKind, Vec2 } from '../../shared/types';
import { drawFleck, prepare, type Prepared, type Speck } from './damage';
import { clamp, cloneImage, ctx2d, hexToRgb, luma, makeCanvas, pointInPolygon, polygonMask, rng } from './raster';

export type Pose = { a: number; tx: number; ty: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type ToneParams = { black: number; white: number; gamma: number };
export type CastParams = { temp: number; tint: number };

export const IDENTITY_TONE: ToneParams = { black: 0, white: 1, gamma: 1 };
export const IDENTITY_CAST: CastParams = { temp: 0, tint: 0 };

/** Channel gains for the balance puck, normalized so overall brightness holds. */
export const castGains = ({ temp, tint }: CastParams): [number, number, number] => {
  const r = 1 + 0.24 * temp + 0.07 * tint;
  const g = 1 - 0.16 * tint;
  const b = 1 - 0.24 * temp + 0.07 * tint;
  const m = (r + g + b) / 3;
  return [r / m, g / m, b / m];
};

export const toneLut = ({ black, white, gamma }: ToneParams): Uint8ClampedArray => {
  const lut = new Uint8ClampedArray(256);
  const span = Math.max(0.01, white - black);
  for (let v = 0; v < 256; v++) {
    const t = clamp((v / 255 - black) / span);
    lut[v] = Math.round(Math.pow(t, 1 / gamma) * 255);
  }
  return lut;
};

export type BenchEvent =
  | { type: 'pixels'; rect: Rect | null }
  | { type: 'dust' }
  | { type: 'pose' }
  | { type: 'warning'; message: string };

type Listener = (e: BenchEvent) => void;

/** Applies a pure rotation + translation to an image-space point. */
export const applyPose = (p: Pose, x: number, y: number): Vec2 => {
  const c = Math.cos(p.a);
  const s = Math.sin(p.a);
  return [c * x - s * y + p.tx, s * x + c * y + p.ty];
};

export const invertPose = (p: Pose, x: number, y: number): Vec2 => {
  const c = Math.cos(-p.a);
  const s = Math.sin(-p.a);
  const dx = x - p.tx;
  const dy = y - p.ty;
  return [c * dx - s * dy, s * dx + c * dy];
};

export class Workbench {
  readonly ed: Edition;
  readonly prep: Prepared;
  readonly w: number;
  readonly h: number;
  /** The emulsion: everything committed so far. */
  work: ImageData;
  /** What the player sees: work + live previews. */
  readonly display: ImageData;
  readonly dust: Speck[];

  /** Loose piece pose (image px), null if the edition has no tear. */
  pose: Pose | null = null;
  startPose: Pose | null = null;
  pin: Vec2 | null = null;
  /** Polygon of the loose piece in image px (unmoved). */
  fragB: Vec2[] | null = null;

  tone: ToneParams = { ...IDENTITY_TONE };
  cast: CastParams = { ...IDENTITY_CAST };
  /** What was baked when each global step was proofed (for parametric scoring). */
  bakedTone: ToneParams | null = null;
  bakedCast: CastParams | null = null;
  /** Per-pixel tint coverage 0..1 and which region swatch it carries. */
  readonly tintAlpha: Float32Array;
  readonly tintIndex: Uint8Array;
  tintStrength = 0.6;
  tintBaked = false;
  readonly regionAllowed: Uint8Array[] = [];
  readonly regionCore: Uint8Array[] = [];
  readonly unknownMask: Uint8Array | null = null;

  scuffs = 0;
  bakedDust = 0;
  ridgePixels = 0;
  brushUsed = false;
  /** Order in which steps were proofed. */
  readonly proofed: StepKind[] = [];
  readonly touched = new Set<StepKind>();
  private stepSnapshots = new Map<StepKind, ImageData>();
  private listeners = new Set<Listener>();
  private warned = new Set<string>();
  private healSnap: ImageData | null = null;
  private healOffset: Vec2 | null = null;
  private healLast: Vec2 | null = null;
  private healCloned = new Set<number>();
  source: Vec2 | null = null;
  /** Every action taken on this print, in order: enough to rebuild it after the game is reopened. */
  private log: BenchOp[] = [];
  private loggedPose: Pose | null = null;
  /** Seeded, so a replayed brush stroke leaves the same scuffs. */
  private rand = rng(0x5c0ff5);

  constructor(ed: Edition, img: HTMLImageElement) {
    this.ed = ed;
    this.prep = prepare(ed, img);
    this.w = this.prep.width;
    this.h = this.prep.height;
    this.work = cloneImage(this.prep.damaged);
    this.display = cloneImage(this.prep.damaged);
    this.dust = this.prep.dust.map((s) => ({ ...s }));
    this.tintAlpha = new Float32Array(this.w * this.h);
    this.tintIndex = new Uint8Array(this.w * this.h);

    const tear = ed.damage.tear;
    if (tear && this.prep.tearPath) {
      const path = this.prep.tearPath;
      const far = this.w * 4;
      this.fragB = [path[0]!, [far, path[0]![1]], [far, path[path.length - 1]![1]], ...[...path].reverse()];
      for (const s of this.dust) s.frag = pointInPolygon([s.x, s.y], this.fragB) ? 1 : 0;
      const cx = this.w * 0.75;
      const cy = this.h * 0.5;
      const a = (tear.start.rot * Math.PI) / 180;
      const c = Math.cos(a);
      const si = Math.sin(a);
      const pose: Pose = {
        a,
        tx: cx - (c * cx - si * cy) + tear.start.dx * this.w,
        ty: cy - (si * cx + c * cy) + tear.start.dy * this.w,
      };
      this.pose = pose;
      this.startPose = { ...pose };
    }

    if (ed.colorize) {
      for (const r of ed.colorize.regions) {
        const poly = this.normPoly(r.polygon);
        this.regionAllowed.push(polygonMask(poly, this.w, this.h, 10));
        this.regionCore.push(polygonMask(poly, this.w, this.h, -1.5));
      }
      const unk = new Uint8Array(this.w * this.h);
      for (const u of ed.colorize.unknown) {
        const m = polygonMask(this.normPoly(u.polygon), this.w, this.h, -2);
        for (let i = 0; i < m.length; i++) if (m[i]) unk[i] = 1;
      }
      // Evidence wins where an evidence region overlaps an "unknown" outline.
      for (const core of this.regionCore) for (let i = 0; i < unk.length; i++) if (core[i]) unk[i] = 0;
      this.unknownMask = unk;
    }
  }

  /** Edition polygons are normalized to the photo; masks are normalized to photo+strip. */
  normPoly(poly: Vec2[]): Vec2[] {
    const k = this.prep.photoHeight / this.h;
    return poly.map(([x, y]) => [x, y * k] as Vec2);
  }

  /** Normalized photo coordinate to image pixels. */
  px(p: Vec2): Vec2 {
    return [p[0] * this.w, p[1] * this.prep.photoHeight];
  }

  on(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(e: BenchEvent) {
    for (const fn of this.listeners) fn(e);
  }

  warnOnce(key: string, message: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.emit({ type: 'warning', message });
  }

  /** Emulsion as it was when the player first touched a step. */
  snapshot(kind: StepKind): ImageData | null {
    return this.stepSnapshots.get(kind) ?? null;
  }

  /** Notes an action. The loose piece is moved from several places, so its pose is noted here whenever it has changed. */
  private record(op: BenchOp | null) {
    const was = this.loggedPose ?? this.startPose;
    const p = this.pose;
    if (p && was && (p.a !== was.a || p.tx !== was.tx || p.ty !== was.ty)) {
      if (this.log[this.log.length - 1]?.o === 'pose') this.log.pop();
      this.log.push({ o: 'pose', a: p.a, tx: p.tx, ty: p.ty });
      this.loggedPose = { ...p };
    }
    if (!op) return;
    // a slider dragged across its track is one setting, not hundreds
    const last = this.log[this.log.length - 1];
    if (last && last.o === op.o && (op.o === 'tone' || op.o === 'cast' || op.o === 'strength')) this.log.pop();
    this.log.push(op);
  }

  /** The actions so far. */
  ops(): BenchOp[] {
    this.record(null);
    return [...this.log];
  }

  /** Plays recorded actions back onto a fresh print. */
  replay(ops: BenchOp[]) {
    for (const op of ops) {
      if (op.o === 'pose') {
        if (!this.pose) continue;
        this.touch('tear');
        this.pose = { a: op.a, tx: op.tx, ty: op.ty };
        this.emit({ type: 'pose' });
      } else if (op.o === 'puff') this.puff(op.at, op.r);
      else if (op.o === 'sweep') this.sweep(op.at, op.local, op.r, op.dir);
      else if (op.o === 'source') this.setSource(op.at);
      else if (op.o === 'heal0') this.beginHeal(op.at);
      else if (op.o === 'heal') this.healDab(op.at, op.r);
      else if (op.o === 'heal1') this.endHeal();
      else if (op.o === 'tint') this.tintDab(op.at, op.r, op.region, op.erase);
      else if (op.o === 'strength') this.setTintStrength(op.v);
      else if (op.o === 'tone') this.setTone({ black: op.black, white: op.white, gamma: op.gamma });
      else if (op.o === 'cast') this.setCast({ temp: op.temp, tint: op.tint });
      else if (op.o === 'commit') this.commit(op.kind);
      else this.resetStep(op.kind);
    }
  }

  touch(kind: StepKind) {
    if (!this.stepSnapshots.has(kind)) this.stepSnapshots.set(kind, cloneImage(this.work));
    this.touched.add(kind);
  }

  /* ------------------------------------------------------------------ display */

  /** Recomputes the displayed pixels (all, or a rect) from work + live previews. */
  refresh(rect: Rect | null = null) {
    const { w } = this;
    const r = rect ?? { x: 0, y: 0, w: this.w, h: this.h };
    const x0 = Math.max(0, Math.floor(r.x));
    const y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(this.w, Math.ceil(r.x + r.w));
    const y1 = Math.min(this.h, Math.ceil(r.y + r.h));
    const src = this.work.data;
    const dst = this.display.data;
    const lut = toneLut(this.tone);
    const [gr, gg, gb] = castGains(this.cast);
    const sw = this.ed.colorize?.regions.map((reg) => hexToRgb(reg.swatch)) ?? [];
    const showTint = !this.tintBaked && sw.length > 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * w + x;
        const o = i * 4;
        let R = lut[src[o]!]! * gr;
        let G = lut[src[o + 1]!]! * gg;
        let B = lut[src[o + 2]!]! * gb;
        if (showTint) {
          const a = this.tintAlpha[i]!;
          if (a > 0.001) [R, G, B] = this.tintPixel(R, G, B, sw[this.tintIndex[i]!]!, a);
        }
        dst[o] = R;
        dst[o + 1] = G;
        dst[o + 2] = B;
        dst[o + 3] = 255;
      }
    }
    this.emit({ type: 'pixels', rect: rect ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null });
  }

  /** Luminosity-preserving tint; above ~75% strength it turns opaque and flattens detail. */
  tintPixel(R: number, G: number, B: number, c: [number, number, number], a: number): [number, number, number] {
    const s = this.tintStrength;
    const L = luma(R, G, B);
    const Lc = Math.max(1, luma(c[0], c[1], c[2]));
    let tr = (c[0] * L) / Lc;
    let tg = (c[1] * L) / Lc;
    let tb = (c[2] * L) / Lc;
    const opaque = clamp((s - 0.72) / 0.28) * 0.85;
    tr = tr + (c[0] - tr) * opaque;
    tg = tg + (c[1] - tg) * opaque;
    tb = tb + (c[2] - tb) * opaque;
    const k = a * clamp(s * 1.35);
    return [R + (tr - R) * k, G + (tg - G) * k, B + (tb - B) * k];
  }

  /* ------------------------------------------------------------------ tear */

  landmarkErrors(): number[] {
    if (!this.pose || !this.ed.damage.tear) return [];
    return this.ed.damage.tear.landmarks.map((l) => {
      const [x, y] = this.px(l.at);
      const [px, py] = applyPose(this.pose!, x, y);
      return Math.hypot(px - x, py - y) / this.w;
    });
  }

  /** True when both landmarks agree closely enough for the seam to close. */
  isJoined(): boolean {
    if (!this.pose) return true;
    const e = this.landmarkErrors();
    return e.every((v) => v <= 0.012) && Math.abs((this.pose.a * 180) / Math.PI) <= 2.5;
  }

  moveB(dx: number, dy: number) {
    if (!this.pose) return;
    this.touch('tear');
    this.pose.tx += dx;
    this.pose.ty += dy;
    this.emit({ type: 'pose' });
  }

  /** Rotates the loose piece around a print-space point. */
  rotateB(delta: number, about: Vec2) {
    if (!this.pose) return;
    this.touch('tear');
    const c = Math.cos(delta);
    const s = Math.sin(delta);
    const dx = this.pose.tx - about[0];
    const dy = this.pose.ty - about[1];
    this.pose.a += delta;
    this.pose.tx = c * dx - s * dy + about[0];
    this.pose.ty = s * dx + c * dy + about[1];
    this.emit({ type: 'pose' });
  }

  resetPose() {
    if (this.startPose) this.pose = { ...this.startPose };
    this.pin = null;
    this.emit({ type: 'pose' });
  }

  /** Print-space point (pose applied) for a speck. */
  speckWorld(s: Speck): Vec2 {
    return s.frag === 1 && this.pose ? applyPose(this.pose, s.x, s.y) : [s.x, s.y];
  }

  /* ------------------------------------------------------------------ dust */

  /** Air bulb puff at a print-space point. Returns the specks it lifts. */
  puff(at: Vec2, radius: number): Speck[] {
    this.record({ o: 'puff', at, r: radius });
    this.touch('dust');
    const lifted: Speck[] = [];
    for (const s of this.dust) {
      if (!s.alive) continue;
      const [x, y] = this.speckWorld(s);
      const d = Math.hypot(x - at[0], y - at[1]);
      if (d < radius) {
        s.alive = false;
        lifted.push(s);
      }
    }
    if (lifted.length) this.emit({ type: 'dust' });
    return lifted;
  }

  /** Soft brush sweep: clears dust quickly but scuffs the emulsion. */
  sweep(at: Vec2, local: Vec2, radius: number, dir: Vec2): Speck[] {
    this.record({ o: 'sweep', at, local, r: radius, dir });
    this.touch('dust');
    this.brushUsed = true;
    const swept: Speck[] = [];
    for (const s of this.dust) {
      if (!s.alive) continue;
      const [x, y] = this.speckWorld(s);
      if (Math.hypot(x - at[0], y - at[1]) < radius) {
        s.alive = false;
        swept.push(s);
      }
    }
    // hairline scuffs along the stroke
    const len = Math.hypot(dir[0], dir[1]);
    if (len > 2 && this.rand() < 0.55) {
      const nx = dir[0] / len;
      const ny = dir[1] / len;
      const lx = local[0] + (this.rand() - 0.5) * radius;
      const ly = local[1] + (this.rand() - 0.5) * radius;
      const L = 14 + this.rand() * 26;
      this.drawLine(lx, ly, lx + nx * L, ly + ny * L, 0.33);
      this.scuffs++;
    }
    if (swept.length) this.emit({ type: 'dust' });
    return swept;
  }

  private drawLine(x0: number, y0: number, x1: number, y1: number, alpha: number) {
    const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
    const d = this.work.data;
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    for (let i = 0; i <= steps; i++) {
      const t = i / Math.max(1, steps);
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
      const o = (y * this.w + x) * 4;
      d[o] = d[o]! + (240 - d[o]!) * alpha;
      d[o + 1] = d[o + 1]! + (238 - d[o + 1]!) * alpha;
      d[o + 2] = d[o + 2]! + (232 - d[o + 2]!) * alpha;
      minx = Math.min(minx, x);
      miny = Math.min(miny, y);
      maxx = Math.max(maxx, x);
      maxy = Math.max(maxy, y);
    }
    if (minx <= maxx) this.refresh({ x: minx - 1, y: miny - 1, w: maxx - minx + 3, h: maxy - miny + 3 });
  }

  private healIdx: Uint32Array | null = null;

  /** Whether damage the pen is meant to treat still shows within `radius` of a point on the print. */
  damageUnder(local: Vec2, radius: number): boolean {
    const { w, h } = this;
    const m = this.prep.healMask;
    const truth = this.prep.truth.data;
    const dmg = this.prep.damaged.data;
    const work = this.work.data;
    const r = Math.max(2, radius);
    const [cx, cy] = local;
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y1 = Math.min(h - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
        const i = y * w + x;
        if (!m[i]) continue;
        const o = i * 4 + 1;
        const was = Math.abs(dmg[o]! - truth[o]!);
        if (was > 18 && Math.abs(work[o]! - truth[o]!) > was * 0.5) return true;
      }
    }
    return false;
  }

  /** Share of the fixed damage still showing (1 = untouched, 0 = all retouched). */
  healLeft(): number {
    const truth = this.prep.truth.data;
    const dmg = this.prep.damaged.data;
    if (!this.healIdx) {
      const idx: number[] = [];
      const m = this.prep.healMask;
      for (let i = 0; i < m.length; i++) {
        if (!m[i]) continue;
        const o = i * 4;
        if (Math.abs(dmg[o + 1]! - truth[o + 1]!) > 18) idx.push(i);
      }
      this.healIdx = Uint32Array.from(idx);
    }
    if (!this.healIdx.length) return 0;
    const work = this.work.data;
    let left = 0;
    for (const i of this.healIdx) {
      const o = i * 4 + 1;
      if (Math.abs(work[o]! - truth[o]!) > Math.abs(dmg[o]! - truth[o]!) * 0.5) left++;
    }
    return left / this.healIdx.length;
  }

  /** How much of a colour region's core has been tinted with its own swatch. */
  tintCoverage(region: number): number {
    const core = this.regionCore[region];
    if (!core) return 0;
    let n = 0;
    let covered = 0;
    for (let i = 0; i < core.length; i++) {
      if (!core[i]) continue;
      n++;
      if (this.tintAlpha[i]! >= 0.35 && this.tintIndex[i] === region) covered++;
    }
    return n ? covered / n : 0;
  }

  aliveDust(): number {
    return this.dust.filter((s) => s.alive).length;
  }

  /* ------------------------------------------------------------------ heal */

  setSource(local: Vec2) {
    this.record({ o: 'source', at: local });
    this.source = local;
    this.healOffset = null;
  }

  beginHeal(local: Vec2) {
    if (!this.source) return false;
    this.record({ o: 'heal0', at: local });
    this.touch('heal');
    this.healSnap = cloneImage(this.work);
    // the source keeps its distance from the pen across strokes, until a new source is picked
    this.healOffset ??= [this.source[0] - local[0], this.source[1] - local[1]];
    this.healLast = null;
    this.healCloned.clear();
    return true;
  }

  /** Clone-and-blend a soft dab from the sampled offset. Dust lying on the source is copied in. */
  healDab(local: Vec2, radius: number) {
    if (!this.healSnap || !this.healOffset) return;
    this.record({ o: 'heal', at: local, r: radius });
    const [ox, oy] = this.healOffset;
    this.healLast = local;
    const { w, h } = this;
    const src = this.healSnap.data;
    const dst = this.work.data;
    const r = Math.max(2, radius);
    const cx = local[0];
    const cy = local[1];
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y1 = Math.min(h - 1, Math.ceil(cy + r));
    const seam = this.prep.seamMask;
    const openSeam = seam && !this.isJoined();
    let ridge = false;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy) / r;
        if (d >= 1) continue;
        const sx = Math.round(x + ox);
        const sy = Math.round(y + oy);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
        const a = 0.85 * (1 - d * d) * (1 - d * d);
        const o = (y * w + x) * 4;
        const so = (sy * w + sx) * 4;
        if (openSeam && seam[y * w + x]) {
          // retouching across an open tear bridges the gap with medium: it dries as a ridge
          dst[o] = dst[o]! + (232 - dst[o]!) * 0.6;
          dst[o + 1] = dst[o + 1]! + (228 - dst[o + 1]!) * 0.6;
          dst[o + 2] = dst[o + 2]! + (220 - dst[o + 2]!) * 0.6;
          ridge = true;
          this.ridgePixels++;
          continue;
        }
        dst[o] = dst[o]! + (src[so]! - dst[o]!) * a;
        dst[o + 1] = dst[o + 1]! + (src[so + 1]! - dst[o + 1]!) * a;
        dst[o + 2] = dst[o + 2]! + (src[so + 2]! - dst[o + 2]!) * a;
      }
    }
    // Loose dust sitting on the source gets cloned into the emulsion.
    const bake: Speck[] = [];
    for (const s of this.dust) {
      if (!s.alive || this.healCloned.has(s.id)) continue;
      if (Math.hypot(s.x - (cx + ox), s.y - (cy + oy)) < r * 0.8) {
        this.healCloned.add(s.id);
        bake.push({ ...s, x: s.x - ox, y: s.y - oy });
      }
    }
    if (bake.length) {
      const c = makeCanvas(w, h);
      const x = ctx2d(c);
      x.putImageData(this.work, 0, 0);
      for (const s of bake) drawFleck(x, s, 0.85);
      this.work = x.getImageData(0, 0, w, h);
      this.bakedDust += bake.length;
      this.warnOnce('baked', 'Dust on your source was cloned into the print. Lift loose dust before retouching.');
    }
    if (ridge) this.warnOnce('ridge', 'You retouched across an open tear. The medium dried into a ridge along the seam.');
    this.refresh({ x: x0 - 2, y: y0 - 2, w: x1 - x0 + 5, h: y1 - y0 + 5 });
  }

  endHeal() {
    this.record({ o: 'heal1' });
    this.healSnap = null;
    // leave the source where the stroke carried it
    if (this.healLast && this.healOffset) this.source = [this.healLast[0] + this.healOffset[0], this.healLast[1] + this.healOffset[1]];
    this.healLast = null;
  }

  /** Where the clone source currently sits for a given destination (for the crosshair). */
  sourceFor(local: Vec2): Vec2 | null {
    if (!this.healOffset) return this.source;
    return [local[0] + this.healOffset[0], local[1] + this.healOffset[1]];
  }

  /* ------------------------------------------------------------------ tint */

  tintDab(local: Vec2, radius: number, region: number, erase: boolean) {
    this.record({ o: 'tint', at: local, r: radius, region, erase });
    this.touch('colorize');
    const { w, h } = this;
    const r = Math.max(2, radius);
    const [cx, cy] = local;
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y1 = Math.min(h - 1, Math.ceil(cy + r));
    const seam = this.prep.seamMask;
    const openSeam = seam && !this.isJoined();
    // Edge-aware brush: tint grips inside the object's edge and barely takes
    // outside it, so one loose pass is forgiven but scrubbing still spills.
    const grip = this.regionAllowed[region];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy) / r;
        if (d >= 1) continue;
        const i = y * w + x;
        const a = (1 - d * d) * 0.55 * (erase || !grip || grip[i] ? 1 : 0.3);
        if (erase) {
          this.tintAlpha[i] = Math.max(0, this.tintAlpha[i]! - a);
        } else {
          if (openSeam && seam[i]) continue;
          // weak outside strokes never steal a pixel already owned by another region
          if (this.tintIndex[i] !== region && this.tintAlpha[i]! > a) continue;
          this.tintIndex[i] = region;
          this.tintAlpha[i] = Math.min(1, this.tintAlpha[i]! + a);
        }
      }
    }
    this.refresh({ x: x0 - 1, y: y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3 });
  }

  setTintStrength(v: number) {
    this.record({ o: 'strength', v });
    this.tintStrength = v;
    this.refresh();
  }

  /* ------------------------------------------------------------------ global adjustments */

  setTone(p: ToneParams) {
    this.record({ o: 'tone', black: p.black, white: p.white, gamma: p.gamma });
    this.touch('tone');
    this.tone = p;
    this.refresh();
  }

  setCast(p: CastParams) {
    this.record({ o: 'cast', temp: p.temp, tint: p.tint });
    this.touch('cast');
    this.cast = p;
    this.refresh();
  }

  /** Bakes a step into the emulsion; returns nothing, scoring happens elsewhere. */
  commit(kind: StepKind) {
    this.record({ o: 'commit', kind });
    const d = this.work.data;
    if (kind === 'tone') {
      const lut = toneLut(this.tone);
      for (let i = 0; i < d.length; i += 4) {
        d[i] = lut[d[i]!]!;
        d[i + 1] = lut[d[i + 1]!]!;
        d[i + 2] = lut[d[i + 2]!]!;
      }
      this.bakedTone = { ...this.tone };
      this.tone = { ...IDENTITY_TONE };
    } else if (kind === 'cast') {
      const [gr, gg, gb] = castGains(this.cast);
      for (let i = 0; i < d.length; i += 4) {
        d[i] = d[i]! * gr;
        d[i + 1] = d[i + 1]! * gg;
        d[i + 2] = d[i + 2]! * gb;
      }
      this.bakedCast = { ...this.cast };
      this.cast = { ...IDENTITY_CAST };
    } else if (kind === 'colorize' && this.ed.colorize) {
      const sw = this.ed.colorize.regions.map((r) => hexToRgb(r.swatch));
      for (let i = 0; i < this.tintAlpha.length; i++) {
        const a = this.tintAlpha[i]!;
        if (a <= 0.001) continue;
        const o = i * 4;
        const [R, G, B] = this.tintPixel(d[o]!, d[o + 1]!, d[o + 2]!, sw[this.tintIndex[i]!]!, a);
        d[o] = R;
        d[o + 1] = G;
        d[o + 2] = B;
      }
      this.tintBaked = true;
    } else if (kind === 'tear' && this.pose && this.isJoined()) {
      this.pose = { a: 0, tx: 0, ty: 0 };
      this.pin = null;
      this.emit({ type: 'pose' });
    }
    this.proofed.push(kind);
    this.refresh();
  }

  /** Puts a step back to how it was when the player first touched it (before proofing). */
  resetStep(kind: StepKind) {
    if (kind === 'tone') this.setTone({ ...IDENTITY_TONE });
    else if (kind === 'cast') this.setCast({ ...IDENTITY_CAST });
    else if (kind === 'tear') this.resetPose();
    else if (kind === 'colorize') {
      this.record({ o: 'reset', kind });
      this.tintAlpha.fill(0);
      this.refresh();
    } else if (kind === 'heal') {
      this.record({ o: 'reset', kind });
      const snap = this.stepSnapshots.get('heal');
      if (snap) {
        this.work = cloneImage(snap);
        this.refresh();
      }
      this.source = null;
      this.healOffset = null;
    }
  }

  /* ------------------------------------------------------------------ export */

  /** Flat composite of the current print (fragments posed), for result cards and the feed. */
  renderFlat(source: ImageData = this.display, pose: Pose | null = this.pose, maxW = this.w): HTMLCanvasElement {
    const scale = Math.min(1, maxW / this.w);
    const c = makeCanvas(Math.round(this.w * scale), Math.round(this.h * scale));
    const x = ctx2d(c);
    const tmp = makeCanvas(this.w, this.h);
    ctx2d(tmp).putImageData(source, 0, 0);
    x.scale(scale, scale);
    if (!this.fragB || !pose) {
      x.drawImage(tmp, 0, 0);
      return c;
    }
    x.fillStyle = '#2c3d63';
    x.fillRect(0, 0, this.w, this.h);
    const path = (poly: Vec2[]) => {
      x.beginPath();
      poly.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py)));
      x.closePath();
    };
    const tearPath = this.prep.tearPath!;
    const fragA: Vec2[] = [[-this.w * 3, tearPath[0]![1]], ...tearPath, [-this.w * 3, tearPath[tearPath.length - 1]![1]]];
    x.save();
    path(fragA);
    x.clip();
    x.drawImage(tmp, 0, 0);
    x.restore();
    x.save();
    x.transform(Math.cos(pose.a), Math.sin(pose.a), -Math.sin(pose.a), Math.cos(pose.a), pose.tx, pose.ty);
    path(this.fragB);
    x.clip();
    x.drawImage(tmp, 0, 0);
    x.restore();
    return c;
  }
}

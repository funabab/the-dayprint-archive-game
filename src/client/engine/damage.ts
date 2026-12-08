import type { DustCluster, Edition, Vec2 } from '../../shared/types';
import { clamp, ctx2d, makeCanvas, rng, smoothPath, strokeMask } from './raster';

export const STRIP_LEVELS = [0.04, 0.18, 0.34, 0.5, 0.66, 0.82, 0.96];

export type Speck = {
  id: number;
  /** Image pixel position in the fragment's own (unmoved) coordinates. */
  x: number;
  y: number;
  size: number;
  rot: number;
  /** 0 = round fleck, 1 = fibre. */
  shape: 0 | 1;
  frag: 0 | 1;
  alive: boolean;
};

export type Prepared = {
  width: number;
  height: number;
  /** Height of the photographic area (excludes the control strip). */
  photoHeight: number;
  truth: ImageData;
  damaged: ImageData;
  dust: Speck[];
  /** Pixels the retouch pen is supposed to fix (scratches + fixed specks). */
  healMask: Uint8Array;
  /** Jagged cut line in image pixels (extends past the image edges), if torn. */
  tearPath: Vec2[] | null;
  seamMask: Uint8Array | null;
};

export const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });

/** The clean derivative plus the printed control strip, if the edition has one. */
export const buildTruth = (ed: Edition, img: HTMLImageElement): { truth: ImageData; photoHeight: number } => {
  const w = ed.image.width;
  const h = ed.image.height;
  const stripH = ed.controlStrip ? Math.round(h * 0.075) : 0;
  const c = makeCanvas(w, h + stripH);
  const x = ctx2d(c);
  x.drawImage(img, 0, 0, w, h);
  if (stripH) {
    x.fillStyle = 'rgb(246,244,238)';
    x.fillRect(0, h, w, stripH);
    const pad = Math.round(stripH * 0.18);
    const n = STRIP_LEVELS.length;
    const pw = (w - pad * (n + 1)) / n;
    STRIP_LEVELS.forEach((v, i) => {
      const g = Math.round(v * 255);
      x.fillStyle = `rgb(${g},${g},${g})`;
      x.fillRect(Math.round(pad + i * (pw + pad)), h + pad, Math.round(pw), stripH - pad * 2);
    });
  }
  const truth = x.getImageData(0, 0, w, h + stripH);
  if (ed.image.mono) {
    const d = truth.data;
    for (let i = 0; i < d.length; i += 4) {
      const l = Math.round(0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!);
      d[i] = d[i + 1] = d[i + 2] = l;
    }
  }
  return { truth, photoHeight: h };
};

const scatter = (clusters: DustCluster[], w: number, h: number, rand: () => number, startId: number) => {
  const out: Speck[] = [];
  let id = startId;
  for (const c of clusters) {
    for (let i = 0; i < c.count; i++) {
      // Box-Muller-ish spread, clipped to the cluster radius
      const ang = rand() * Math.PI * 2;
      const rad = Math.sqrt(rand()) * c.radius;
      const x = clamp(c.at[0] + Math.cos(ang) * rad, 0.01, 0.99) * w;
      const y = clamp(c.at[1] + Math.sin(ang) * rad, 0.01, 0.99) * h;
      const fibre = rand() < 0.18;
      out.push({
        id: id++,
        x,
        y,
        size: fibre ? 10 + rand() * 10 : 4 + rand() * 6,
        rot: rand() * Math.PI,
        shape: fibre ? 1 : 0,
        frag: 0,
        alive: true,
      });
    }
  }
  return out;
};

/** Draws a pale, slightly irregular fleck into a 2D context (used for fixed specks and baked dust). */
export const drawFleck = (x: CanvasRenderingContext2D, s: Pick<Speck, 'x' | 'y' | 'size' | 'rot' | 'shape'>, alpha = 0.92) => {
  x.save();
  x.translate(s.x, s.y);
  x.rotate(s.rot);
  x.fillStyle = `rgba(236,232,222,${alpha})`;
  x.strokeStyle = `rgba(236,232,222,${alpha})`;
  if (s.shape === 1) {
    x.lineWidth = 1.6;
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(-s.size / 2, 0);
    x.quadraticCurveTo(0, s.size * 0.35, s.size / 2, -s.size * 0.1);
    x.stroke();
  } else {
    x.beginPath();
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r = (s.size / 2) * (0.7 + 0.3 * Math.sin(i * 2.3 + s.rot * 5));
      if (i) x.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else x.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    x.closePath();
    x.fill();
  }
  x.restore();
};

/** Jagged tear line: smooth authored path plus seeded fibre jitter, in image pixels. */
const tearLine = (path: Vec2[], w: number, h: number, rand: () => number): Vec2[] => {
  const smooth = smoothPath(path, 18);
  return smooth.map(([x, y], i) => {
    const edge = i === 0 || i === smooth.length - 1;
    const jitter = edge ? 0 : (rand() - 0.5) * 0.009 + Math.sin(i * 1.7) * 0.0025;
    return [(x + jitter) * w, y * h] as Vec2;
  });
};

export const prepare = (ed: Edition, img: HTMLImageElement): Prepared => {
  const { truth, photoHeight } = buildTruth(ed, img);
  const w = truth.width;
  const h = truth.height;
  const dmg = ed.damage;
  const rand = rng(dmg.seed);
  const d = new Uint8ClampedArray(truth.data);

  const fade = () => {
    if (!dmg.fade) return;
    const { black, white, gamma } = dmg.fade;
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.round((black + (white - black) * Math.pow(v / 255, gamma)) * 255);
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]!]!;
      d[i + 1] = lut[d[i + 1]!]!;
      d[i + 2] = lut[d[i + 2]!]!;
    }
  };
  const cast = () => {
    if (!dmg.cast) return;
    const { r, g, b } = dmg.cast;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = d[i]! * r;
      d[i + 1] = d[i + 1]! * g;
      d[i + 2] = d[i + 2]! * b;
    }
  };
  // The two faults are laid down in the reverse of the order the work order treats them,
  // so working in that order undoes each one exactly. Out of order, a little colour stays behind.
  const kinds = ed.steps.map((st) => st.kind);
  const toneThenCast = kinds.includes('tone') && kinds.indexOf('cast') > kinds.indexOf('tone');
  if (toneThenCast) {
    cast();
    fade();
  } else {
    fade();
    cast();
  }

  const damaged = new ImageData(d, w, h);
  const healMask = new Uint8Array(w * h);

  // Emulsion damage: scratches and fixed specks, drawn as paper-pale marks.
  if (dmg.scratches?.length || dmg.fixedSpecks?.length) {
    const c = makeCanvas(w, h);
    const x = ctx2d(c);
    x.putImageData(damaged, 0, 0);
    for (const s of dmg.scratches ?? []) {
      const pts = smoothPath(s.points, 10);
      x.lineCap = 'round';
      x.lineJoin = 'round';
      for (let pass = 0; pass < 2; pass++) {
        x.strokeStyle = pass ? 'rgba(250,248,242,0.95)' : 'rgba(230,226,216,0.55)';
        x.lineWidth = pass ? s.width : s.width * 2.1;
        x.beginPath();
        pts.forEach(([px, py], i) => {
          const wob = (rand() - 0.5) * 0.6;
          if (i) x.lineTo(px * w + wob, py * photoHeight + wob);
          else x.moveTo(px * w, py * photoHeight);
        });
        x.stroke();
      }
      const m = strokeMask(
        pts.map(([px, py]) => [px, (py * photoHeight) / h] as Vec2),
        s.width * 2.4 + 3,
        w,
        h,
      );
      for (let i = 0; i < m.length; i++) if (m[i]) healMask[i] = 1;
    }
    const fixed = scatter(dmg.fixedSpecks ?? [], w, photoHeight, rand, 10_000);
    for (const s of fixed) {
      drawFleck(x, s);
      const r = Math.ceil(s.size * 0.75) + 2;
      for (let yy = -r; yy <= r; yy++)
        for (let xx = -r; xx <= r; xx++) {
          if (xx * xx + yy * yy > r * r) continue;
          const px = Math.round(s.x + xx);
          const py = Math.round(s.y + yy);
          if (px >= 0 && py >= 0 && px < w && py < h) healMask[py * w + px] = 1;
        }
    }
    damaged.data.set(x.getImageData(0, 0, w, h).data);
  }

  const dust = scatter(dmg.dust ?? [], w, photoHeight, rand, 0);

  let tearPath: Vec2[] | null = null;
  let seamMask: Uint8Array | null = null;
  if (dmg.tear) {
    tearPath = tearLine(
      dmg.tear.path.map(([px, py]) => [px, (py * photoHeight) / h] as Vec2),
      w,
      h,
      rand,
    );
    seamMask = strokeMask(
      tearPath.map(([px, py]) => [px / w, py / h] as Vec2),
      9,
      w,
      h,
    );
  }

  return { width: w, height: h, photoHeight, truth, damaged, dust, healMask, tearPath, seamMask };
};

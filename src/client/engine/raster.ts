import type { Vec2 } from '../../shared/types';

/** Deterministic PRNG (mulberry32) so every player gets the same damage. */
export const rng = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export const makeCanvas = (w: number, h: number): HTMLCanvasElement => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

export const ctx2d = (c: HTMLCanvasElement) => {
  const x = c.getContext('2d', { willReadFrequently: true });
  if (!x) throw new Error('2D canvas unavailable');
  return x;
};

export const cloneImage = (img: ImageData) => new ImageData(new Uint8ClampedArray(img.data), img.width, img.height);

/** Rasterises a polygon (normalized coords) into a 0/1 mask, optionally grown (+) or shrunk (−) by `grow` pixels. */
export const polygonMask = (poly: Vec2[], w: number, h: number, grow = 0): Uint8Array => {
  const c = makeCanvas(w, h);
  const x = ctx2d(c);
  x.fillStyle = '#fff';
  x.strokeStyle = '#fff';
  x.lineJoin = 'round';
  x.beginPath();
  poly.forEach(([px, py], i) => (i ? x.lineTo(px * w, py * h) : x.moveTo(px * w, py * h)));
  x.closePath();
  x.fill();
  if (grow > 0) {
    x.lineWidth = grow * 2;
    x.stroke();
  } else if (grow < 0) {
    x.globalCompositeOperation = 'destination-out';
    x.lineWidth = -grow * 2;
    x.stroke();
  }
  const d = x.getImageData(0, 0, w, h).data;
  const m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3]! > 127 ? 1 : 0;
  return m;
};

/** Grows a binary mask by r pixels (square kernel, separable). */
export const dilate = (mask: Uint8Array, w: number, h: number, r: number): Uint8Array => {
  if (r <= 0) return mask.slice();
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let last = -1e9;
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) last = x;
      if (x - last <= r) tmp[y * w + x] = 1;
    }
    last = 1e9;
    for (let x = w - 1; x >= 0; x--) {
      if (mask[y * w + x]) last = x;
      if (last - x <= r) tmp[y * w + x] = 1;
    }
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9;
    for (let y = 0; y < h; y++) {
      if (tmp[y * w + x]) last = y;
      if (y - last <= r) out[y * w + x] = 1;
    }
    last = 1e9;
    for (let y = h - 1; y >= 0; y--) {
      if (tmp[y * w + x]) last = y;
      if (last - y <= r) out[y * w + x] = 1;
    }
  }
  return out;
};

/** Draws a polyline (normalized) into a mask with the given width in pixels. */
export const strokeMask = (points: Vec2[], width: number, w: number, h: number): Uint8Array => {
  const c = makeCanvas(w, h);
  const x = ctx2d(c);
  x.strokeStyle = '#fff';
  x.lineCap = 'round';
  x.lineJoin = 'round';
  x.lineWidth = width;
  x.beginPath();
  points.forEach(([px, py], i) => (i ? x.lineTo(px * w, py * h) : x.moveTo(px * w, py * h)));
  x.stroke();
  const d = x.getImageData(0, 0, w, h).data;
  const m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3]! > 90 ? 1 : 0;
  return m;
};

/** Smooth Catmull-Rom resampling of a polyline, normalized coords. */
export const smoothPath = (pts: Vec2[], perSegment = 8): Vec2[] => {
  if (pts.length < 3) return pts;
  const out: Vec2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    for (let s = 0; s < perSegment; s++) {
      const t = s / perSegment;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]!);
  return out;
};

export const rgbToHsl = (r: number, g: number, b: number): [number, number, number] => {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
};

export const hexToRgb = (hex: string): [number, number, number] => {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
};

export const hueInRange = (h: number, [a, b]: [number, number], tol = 0) => {
  const lo = (a - tol + 360) % 360;
  const hi = (b + tol + 360) % 360;
  return lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi;
};

export const pointInPolygon = (p: Vec2, poly: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

import type { StepKind, StepResult } from '../../shared/types';
import { clamp, dilate, hueInRange, luma, rgbToHsl } from './raster';
import { castGains, IDENTITY_CAST, IDENTITY_TONE, type Workbench } from './workbench';

export type Verdict = StepResult & { quality: number; detail?: string };

const starsFor = (q: number, t: [number, number, number]) => (q >= t[0] ? 3 : q >= t[1] ? 2 : q >= t[2] ? 1 : 0);

/* ------------------------------------------------------------------ tear */

export const scoreTear = (b: Workbench): Verdict => {
  const tear = b.ed.damage.tear!;
  const e = b.landmarkErrors();
  const ang = Math.abs(((b.pose?.a ?? 0) * 180) / Math.PI);
  const worst = Math.max(...e);
  let stars = 0;
  if (worst <= 0.012 && ang <= 2.5) stars = 3;
  else if (worst <= 0.022 && ang <= 4.5) stars = 2;
  else if (worst <= 0.045 && ang <= 9) stars = 1;
  const [l0, l1] = tear.landmarks;
  const ok = e.map((v) => v <= 0.012);
  let note: string;
  if (stars === 3) note = `Both ${l0.label} and ${l1.label} run straight across the seam.`;
  else if (ok[0] && !ok[1]) note = `${cap(l0.label)} meets, but ${l1.label} steps sideways. Pin the first and swing the piece.`;
  else if (ok[1] && !ok[0]) note = `${cap(l1.label)} meets, but ${l0.label} is off. Pin the first and swing the piece.`;
  else if (ang > 4.5) note = `The piece is still rotated by ${ang.toFixed(1)}°.`;
  else note = `Close: the seam is off by about ${Math.round(worst * b.w)} px.`;
  return { kind: 'tear', stars, note, quality: clamp(1 - worst / 0.06) };
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ------------------------------------------------------------------ dust */

export const scoreDust = (b: Workbench): Verdict => {
  const total = b.dust.length || 1;
  const left = b.aliveDust();
  const f = 1 - left / total;
  let stars = starsFor(f, [0.97, 0.85, 0.6]);
  let note =
    left === 0 ? 'Every loose fleck is off the print.' : `${left} loose fleck${left === 1 ? '' : 's'} still on the surface.`;
  if (b.brushUsed && b.scuffs > 0) {
    stars = Math.max(0, stars - 1);
    note += ` The soft brush left ${b.scuffs} hairline scuff${b.scuffs === 1 ? '' : 's'} in the emulsion.`;
  }
  return { kind: 'dust', stars, note, quality: f };
};

/* ------------------------------------------------------------------ heal */

/** Least-squares fit L_img ≈ a·L_truth + b over a mask; neutralises global tone differences. */
const fitLuma = (img: ImageData, truth: ImageData, mask: Uint8Array) => {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  const d = img.data;
  const t = truth.data;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const o = i * 4;
    const x = luma(t[o]!, t[o + 1]!, t[o + 2]!);
    const y = luma(d[o]!, d[o + 1]!, d[o + 2]!);
    n++;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const den = n * sxx - sx * sx;
  const a = den > 1e-6 ? (n * sxy - sx * sy) / den : 1;
  const c = n ? (sy - a * sx) / n : 0;
  return (x: number) => a * x + c;
};

const residual = (img: ImageData, truth: ImageData, fit: (x: number) => number, i: number) => {
  const o = i * 4;
  const d = img.data;
  const t = truth.data;
  return Math.abs(luma(d[o]!, d[o + 1]!, d[o + 2]!) - fit(luma(t[o]!, t[o + 1]!, t[o + 2]!)));
};

export const scoreHeal = (b: Workbench, before: ImageData | null = null): Verdict => {
  const { w, h } = b;
  const H = dilate(b.prep.healMask, w, h, 2);
  const near = dilate(H, w, h, 5);
  const ringOuter = dilate(H, w, h, 20);
  const ring = new Uint8Array(w * h);
  for (let i = 0; i < ring.length; i++) ring[i] = ringOuter[i] && !near[i] ? 1 : 0;
  if (b.prep.seamMask) for (let i = 0; i < ring.length; i++) if (b.prep.seamMask[i]) ring[i] = 0;

  const truth = b.prep.truth;
  const fitD = fitLuma(b.prep.damaged, truth, ring);
  const fitW = fitLuma(b.work, truth, ring);
  let n = 0;
  let eD = 0;
  let eW = 0;
  for (let i = 0; i < H.length; i++) {
    if (!H[i]) continue;
    n++;
    eD += residual(b.prep.damaged, truth, fitD, i);
    eW += residual(b.work, truth, fitW, i);
  }
  if (!n || eD < 1e-3) return { kind: 'heal', stars: 3, note: 'Nothing to retouch.', quality: 1 };
  const qIn = 1 - eW / eD;

  // Collateral: anything that got worse outside the damage (clone smears, baked dust, ridges).
  const ref = before ?? b.prep.damaged;
  const fitR = fitLuma(ref, truth, ring);
  let spill = 0;
  for (let i = 0; i < H.length; i++) {
    if (near[i]) continue;
    const o = i * 4;
    const dw = b.work.data;
    const dr = ref.data;
    if (Math.abs(dw[o]! - dr[o]!) + Math.abs(dw[o + 1]! - dr[o + 1]!) + Math.abs(dw[o + 2]! - dr[o + 2]!) < 12) continue;
    spill += Math.max(0, residual(b.work, truth, fitW, i) - residual(ref, truth, fitR, i));
  }
  const spillNorm = spill / eD;
  const q = qIn - spillNorm * 0.6;
  const stars = starsFor(q, [0.78, 0.58, 0.33]);
  let note: string;
  if (qIn < 0.35) note = 'Most of the scratch is still visible.';
  else if (spillNorm > 0.25) note = 'The damage is covered, but the patch smeared texture around it.';
  else if (stars === 3) note = 'The retouch is invisible at print size.';
  else note = 'The scratch is fainter, but the patch texture doesn’t quite match.';
  if (b.bakedDust) note += ` ${b.bakedDust} dust fleck${b.bakedDust === 1 ? ' was' : 's were'} cloned into the print.`;
  if (b.ridgePixels > 30) note += ' A ridge runs along the seam where you retouched an open tear.';
  return { kind: 'heal', stars, note, quality: clamp(q) };
};

/* ------------------------------------------------------------------ tone */

const lumaHistogram = (b: Workbench) => {
  const hist = new Float32Array(256);
  const d = b.prep.truth.data;
  const n = b.w * b.prep.photoHeight;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    hist[Math.round(luma(d[o]!, d[o + 1]!, d[o + 2]!))]! += 1;
  }
  for (let i = 0; i < 256; i++) hist[i]! /= n;
  return hist;
};

/**
 * Tone read off the print itself: how close the grey patches are to the archive original's,
 * against how far off they were on arrival. A small overall brightness difference is allowed,
 * because a colour cast that is still on the print (or was just taken off) shifts it.
 * Null when the print has no control strip.
 */
const toneFromPatches = (b: Workbench): Verdict | null => {
  const lum = (p: [number, number, number]) => luma(p[0], p[1], p[2]);
  const now = stripPatches(b, b.display.data).map(lum);
  const was = stripPatches(b, b.prep.damaged.data).map(lum);
  const want = stripPatches(b, b.prep.truth.data).map(lum);
  if (!now.length || now.length !== want.length || was.length !== want.length) return null;
  const off = (a: number[]) => {
    let best = Infinity;
    for (let k = 0.88; k <= 1.1201; k += 0.02) best = Math.min(best, a.reduce((sum, v, i) => sum + Math.abs(v - k * want[i]!), 0));
    return best;
  };
  const e0 = off(was);
  if (e0 < 1) return null;
  // detail lost at either end, counted on the photograph against the original
  const d = b.display.data;
  const t = b.prep.truth.data;
  const end = b.w * b.prep.photoHeight * 4;
  let hi = 0;
  let lo = 0;
  let n = 0;
  for (let i = 0; i < end; i += 16) {
    const l = luma(d[i]!, d[i + 1]!, d[i + 2]!);
    const lt = luma(t[i]!, t[i + 1]!, t[i + 2]!);
    if (l >= 254 && lt < 240) hi++;
    if (l <= 1 && lt > 14) lo++;
    n++;
  }
  const clipHi = hi / Math.max(1, n);
  const clipLo = lo / Math.max(1, n);
  const q = 1 - off(now) / e0 - (clipHi + clipLo) * 2;
  let stars = starsFor(q, [0.84, 0.64, 0.38]);
  const bright = b.ed.details?.[0]?.label ?? 'the highlights';
  let note: string;
  if (clipHi > 0.015) {
    stars = Math.min(stars, 1);
    note = `Highlights clipped: ${bright.toLowerCase()} merged into flat white.`;
  } else if (clipLo > 0.02) {
    stars = Math.min(stars, 1);
    note = 'Shadows crushed: detail in the dark areas went solid black.';
  } else if (q < 0.38) note = 'The print is still flat and grey. Open up the range.';
  else if (stars === 3) note = 'Full range restored without losing either detail.';
  else note = 'Better, but the range is not fully open yet.';
  return { kind: 'tone', stars, note, quality: clamp(q) };
};

/** Graded on the print as it looks; a print without a control strip falls back to the recipe. */
export const scoreTone = (b: Workbench): Verdict => toneFromPatches(b) ?? toneFromRecipe(b);

const toneFromRecipe = (b: Workbench): Verdict => {
  const fade = b.ed.damage.fade ?? { black: 0, white: 1, gamma: 1 };
  const p = b.bakedTone ?? b.tone ?? IDENTITY_TONE;
  const hist = lumaHistogram(b);
  const fd = (x: number) => fade.black + (fade.white - fade.black) * Math.pow(x, fade.gamma);
  const fp = (x: number) => Math.pow(clamp((x - p.black) / Math.max(0.01, p.white - p.black)), 1 / p.gamma);
  let e = 0;
  let e0 = 0;
  let clipHi = 0;
  let clipLo = 0;
  for (let v = 0; v < 256; v++) {
    const wgt = hist[v]!;
    if (!wgt) continue;
    const x = v / 255;
    const y = fp(fd(x));
    e += wgt * Math.abs(y - x);
    e0 += wgt * Math.abs(fd(x) - x);
    if (x > 0.04 && x < 0.97 && y >= 0.997) clipHi += wgt;
    if (x > 0.05 && x < 0.96 && y <= 0.003) clipLo += wgt;
  }
  if (e0 < 1e-4) return { kind: 'tone', stars: 3, note: 'The tonal range was already intact.', quality: 1 };
  const q = 1 - (e + (clipHi + clipLo) * 0.35) / e0;
  const stars = starsFor(q, [0.84, 0.64, 0.38]);
  const bright = b.ed.details?.[0]?.label ?? 'the highlights';
  let note: string;
  if (clipHi > 0.015) note = `Highlights clipped: ${bright.toLowerCase()} merged into flat white.`;
  else if (clipLo > 0.02) note = 'Shadows crushed: detail in the dark areas went solid black.';
  else if (q < 0.38) note = 'The print is still flat and grey. Open up the range.';
  else if (stars === 3) note = 'Full range restored without losing either detail.';
  else note = 'Better, but the range is not fully open yet.';
  return { kind: 'tone', stars, note, quality: clamp(q) };
};

/* ------------------------------------------------------------------ cast */

/** Mean colour of each grey patch on the printed control strip, or none if the print has no strip. */
export const stripPatches = (b: Workbench, data: Uint8ClampedArray): [number, number, number][] => {
  const stripH = b.h - b.prep.photoHeight;
  if (stripH <= 0) return [];
  const pad = Math.round(stripH * 0.18);
  const n = 7;
  const pw = (b.w - pad * (n + 1)) / n;
  const y0 = b.prep.photoHeight + pad + 2;
  const y1 = b.h - pad - 2;
  const out: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const x0 = Math.round(pad + i * (pw + pad) + pw * 0.2);
    const x1 = Math.round(x0 + pw * 0.6);
    let r = 0;
    let g = 0;
    let bl = 0;
    let c = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const o = (y * b.w + x) * 4;
        r += data[o]!;
        g += data[o + 1]!;
        bl += data[o + 2]!;
        c++;
      }
    if (c) out.push([r / c, g / c, bl / c]);
  }
  return out;
};

/**
 * How far the grey patches are from grey: their average colour with brightness divided out
 * (1,1,1 is neutral). Brighter patches count for more; clipped and near-black ones are left out.
 */
const patchCast = (patches: [number, number, number][]): [number, number, number] | null => {
  const sum = [0, 0, 0];
  let wgt = 0;
  for (const [r, g, bl] of patches) {
    const m = (r + g + bl) / 3;
    if (m < 16 || Math.max(r, g, bl) > 250) continue;
    sum[0]! += r;
    sum[1]! += g;
    sum[2]! += bl;
    wgt += m;
  }
  return wgt ? [sum[0]! / wgt, sum[1]! / wgt, sum[2]! / wgt] : null;
};

export const scoreCast = (b: Workbench): Verdict => {
  const cast = b.ed.damage.cast ?? { r: 1, g: 1, b: 1 };
  const p = b.bakedCast ?? b.cast ?? IDENTITY_CAST;
  const gp = castGains(p);
  const norm = (v: [number, number, number]) => {
    const m = (v[0] + v[1] + v[2]) / 3;
    return v.map((x) => x / m) as [number, number, number];
  };
  const err = (v: number[]) => Math.hypot(v[0]! - 1, v[1]! - 1, v[2]! - 1);
  // Graded on the patches as they now look on the print, the same ones the player reads.
  // A print without a strip falls back to the recipe.
  const seen = patchCast(stripPatches(b, b.display.data));
  const start = patchCast(stripPatches(b, b.prep.damaged.data));
  const d = start ?? norm([cast.r, cast.g, cast.b]);
  const c = seen && start ? seen : norm([d[0] * gp[0], d[1] * gp[1], d[2] * gp[2]]);
  const e0 = err(d);
  if (e0 < 1e-4) return { kind: 'cast', stars: 3, note: 'There was no cast to correct.', quality: 1 };
  const q = 1 - err(c) / e0;
  const stars = starsFor(q, [0.86, 0.66, 0.4]);
  const warm = c[0] - c[2];
  const green = c[1] - (c[0] + c[2]) / 2;
  const parts: string[] = [];
  if (warm > 0.035) parts.push('still warm');
  if (warm < -0.035) parts.push('now too cool');
  if (green > 0.03) parts.push('leaning green');
  if (green < -0.03) parts.push('leaning magenta');
  const note =
    stars === 3
      ? 'The control patches read neutral grey.'
      : parts.length
        ? `The neutral patches are ${parts.join(' and ')}.`
        : 'Nearly neutral.';
  return { kind: 'cast', stars, note, quality: clamp(q), detail: String(Math.round(err(c) * 100)) };
};

/* ------------------------------------------------------------------ colourize */

export const scoreColorize = (b: Workbench, source: ImageData = b.tintBaked ? b.work : b.display): Verdict => {
  const regions = b.ed.colorize?.regions ?? [];
  const allowed = new Uint8Array(b.w * b.h);
  b.regionAllowed.forEach((m) => {
    for (let i = 0; i < m.length; i++) if (m[i]) allowed[i] = 1;
  });
  const d = source.data;
  let qSum = 0;
  let coreTotal = 0;
  let worstHue = '';
  let worstCov = '';
  let worstHueQ = 1;
  let worstCovQ = 1;
  regions.forEach((r, ri) => {
    const core = b.regionCore[ri]!;
    let n = 0;
    let covered = 0;
    let hueOk = 0;
    for (let i = 0; i < core.length; i++) {
      if (!core[i]) continue;
      n++;
      if (b.tintAlpha[i]! < 0.35 || b.tintIndex[i] !== ri) continue;
      covered++;
      const o = i * 4;
      const [hh, ss] = rgbToHsl(d[o]!, d[o + 1]!, d[o + 2]!);
      if (ss > 0.03 && hueInRange(hh, r.hue, 12)) hueOk++;
    }
    coreTotal += n;
    const cov = n ? covered / n : 1;
    const hq = covered ? hueOk / covered : 1;
    if (hq < worstHueQ) {
      worstHueQ = hq;
      worstHue = r.label;
    }
    if (cov < worstCovQ) {
      worstCovQ = cov;
      worstCov = r.label;
    }
    qSum += Math.min(1, cov / 0.85) * hq;
  });
  let spill = 0;
  let unknownHit = 0;
  for (let i = 0; i < b.tintAlpha.length; i++) {
    if (b.tintAlpha[i]! < 0.25) continue;
    if (b.unknownMask?.[i]) unknownHit++;
    else if (!allowed[i]) spill++;
  }
  const spillQ = (spill + unknownHit * 1.5) / Math.max(1, coreTotal);
  const heavy = b.tintStrength > 0.82 ? 0.2 : 0;
  const q = qSum / Math.max(1, regions.length) - spillQ * 2 - heavy;
  const stars = starsFor(q, [0.74, 0.54, 0.3]);
  let note: string;
  if (worstHueQ < 0.6) note = `The ${worstHue.toLowerCase()} drifted off the evidence colour.`;
  else if (unknownHit > coreTotal * 0.02) note = 'Tint crept into areas with no colour record.';
  else if (spill > coreTotal * 0.04) note = 'Tint spilled past the object edges.';
  else if (worstCovQ < 0.7) note = `The ${worstCov.toLowerCase()} is only partly tinted.`;
  else if (heavy) note = 'The tint is so heavy it flattens the folds underneath.';
  else note = 'Every tinted object matches its record, and nothing else was touched.';
  return { kind: 'colorize', stars, note, quality: clamp(q) };
};

export const scoreStep = (b: Workbench, kind: StepKind, before: ImageData | null = null): Verdict => {
  switch (kind) {
    case 'tear':
      return scoreTear(b);
    case 'dust':
      return scoreDust(b);
    case 'heal':
      return scoreHeal(b, before);
    case 'tone':
      return scoreTone(b);
    case 'cast':
      return scoreCast(b);
    case 'colorize':
      return scoreColorize(b);
  }
};

/** Average stars rounded to one decimal. */
export const gradeOf = (steps: StepResult[]) =>
  steps.length ? Math.round((steps.reduce((a, s) => a + s.stars, 0) / steps.length) * 10) / 10 : 0;

export const gradeLabel = (g: number) =>
  g >= 2.75 ? 'Museum grade' : g >= 2 ? 'Exhibition print' : g >= 1 ? 'Reading-room copy' : 'Back to the drawer';

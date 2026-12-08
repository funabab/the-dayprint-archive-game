import { CATALOG, findEntry, formatFullDate, leadFault } from '../shared/editions';
import type { StepKind, Vec2 } from '../shared/types';
import { drawFleck, loadImage, prepare, type Prepared } from './engine/damage';
import { gradeLabel } from './engine/score';
import { ctx2d, makeCanvas } from './engine/raster';
import { api, expand, loadEdition, onReddit } from './platform';

const $ = (id: string) => document.getElementById(id)!;

/** How a poster looks follows the print's main fault. */
const POSTER: Record<StepKind, { style: 'tear' | 'cast' | 'colorize' | 'tone' | 'plain'; head: string }> = {
  tear: { style: 'tear', head: 'Put this photo back together.' },
  colorize: { style: 'colorize', head: 'What colour was it, really?' },
  cast: { style: 'cast', head: 'Can you bring back the true colour?' },
  tone: { style: 'tone', head: 'Can you pull this one out of the fade?' },
  heal: { style: 'plain', head: 'Can you erase the scratches?' },
  dust: { style: 'plain', head: 'Dust off a piece of history.' },
};

const shortDay = (md: string) => new Date(`2024-${md}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The photograph alone (no control strip), damaged or clean, with its loose dust. */
const photo = (prep: Prepared, data: ImageData, dust: boolean) => {
  const full = makeCanvas(prep.width, prep.height);
  const x = ctx2d(full);
  x.putImageData(data, 0, 0);
  if (dust)
    for (const s of prep.dust) {
      x.fillStyle = 'rgba(0,0,0,0.35)';
      drawFleck(x, { ...s, x: s.x + 2, y: s.y + 2 }, 0.35);
      drawFleck(x, s, 0.95);
    }
  const c = makeCanvas(prep.width, prep.photoHeight);
  ctx2d(c).drawImage(full, 0, 0);
  return c;
};

/** Two torn pieces lying apart, each with its own paper border and shadow. */
const drawTorn = (out: HTMLCanvasElement, src: HTMLCanvasElement, tear: Vec2[], shadow: string) => {
  const w = src.width;
  const h = src.height;
  const m = Math.round(w * 0.035);
  const pad = Math.round(w * 0.09);
  out.width = w + m * 2 + pad * 2;
  out.height = h + m * 2 + pad * 2;
  const x = ctx2d(out);
  const path = tear.map((p) => [...p] as Vec2);
  path[0] = [path[0]![0], -m];
  path[path.length - 1] = [path[path.length - 1]![0], h + m];
  const pieces: { poly: Vec2[]; dx: number; dy: number; rot: number }[] = [
    { poly: [[-m, -m], ...path, [-m, h + m]], dx: -w * 0.03, dy: w * 0.012, rot: -0.035 },
    { poly: [path[0]!, [w + m, -m], [w + m, h + m], ...[...path].reverse()], dx: w * 0.035, dy: -w * 0.01, rot: 0.05 },
  ];
  for (const p of pieces) {
    const cx = p.poly.reduce((a, q) => a + q[0], 0) / p.poly.length;
    const cy = p.poly.reduce((a, q) => a + q[1], 0) / p.poly.length;
    const trace = () => {
      x.beginPath();
      p.poly.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py)));
      x.closePath();
    };
    x.save();
    x.translate(pad + m + cx + p.dx, pad + m + cy + p.dy);
    x.rotate(p.rot);
    x.translate(-cx, -cy);
    x.save();
    x.shadowColor = shadow;
    x.shadowOffsetX = w * 0.012;
    x.shadowOffsetY = w * 0.018;
    x.shadowBlur = w * 0.012;
    trace();
    x.fillStyle = '#fbf7ec';
    x.fill();
    x.restore();
    trace();
    x.clip();
    x.drawImage(src, 0, 0);
    x.restore();
  }
};

/** Mostly as it arrived, with a strip down the left showing how it should look. */
const drawSplit = (out: HTMLCanvasElement, damaged: HTMLCanvasElement, clean: HTMLCanvasElement) => {
  out.width = damaged.width;
  out.height = damaged.height;
  const x = ctx2d(out);
  x.drawImage(damaged, 0, 0);
  const cut = Math.round(out.width * 0.3);
  x.drawImage(clean, 0, 0, cut, out.height, 0, 0, cut, out.height);
  x.fillStyle = '#fff';
  x.fillRect(cut - 2, 0, Math.max(3, Math.round(out.width * 0.005)), out.height);
};

const boot = async () => {
  const init = await api.init();
  const entry = findEntry(init.editionId) ?? CATALOG[0]!;
  const ed = await loadEdition(entry.id);
  const card = $('card');
  const poster = POSTER[leadFault(entry.steps)];
  card.dataset.style = poster.style;
  // the year and the subject stay hidden until the player has filed the print
  const filed = init.result;
  // the record comes from the server, and only once this player has filed the print
  const record = filed ? init.record : null;
  $('date').textContent = record ? formatFullDate(ed.day, record.year) : `${shortDay(ed.day)} · year unknown`;
  $('head').textContent = record ? record.title : poster.head;
  const go = $('go') as HTMLButtonElement;
  if (filed) go.textContent = 'Result';
  else if (init.draft) go.textContent = 'Resume';
  const streak = $('streak');
  if (filed) {
    streak.hidden = false;
    streak.textContent = `${gradeLabel(filed.grade)} · ${filed.grade.toFixed(1)}★`;
  } else if (init.streak.current > 0) {
    streak.hidden = false;
    streak.textContent = `${init.streak.current}-day streak`;
  }
  card.addEventListener('click', (e) => expand(e, 'game'));

  // The working copy, damaged by the same recipe the bench uses.
  const img = await loadImage(ed.image.src);
  const prep = prepare(ed, img);
  const damaged = photo(prep, prep.damaged, true);
  const canvas = $('preview') as HTMLCanvasElement;
  if (poster.style === 'tear' && prep.tearPath) {
    drawTorn(canvas, damaged, prep.tearPath, getComputedStyle(card).getPropertyValue('--paper-shadow').trim() || 'rgba(0,0,0,0.3)');
  } else if (poster.style === 'cast' || poster.style === 'tone') {
    drawSplit(canvas, damaged, photo(prep, prep.truth, false));
  } else {
    canvas.width = damaged.width;
    canvas.height = damaged.height;
    ctx2d(canvas).drawImage(damaged, 0, 0);
  }
  if (poster.style === 'colorize' && ed.colorize) {
    const sw = $('swatches');
    sw.hidden = false;
    for (const r of ed.colorize.regions) {
      const dot = document.createElement('i');
      dot.style.background = r.swatch;
      sw.append(dot);
    }
    if (ed.colorize.unknown.length) {
      const dot = document.createElement('i');
      dot.className = 'unknown';
      sw.append(dot);
    }
  }
  // fit the picture to the stage; a lone print leaves room for its border, tilt and shadow
  const room = poster.style === 'plain' || poster.style === 'colorize' ? 0.84 : poster.style === 'tear' ? 1 : 0.97;
  const fit = () => {
    const st = $('stage');
    const k = Math.min((st.clientWidth * room) / canvas.width, (st.clientHeight * room) / canvas.height);
    canvas.style.width = `${Math.floor(canvas.width * k)}px`;
    canvas.style.height = `${Math.floor(canvas.height * k)}px`;
  };
  fit();
  new ResizeObserver(fit).observe($('stage'));
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Damaged working copy: ${ed.alt}`);
  card.classList.add('ready');

  // warm the cache for the bench while the poster is on screen
  if (onReddit()) {
    const link = document.createElement('link');
    link.rel = 'prefetch';
    link.href = new URL('game.js', location.href).href;
    document.head.append(link);
  }
};

void boot();

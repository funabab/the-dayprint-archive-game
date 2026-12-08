import { EDITIONS, findEdition, formatEventDate, formatMonthDay, UNIDENTIFIED } from '../shared/editions';
import { drawFleck, loadImage } from './engine/damage';
import { gradeLabel } from './engine/score';
import { ctx2d } from './engine/raster';
import { Workbench } from './engine/workbench';
import { api, expand } from './platform';

const $ = (id: string) => document.getElementById(id)!;

const boot = async () => {
  const init = await api.init();
  const ed = findEdition(init.editionId) ?? EDITIONS[0]!;
  // the year and the subject stay hidden until the player has filed the print
  const known = !!init.result;
  $('date').textContent = known ? formatEventDate(ed.eventDate) : `${formatMonthDay(ed.eventDate)}, year unknown`;
  $('origin').textContent = ed.origin;
  $('accno').textContent = ed.eventDate.slice(5).replace('-', '');
  $('dispatch').textContent = known ? ed.title : UNIDENTIFIED;
  $('invite').textContent = ed.invitation;

  const go = $('go') as HTMLButtonElement;
  if (init.result) {
    go.textContent = 'View record';
    $('invite').textContent = `Filed: ${gradeLabel(init.result.grade)} · ${init.result.grade.toFixed(1)}★`;
  }
  if (init.streak.current > 0) {
    const s = $('streak');
    s.hidden = false;
    s.textContent = `${init.streak.current}-day streak`;
  }
  const open = (e: MouseEvent) => expand(e, 'game');
  go.addEventListener('click', open);
  $('stage').addEventListener('click', open);

  // Damaged working copy, generated from the same recipe the bench uses.
  const img = await loadImage(ed.image.src);
  const wb = new Workbench(ed, img);
  const flat = wb.renderFlat(wb.prep.damaged, wb.startPose, 720);
  const scale = flat.width / wb.w;
  const x = ctx2d(flat);
  x.save();
  x.scale(scale, scale);
  for (const s of wb.dust) {
    const [sx, sy] = wb.speckWorld(s);
    x.fillStyle = 'rgba(0,0,0,0.35)';
    drawFleck(x, { ...s, x: sx + 2, y: sy + 2 }, 0.35);
    drawFleck(x, { ...s, x: sx, y: sy }, 0.95);
  }
  x.restore();
  const canvas = $('preview') as HTMLCanvasElement;
  canvas.width = flat.width;
  canvas.height = flat.height;
  ctx2d(canvas).drawImage(flat, 0, 0);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `Damaged working copy: ${ed.reveal.alt}`);
  $('card').classList.add('ready');
};

void boot();

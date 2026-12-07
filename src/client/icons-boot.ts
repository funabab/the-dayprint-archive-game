import { ICONS } from './ui/dom';

const set = (id: string, svg: string) => {
  const el = document.getElementById(id);
  if (el && !el.innerHTML) el.innerHTML = svg;
};

set('btn-help', ICONS.help);
set('btn-archive', ICONS.drawer);
set('btn-flip', ICONS.flip);
set('btn-zoom', ICONS.zoomIn);
set('btn-fit', ICONS.fit);
set('btn-list', ICONS.list);

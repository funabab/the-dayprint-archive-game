// Contact sheet for checking pictures by eye: shows the prints listed in cache/sheet.json.
(async () => {
  const ids = await (await fetch('/@fs/Users/funabab/Documents/Projects/Web/Projects/the-dayprint-archive-game/tools/editions/cache/sheet.json?' + Date.now())).json();
  const cols = ids.length > 12 ? 5 : 4;
  document.documentElement.innerHTML = '<body style="margin:0;background:#222;display:grid;grid-template-columns:repeat(' + cols + ',1fr);gap:4px;height:100vh">' + ids.map((i) => `<div style="position:relative;min-height:0"><img src="/${i.src}?${Date.now()}" style="width:100%;height:100%;object-fit:contain"><b style="position:absolute;left:2px;top:2px;background:#000;color:#fff;font:12px sans-serif">${i.label}</b></div>`).join('') + '</body>';
  await Promise.all([...document.images].map((i) => i.decode().catch(() => 0)));
  return ids.length;
})()

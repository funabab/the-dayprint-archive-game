"""Writes review/index.html: every print with its picture, text, source and rights, for checking by eye."""
import json, glob, os, html
MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
NAMES = {'tear': 'Torn', 'dust': 'Dust', 'heal': 'Scratches', 'tone': 'Faded', 'cast': 'Colour cast', 'colorize': 'Colour study'}
eds = [json.load(open(p)) for p in glob.glob('cache/full/*.json')] + [e for e in (json.load(open(p)) for p in glob.glob('handmade/*.json'))]
IMG = {x['id']: x['img'] for x in json.load(open('cache/index.json'))}
TOPIC = {'%s-%s' % (r['date'], r['slug']): r.get('topic', '') for p in glob.glob('data/*.json') for r in json.load(open(p))}
eds = list({e['id']: e for e in eds}.values())
eds = sorted((e for e in eds if not e.get('lab')), key=lambda e: (e['eventDate'][5:], e['eventDate']))
days = {e['eventDate'][5:] for e in eds}
dim = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
missing = ['%s %d' % (MONTHS[m], d) for m in range(12) for d in range(1, dim[m] + 1) if '%02d-%02d' % (m + 1, d) not in days]
e_ = html.escape
out = ['<!doctype html><meta charset="utf-8"><title>Dayprint Archive: print review</title>',
       '<style>body{font:15px/1.45 system-ui,sans-serif;margin:0;background:#f4f1ea;color:#222}header{position:sticky;top:0;background:#2c2018;color:#fff;padding:10px 18px;z-index:2}header a{color:#f3c96b;margin-right:10px;text-decoration:none}main{max-width:1180px;margin:auto;padding:10px 18px 60px}h2{margin:34px 0 8px}article{display:grid;grid-template-columns:380px 1fr;gap:18px;background:#fff;border:1px solid #d8d2c4;border-radius:8px;padding:14px;margin:12px 0}img{width:100%;height:auto;display:block;background:#ddd}h3{margin:0 0 2px;font-size:19px}.d{font-weight:600;color:#8a4b1f}.m{color:#555;font-size:13px;margin:6px 0}.s span{display:inline-block;background:#eee6d3;border-radius:10px;padding:1px 9px;margin-right:5px;font-size:12px}p{margin:6px 0}.miss{background:#fff3d6;border:1px solid #e0b860;padding:10px 14px;border-radius:8px}@media(max-width:800px){article{grid-template-columns:1fr}}</style>',
       '<header><strong>%d prints · %d of 366 days</strong> &nbsp; %s</header><main>' % (len(eds), len(days), ''.join('<a href="#m%d">%s</a>' % (i + 1, m[:3]) for i, m in enumerate(MONTHS)))]
if missing: out.append('<p class="miss"><strong>Days with no print yet (%d):</strong> %s</p>' % (len(missing), ', '.join(missing)))
cur = 0
for e in eds:
    m = int(e['eventDate'][5:7])
    if m != cur:
        cur = m; out.append('<h2 id="m%d">%s</h2>' % (m, MONTHS[m - 1]))
    r = e['reveal']
    out.append('<article id="%s"><a href="%s" target="_blank"><img loading="lazy" src="../../../public/%s" alt=""></a><div><div class="d">%s</div><h3>%s</h3><p>%s</p><p class="m"><b>Picture described as:</b> %s</p><p class="m"><b>Credit:</b> %s<br><b>Rights:</b> %s</p><p class="m"><a href="%s" target="_blank">Source record</a> · <a href="%s" target="_blank">Read more</a> · %s · %dx%d</p><p class="s">%s</p><p class="m"><b>Note with the print:</b> %s %s</p></div></article>' % (
        e['id'], e_(r['sourceUrl']), e_(IMG[e['id']]), e_(e['dispatch'] + (' · ' + TOPIC[e['id']] if TOPIC.get(e['id']) else '')), e_(e['title']), e_(r['caption']), e_(r['alt']), e_(r['credit']), e_(r['rights']), e_(r['sourceUrl']), e_(r['readMoreUrl']),
        'black and white' if e['image']['mono'] else 'colour', e['image']['width'], e['image']['height'], ''.join('<span>%s</span>' % NAMES[s] for s in e['steps']), e_(e['slip']['copy']), e_(e['slip']['clue'])))
out.append('</main>')
os.makedirs('review', exist_ok=True)
open('review/index.html', 'w').write('\n'.join(out))
print('review/index.html', len(eds), 'prints,', len(missing), 'days missing')

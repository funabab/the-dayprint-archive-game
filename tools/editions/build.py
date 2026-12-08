"""Builds the edition files the game ships from the curated records.
  data/MM.json      curated records, one list per month
  handmade/*.json   editions written by hand (kept as they are)
The full record of each print is staged in cache/full and cache/webp. What ships is split in two, so
that the answer to "which year?" cannot be read out of the browser:
  public/editions/data/<key>.json, public/editions/img/<key>.webp   the picture and its damage, under an opaque key
  src/shared/catalog.ts            key, month-day and steps
  src/server/core/sealed.ts        year, title, caption and credits: server code only, sent after a print is filed"""
import json, os, re, glob, random, subprocess, urllib.request, urllib.parse, hashlib, sys, time, shutil
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'public', 'editions')
UA = {'User-Agent': 'photo-date-research/0.1 (python-urllib)'}
MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
LONG = 960
STAGE = os.path.join('cache', 'webp')
FULL = os.path.join('cache', 'full')

def key_of(eid):
    """The name a print ships under: says nothing about its date or subject."""
    return eid if eid.startswith('lab-') else 'p' + hashlib.sha256(('dayprint-archive:' + eid).encode()).hexdigest()[:10]

def fmt_date(iso):
    y, m, d = (int(x) for x in iso.split('-'))
    return '%s %d, %d' % (MONTHS[m - 1], d, y)

def fetch_image(rec, eid):
    """Downloads a scaled copy from Wikimedia Commons once, then crops and converts it."""
    dst = os.path.join(STAGE, eid + '.webp')
    src = os.path.join('cache', 'img', eid + '.jpg')
    if not os.path.exists(src) and rec.get('img'):
        # a picture from another archive: fetched straight from the address the archive gives
        data = None
        for i in range(2):
            try:
                u = rec['img'] + ('=s1600' if re.search(r'ggpht|googleusercontent', rec['img']) and '=' not in rec['img'][-8:] else '')
                data = urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=25).read(); break
            except Exception as e:
                time.sleep(4)
        if not data: raise RuntimeError('download failed ' + rec['img'])
        open(src, 'wb').write(data)
    if not os.path.exists(src):
        q = {'action': 'query', 'format': 'json', 'titles': rec['file'], 'prop': 'imageinfo', 'iiprop': 'url|size', 'iiurlwidth': 1600}
        j = None
        for i in range(8):
            try:
                j = json.load(urllib.request.urlopen(urllib.request.Request('https://commons.wikimedia.org/w/api.php?' + urllib.parse.urlencode(q), headers=UA), timeout=40)); break
            except urllib.error.HTTPError as e:
                time.sleep(min(int(e.headers.get('retry-after') or 0) or 15 * (i + 1), 120))
        if j is None: raise RuntimeError('lookup failed ' + rec['file'])
        ii = list(j['query']['pages'].values())[0]['imageinfo'][0]
        url = ii.get('thumburl') or ii['url']
        for i in range(4):
            try:
                data = urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=90).read(); break
            except Exception as e:
                time.sleep(10 + 15 * i); data = None
        if not data: raise RuntimeError('download failed ' + rec['file'])
        open(src, 'wb').write(data)
        time.sleep(0.3)
    work = os.path.join('cache', 'img', eid + '.work.jpg')
    subprocess.run(['sips', '-s', 'format', 'jpeg', src, '--out', work], check=True, capture_output=True)
    if rec.get('rotate'): subprocess.run(['sips', '-r', str(rec['rotate']), work], check=True, capture_output=True)  # degrees clockwise, for a scan filed on its side
    def size():
        o = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', work], capture_output=True, text=True).stdout
        return int(re.search(r'pixelWidth: (\d+)', o).group(1)), int(re.search(r'pixelHeight: (\d+)', o).group(1))
    w, h = size()
    crop = rec.get('crop')  # [left, top, right, bottom] as fractions of the picture
    args = ['cwebp', '-quiet', '-q', '74', '-m', '6']
    if crop:
        x, y = round(crop[0] * w), round(crop[1] * h)
        cw, ch = round((crop[2] - crop[0]) * w), round((crop[3] - crop[1]) * h)
        args += ['-crop', str(x), str(y), str(cw), str(ch)]
        w, h = cw, ch
    k = LONG / max(w, h)
    ow, oh = (round(w * k), round(h * k)) if k < 1 else (w, h)
    args += ['-resize', str(ow), str(oh), work, '-o', dst]
    mark = os.path.join('cache', 'img', eid + '.crop')
    sig = json.dumps([crop, rec.get('rotate')]) if rec.get('rotate') else json.dumps(crop)
    if not os.path.exists(dst) or os.path.getmtime(dst) < os.path.getmtime(src) or (open(mark).read() if os.path.exists(mark) else 'null') != sig:
        subprocess.run(args, check=True)
        open(mark, 'w').write(sig)
    os.remove(work)
    return ow, oh

def is_mono(eid):
    """True when the picture carries no real colour (a toned print still counts as black and white)."""
    ppm = os.path.join('cache', 'img', eid + '.ppm')
    subprocess.run(['dwebp', '-quiet', '-ppm', os.path.join(STAGE, eid + '.webp'), '-o', ppm], check=True)
    b = open(ppm, 'rb').read(); os.remove(ppm)
    parts = b.split(None, 4)
    px = parts[4]
    n = len(px) // 3
    step = max(1, n // 6000)
    hues = []
    for i in range(0, n, step):
        r, g, bl = px[3 * i], px[3 * i + 1], px[3 * i + 2]
        hues.append((r - g, g - bl))
    mr = sum(h[0] for h in hues) / len(hues); mb = sum(h[1] for h in hues) / len(hues)
    spread = sum(abs(h[0] - mr) + abs(h[1] - mb) for h in hues) / len(hues)
    return spread < 9

# ---- damage, chosen from the print's own seed so every build gives the same print ----
MONO_SETS = [['tear', 'dust', 'heal'], ['dust', 'heal', 'tone'], ['tear', 'tone'], ['cast', 'tone', 'heal'], ['dust', 'tone', 'cast'], ['tear', 'dust', 'tone'], ['heal', 'tone'], ['tear', 'heal'], ['dust', 'cast'], ['tear', 'cast', 'tone']]
COLOUR_SETS = [['dust', 'tone', 'cast'], ['cast', 'heal'], ['tone', 'cast'], ['dust', 'heal', 'cast'], ['dust', 'cast'], ['heal', 'tone', 'cast'], ['tear', 'dust', 'cast'], ['tear', 'tone', 'cast']]

def r2(v): return round(v, 3)

def tear(rnd):
    x0 = rnd.uniform(0.38, 0.62)
    pts, x = [], x0
    for i, y in enumerate([-0.02, 0.12, 0.27, 0.42, 0.58, 0.74, 0.88, 1.02]):
        x = min(0.7, max(0.3, x + rnd.uniform(-0.03, 0.03)))
        pts.append([r2(x), y])
    at = lambda y: next(p[0] for p in pts if p[1] >= y)
    sign = rnd.choice([-1, 1])
    return {'path': pts,
            'landmarks': [{'label': 'the upper part of the picture', 'at': [r2(at(0.27) + 0.03), 0.3]}, {'label': 'the lower part', 'at': [r2(at(0.88) + 0.03), 0.86]}],
            'start': {'dx': r2(rnd.uniform(0.05, 0.085)), 'dy': r2(sign * rnd.uniform(0.02, 0.045)), 'rot': r2(sign * rnd.uniform(4, 8))}}

def clusters(rnd, n, lo, hi):
    return [{'at': [r2(rnd.uniform(0.1, 0.9)), r2(rnd.uniform(0.12, 0.88))], 'radius': r2(rnd.uniform(0.05, 0.08)), 'count': rnd.randint(lo, hi)} for _ in range(n)]

def scratches(rnd):
    out = []
    for i in range(2):
        x, y = rnd.uniform(0.08, 0.35), rnd.uniform(0.2, 0.8)
        dx, dy = rnd.uniform(0.08, 0.12), rnd.uniform(-0.04, 0.04)
        n = 5 if i == 0 else 3
        out.append({'points': [[r2(min(0.95, x + dx * k)), r2(min(0.92, max(0.08, y + dy * k + rnd.uniform(-0.01, 0.01))))] for k in range(n)], 'width': r2(rnd.uniform(2.5, 3.3))})
    return out

SLIP = {
    'tear': ('Torn in two.', 'Rejoin the pieces before anything else. Work across an open tear leaves a ridge.'),
    'dust': ('Loose dust on the surface.', 'Tilt it under the lamp: what throws a shadow is dust. Lift it before you retouch.'),
    'heal': ('Scratched emulsion.', 'The pale lines are in the emulsion itself. Retouch them from clean texture alongside.'),
    'tone': ('Faded.', 'The blacks have gone grey. Bring the range back, and stop before detail clips.'),
    'cast': ('Discoloured.', 'Check the grey patches: they should read neutral. Take the cast off before you judge the tone.'),
}

def make(rec):
    y = int(rec['date'][:4])
    eid = '%s-%s' % (rec['date'], rec['slug'])
    seed = int(hashlib.md5(eid.encode()).hexdigest()[:8], 16)
    rnd = random.Random(seed)
    w, h = fetch_image(rec, eid)
    mono = rec['mono'] if 'mono' in rec else is_mono(eid)
    steps = rec.get('steps') or rnd.choice(MONO_SETS if mono else COLOUR_SETS)
    page = rec.get('sourceUrl') or 'https://commons.wikimedia.org/wiki/' + urllib.parse.quote(rec['file'].replace(' ', '_'), safe=':/()_,-.')
    dmg = {'seed': seed % 100000}
    if 'tear' in steps: dmg['tear'] = tear(rnd)
    if 'dust' in steps: dmg['dust'] = clusters(rnd, rnd.randint(3, 5), 6, 12)
    if 'heal' in steps:
        dmg['scratches'] = scratches(rnd)
        dmg['fixedSpecks'] = clusters(rnd, 1, 3, 5)
    elif 'dust' in steps and rnd.random() < 0.5:
        dmg['fixedSpecks'] = clusters(rnd, 1, 3, 4)
    if 'tone' in steps: dmg['fade'] = {'black': r2(rnd.uniform(0.1, 0.19)), 'white': r2(rnd.uniform(0.76, 0.88)), 'gamma': r2(rnd.uniform(1.0, 1.14))}
    if 'cast' in steps:
        if mono or rnd.random() < 0.6: dmg['cast'] = {'r': r2(rnd.uniform(1.05, 1.11)), 'g': r2(rnd.uniform(0.95, 1.0)), 'b': r2(rnd.uniform(0.76, 0.86))}   # yellowed / warm
        elif rnd.random() < 0.5: dmg['cast'] = {'r': r2(rnd.uniform(1.06, 1.12)), 'g': r2(rnd.uniform(0.86, 0.92)), 'b': r2(rnd.uniform(0.95, 1.02))}  # magenta shift
        else: dmg['cast'] = {'r': r2(rnd.uniform(0.84, 0.9)), 'g': r2(rnd.uniform(0.96, 1.0)), 'b': r2(rnd.uniform(1.06, 1.12))}                      # cool
    lead = steps[0]
    medium = ('Albumen print, working copy' if y < 1895 else 'Gelatin silver print, working copy') if mono else 'Chromogenic colour print, faded copy'
    if mono and 'cast' in steps: medium = 'Gelatin silver print, yellowed copy' if y >= 1895 else 'Albumen print, yellowed copy'
    ed = {
        'id': eid, 'eventDate': rec['date'], 'title': rec['title'],
        'dispatch': '%s · %s' % (fmt_date(rec['date']), rec['place']),
        'origin': 'Archival photograph',
        'image': {'src': 'editions/img/%s.webp' % eid, 'width': w, 'height': h, 'mono': mono},
        'damage': dmg, 'steps': steps,
        'slip': {'medium': medium, 'copy': ' '.join(SLIP[s][0] for s in steps[:2]), 'clue': SLIP[lead][1]},
        'reveal': {'caption': rec['caption'], 'credit': rec['credit'], 'rights': rec.get('rights', 'Public domain, as recorded by Wikimedia Commons.'), 'sourceUrl': rec.get('sourceUrl', page),
                   'readMoreUrl': ('https://en.wikipedia.org/wiki/' + urllib.parse.quote(rec['wiki'].replace(' ', '_'), safe=':/()_,-.')) if rec.get('wiki') else rec.get('readMoreUrl', page), 'readMoreLabel': 'Read the record', 'alt': rec['alt']},
    }
    if 'tone' in steps or 'cast' in steps: ed['controlStrip'] = True
    if 'tear' in steps: ed['details'] = dmg['tear']['landmarks']
    return ed

def main():
    for d in (os.path.join(OUT, 'data'), os.path.join(OUT, 'img'), STAGE, FULL): os.makedirs(d, exist_ok=True)
    eds, labs = [], []
    hand_days = {}
    for p in sorted(glob.glob('handmade/*.json')):
        e = json.load(open(p))
        (labs if e.get('lab') else eds).append(e)
        if not e.get('lab'): hand_days.setdefault(e['eventDate'][5:], e['id'])
    for p in glob.glob('handmade/img/*.webp'):
        if not os.path.exists(os.path.join(STAGE, os.path.basename(p))): shutil.copy(p, STAGE)
    lab_order = ['lab-tear', 'lab-dust', 'lab-heal', 'lab-tone', 'lab-cast', 'lab-colorize']
    labs.sort(key=lambda e: lab_order.index(e['id']))
    only = sys.argv[1:]
    for p in sorted(glob.glob('data/*.json')):
        for rec in json.load(open(p)):
            if rec.get('skip'): continue
            if rec['date'][5:] in hand_days: continue  # that day already has a hand-made print
            eid = '%s-%s' % (rec['date'], rec['slug']); f = os.path.join(FULL, eid + '.json')
            if only and rec['date'][5:7] not in only and os.path.exists(f):
                eds.append(json.load(open(f))); continue
            try:
                e = make(rec); eds.append(e)
                json.dump(e, open(f, 'w'), ensure_ascii=False, indent=1)
            except Exception as ex: print('FAILED', rec['date'], rec.get('slug'), ex)
    eds.sort(key=lambda e: (e['eventDate'][5:], e['eventDate']))
    current = {e['id'] for e in eds}
    for f in glob.glob(os.path.join(FULL, '*.json')):
        if os.path.basename(f)[:-5] not in current: os.remove(f)

    # ---- what ships ----
    def sealed(e):
        r = e['reveal']
        return {'year': int(e['eventDate'][:4]), 'title': e['title'], 'caption': r['caption'], 'credit': r['credit'], 'rights': r['rights'],
                'sourceUrl': r['sourceUrl'], 'readMoreUrl': r['readMoreUrl'], 'readMoreLabel': r['readMoreLabel']}
    keep_data, keep_img, records, index = set(), set(), {}, []
    for e in eds + labs:
        lab = bool(e.get('lab'))
        key = key_of(e['id'])
        stem = os.path.basename(e['image']['src'])[:-5]          # the staged picture this print uses
        img_key = key_of(stem)
        src, dst = os.path.join(STAGE, stem + '.webp'), os.path.join(OUT, 'img', img_key + '.webp')
        if not os.path.exists(dst) or os.path.getmtime(dst) < os.path.getmtime(src): shutil.copy(src, dst)
        keep_img.add(img_key + '.webp')
        pub = {k: v for k, v in e.items() if k not in ('eventDate', 'title', 'dispatch', 'reveal')}
        pub.update(id=key, day='' if lab else e['eventDate'][5:], image=dict(e['image'], src='editions/img/%s.webp' % img_key), alt=e['reveal']['alt'])
        # the links behind a colour study name their object, often with its year: the bench shows only the note and the source
        for reg in (pub.get('colorize') or {}).get('regions', []):
            reg['evidence'] = {k: v for k, v in reg['evidence'].items() if k != 'url'}
        year = e['eventDate'][:4]
        if re.search(r'(?<![\d.])%s(?!\d)' % year, json.dumps(pub, ensure_ascii=False)): print('YEAR SHOWS in public file of', e['id'])
        if lab: pub.update(title=e['title'])   # a practice sheet has a name but no record: it may share its picture with a daily print
        else: records[key] = sealed(e)
        json.dump(pub, open(os.path.join(OUT, 'data', key + '.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
        keep_data.add(key + '.json')
        index.append({'id': e['id'], 'key': key, 'img': 'editions/img/%s.webp' % img_key})
    for sub, keep in (('data', keep_data), ('img', keep_img)):
        for f in glob.glob(os.path.join(OUT, sub, '*')):
            if os.path.basename(f) not in keep: os.remove(f)
    json.dump(index, open(os.path.join('cache', 'index.json'), 'w'))
    S = {'tear': 't', 'dust': 'd', 'heal': 'h', 'tone': 'n', 'cast': 'c', 'colorize': 'z'}
    code = lambda e: json.dumps(''.join(S[s] for s in e['steps']))
    rows = ['  [%s, %s, %s],' % (json.dumps(key_of(e['id'])), json.dumps(e['eventDate'][5:]), code(e)) for e in eds]
    lab_rows = ['  [%s, %s, %s],' % (json.dumps(e['id']), json.dumps(e['title'], ensure_ascii=False), code(e)) for e in labs]
    open(os.path.join(ROOT, 'src', 'shared', 'catalog.ts'), 'w').write(
        '// Generated by tools/editions/build.py. Do not edit by hand.\n'
        '// One row per print: its key, the month and day it was taken, and its treatment steps (t tear, d dust, h heal, n tone, c cast, z colour study).\n'
        '// The key says nothing about the print. Its year and its story are in src/server/core/sealed.ts, which the browser never loads.\n'
        'export const CATALOG_ROWS: [string, string, string][] = [\n' + '\n'.join(rows) + '\n];\n\n'
        '// The practice sheets: id, title, steps.\nexport const LAB_ROWS: [string, string, string][] = [\n' + '\n'.join(lab_rows) + '\n];\n')
    open(os.path.join(ROOT, 'src', 'server', 'core', 'sealed.ts'), 'w').write(
        '// Generated by tools/editions/build.py. Do not edit by hand.\n'
        '// What a print is: kept on the server and sent to a player only once they have dated it.\n'
        "import type { Sealed } from '../../shared/types';\n\n"
        'export const SEALED: Record<string, Sealed> = ' + json.dumps(records, ensure_ascii=False, indent=1) + ';\n')
    days = {e['eventDate'][5:] for e in eds}
    print('editions', len(eds), 'days covered', len(days), 'labs', len(labs))

if __name__ == '__main__':
    main()

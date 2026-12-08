"""Second pass of the harvest: finishes the public-domain search for days not yet done, and adds
CC0 photographs (other national archives) to every day's candidates. One request every PACE seconds.
Usage: harvest2.py [MM-DD to start from]"""
import json, os, sys, time, re, calendar, urllib.parse
import harvest
from harvest import get, strip, PACE
CC0_SPANS = [(1880, 1944), (1945, 1959), (1960, 1974), (1975, 2005)]

def cc0(mm, dd):
    path = 'cache/cand-%02d-%02d.json' % (mm, dd)
    j = json.load(open(path))
    if j.get('cc0'): return
    have = {c['file'] for c in j['cands']}
    ok, n = True, 0
    for a, b in CC0_SPANS:
        cats = '|'.join('Photographs_taken_on_%d-%02d-%02d' % (y, mm, dd) for y in range(a, b + 1))
        q = {'action': 'query', 'format': 'json', 'generator': 'search', 'gsrnamespace': 6, 'gsrlimit': 50,
             'gsrsearch': 'incategory:%s haswbstatement:P275=Q6938433 filetype:bitmap' % cats,
             'prop': 'imageinfo|categories', 'cllimit': 'max', 'clshow': '!hidden', 'iiprop': 'extmetadata|size|mime|url',
             'iiextmetadatafilter': 'DateTimeOriginal|LicenseShortName|Artist|Credit|ImageDescription|UsageTerms'}
        r = get('https://commons.wikimedia.org/w/api.php?' + urllib.parse.urlencode(q))
        time.sleep(PACE)
        if r is None or 'error' in r: ok = False; print('failed cc0', mm, dd, a, str(r)[:160], flush=True); continue
        for p in (r.get('query', {}).get('pages', {}) or {}).values():
            ii = (p.get('imageinfo') or [None])[0]
            if not ii or ii.get('mime') not in ('image/jpeg', 'image/png', 'image/tiff') or p['title'] in have: continue
            if max(ii.get('width', 0), ii.get('height', 0)) < 900: continue
            md = {k: strip(v.get('value', '')) if isinstance(v.get('value'), str) else v.get('value') for k, v in (ii.get('extmetadata') or {}).items()}
            m = re.search(r'\b(1[89]\d\d|20[01]\d)\b', md.get('DateTimeOriginal') or '')
            j['cands'].append({'file': p['title'], 'year': int(m.group(1)) if m else None, 'span': [a, b], 'w': ii['width'], 'h': ii['height'], 'page': ii.get('descriptionurl'),
                               'license': md.get('LicenseShortName'), 'artist': (md.get('Artist') or '')[:140], 'credit': (md.get('Credit') or '')[:160],
                               'desc': (md.get('ImageDescription') or '')[:420], 'date': (md.get('DateTimeOriginal') or '')[:60],
                               'cats': [c['title'][9:] for c in p.get('categories', [])][:12], 'cc0': True})
            n += 1
    if ok:
        j['cc0'] = True
        json.dump(j, open(path, 'w'), ensure_ascii=False, indent=1)
    print('%02d-%02d cc0 +%d' % (mm, dd, n), flush=True)

if __name__ == '__main__':
    days = [(m, d) for m in range(1, 13) for d in range(1, calendar.monthrange(2024, m)[1] + 1)]
    start = sys.argv[1] if len(sys.argv) > 1 else '01-01'
    i = next(k for k, (m, d) in enumerate(days) if '%02d-%02d' % (m, d) == start)
    for m, d in days[i:] + days[:i]:
        harvest.day(m, d)
        if os.path.exists('cache/cand-%02d-%02d.json' % (m, d)): cc0(m, d)

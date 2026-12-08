"""Finds dated public-domain photographs for every calendar day on Wikimedia Commons.
Commons files photographs under "Photographs taken on YYYY-MM-DD"; this asks, for each day of the
year, for the public-domain files in those categories across the years. Output: cache/cand-MM-DD.json"""
import urllib.request, urllib.parse, json, re, os, sys, time, html, calendar
UA = {'User-Agent': 'photo-date-research/0.1 (python-urllib)'}
SPANS = [(1850, 1919), (1920, 1944), (1945, 1964), (1965, 1989), (1990, 2010)]
PACE = 6.5  # seconds between requests: the search API allows anonymous clients only a few a minute

def get(u):
    for i in range(7):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=UA), timeout=60))
        except urllib.error.HTTPError as e:
            wait = int(e.headers.get('retry-after') or 0) or (20 * (i + 1))
            print('http', e.code, 'waiting', wait, flush=True); time.sleep(min(wait, 180))
        except Exception as e:
            time.sleep(5 + 5 * i)
    return None

def strip(s):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', s or ''))).strip()

def day(mm, dd):
    path = 'cache/cand-%02d-%02d.json' % (mm, dd)
    if os.path.exists(path): return
    cands, ok = [], True
    for a, b in SPANS:
        cats = '|'.join('Photographs_taken_on_%d-%02d-%02d' % (y, mm, dd) for y in range(a, b + 1))
        q = {'action': 'query', 'format': 'json', 'generator': 'search', 'gsrnamespace': 6, 'gsrlimit': 50,
             'gsrsearch': 'incategory:%s haswbstatement:P6216=Q19652 filetype:bitmap' % cats,
             'prop': 'imageinfo|categories', 'cllimit': 'max', 'clshow': '!hidden', 'iiprop': 'extmetadata|size|mime|url',
             'iiextmetadatafilter': 'DateTimeOriginal|LicenseShortName|Artist|Credit|ImageDescription|UsageTerms'}
        j = get('https://commons.wikimedia.org/w/api.php?' + urllib.parse.urlencode(q))
        time.sleep(PACE)
        if j is None or 'error' in j: ok = False; print('failed', mm, dd, a, str(j)[:200], flush=True); continue
        for p in (j.get('query', {}).get('pages', {}) or {}).values():
            ii = (p.get('imageinfo') or [None])[0]
            if not ii or ii.get('mime') not in ('image/jpeg', 'image/png', 'image/tiff'): continue
            if max(ii.get('width', 0), ii.get('height', 0)) < 900: continue
            md = {k: strip(v.get('value', '')) if isinstance(v.get('value'), str) else v.get('value') for k, v in (ii.get('extmetadata') or {}).items()}
            m = re.search(r'\b(1[89]\d\d|20[01]\d)\b', md.get('DateTimeOriginal') or '')
            cands.append({'file': p['title'], 'year': int(m.group(1)) if m else None, 'span': [a, b], 'w': ii['width'], 'h': ii['height'], 'page': ii.get('descriptionurl'),
                          'license': md.get('LicenseShortName'), 'artist': (md.get('Artist') or '')[:140], 'credit': (md.get('Credit') or '')[:160],
                          'desc': (md.get('ImageDescription') or '')[:420], 'date': (md.get('DateTimeOriginal') or '')[:60],
                          'cats': [c['title'][9:] for c in p.get('categories', [])][:12]})
    if ok or cands:
        json.dump({'day': '%02d-%02d' % (mm, dd), 'cands': cands}, open(path, 'w'), ensure_ascii=False, indent=1)
    print('%02d-%02d %d' % (mm, dd, len(cands)), flush=True)

if __name__ == '__main__':
    months = [int(a) for a in sys.argv[1:]] or range(1, 13)
    for mm in months:
        for dd in range(1, calendar.monthrange(2024, mm)[1] + 1):
            day(mm, dd)

"""Caches Wikipedia's on-this-day events for each day: cache/events-MM-DD.json"""
import urllib.request, json, os, time, calendar
UA = {'User-Agent': 'photo-date-research/0.1 (python-urllib)'}
for mm in range(1, 13):
    for dd in range(1, calendar.monthrange(2024, mm)[1] + 1):
        path = 'cache/events-%02d-%02d.json' % (mm, dd)
        if os.path.exists(path): continue
        for i in range(5):
            try:
                j = json.load(urllib.request.urlopen(urllib.request.Request('https://en.wikipedia.org/api/rest_v1/feed/onthisday/all/%02d/%02d' % (mm, dd), headers=UA), timeout=60)); break
            except Exception as e:
                j = None; time.sleep(15 * (i + 1))
        if not j: print('failed', mm, dd, flush=True); continue
        ev = [{'year': e.get('year'), 'text': e['text'], 'pages': [p['title'] for p in e.get('pages', [])[:4]], 'kind': k} for k in ('selected', 'events') for e in j.get(k, []) if e.get('year') and 1840 <= e['year'] <= 2012]
        json.dump(ev, open(path, 'w'), ensure_ascii=False)
        time.sleep(4)
print('done')

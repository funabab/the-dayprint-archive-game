"""Merges curated records (a JSON list on stdin) into data/MM.json, one record per calendar day.
Each record's file must be among that day's harvested candidates."""
import json, sys, os
recs = json.load(sys.stdin)
for r in recs:
    mm, md = r['date'][5:7], r['date'][5:]
    if r.get('eu'):
        # a Europeana record: the picture, its page and its rights come from the harvested item
        it = next((i for i in json.load(open('cache/eu-%s.json' % md))['items'] if i['id'].endswith(r['eu'])), None)
        if not it: print('NO EUROPEANA ITEM for %s: %s' % (md, r['eu'])); continue
        if r['date'] not in it['when']: print('DATE NOT CONFIRMED', md, r['eu'], it['when'])
        r['eu'] = it['id']; r['img'] = it['img']; r['sourceUrl'] = it['page']
        r['rights'] = ('CC0 1.0 (no rights reserved)' if 'zero' in it['rights'] else 'Public domain') + ', as recorded by Europeana.'
        p = 'data/%s.json' % mm
        cur = json.load(open(p)) if os.path.exists(p) else []
        cur = [c for c in cur if c['date'][5:] != md] + [r]
        cur.sort(key=lambda c: c['date'][5:])
        json.dump(cur, open(p, 'w'), ensure_ascii=False, indent=1)
        continue
    cp = 'cache/cand-%s.json' % md
    names = {c['file']: c for c in json.load(open(cp))['cands']} if os.path.exists(cp) else {}
    if r['file'] not in names:
        # a shortened name is accepted when it picks out one candidate
        hits = [n for n in names if n.startswith(r['file'])]
        if not hits: print('NO CANDIDATE for %s: %s' % (md, r['file'])); continue
        # the same picture is often filed twice, as a JPEG and as a TIFF
        r['file'] = sorted(hits, key=lambda n: (not n.lower().endswith(('.jpg', '.jpeg')), len(n)))[0]
    if names[r['file']]['year'] != int(r['date'][:4]) and not r.pop('year_ok', False): print('YEAR MISMATCH', md, r['file']); continue
    p = 'data/%s.json' % mm
    cur = json.load(open(p)) if os.path.exists(p) else []
    cur = [c for c in cur if c['date'][5:] != md] + [r]
    cur.sort(key=lambda c: c['date'][5:])
    json.dump(cur, open(p, 'w'), ensure_ascii=False, indent=1)
print('ok', len(recs))

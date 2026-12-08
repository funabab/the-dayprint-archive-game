"""Sets the rights line of curated records from the licence Commons records for the file (CC0 or public domain)."""
import json, glob
n = 0
for f in sorted(glob.glob('data/*.json')):
    recs = json.load(open(f))
    for r in recs:
        if r.get('rights') or not r.get('file'): continue
        try: cands = json.load(open('cache/cand-%s.json' % r['date'][5:]))['cands']
        except Exception: continue
        c = next((c for c in cands if c['file'] == r['file']), None)
        if c and 'CC0' in (c.get('license') or ''):
            r['rights'] = 'CC0 1.0 (no rights reserved), as recorded by Wikimedia Commons.'; n += 1
    json.dump(recs, open(f, 'w'), ensure_ascii=False, indent=1)
print('cc0 rights set', n)

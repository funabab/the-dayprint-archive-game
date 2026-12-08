"""Patches curated records: stdin is {"MM-DD": {field: value, ...}, ...}"""
import json, sys
for md, ch in json.load(sys.stdin).items():
    p = 'data/%s.json' % md[:2]
    cur = json.load(open(p))
    hit = [c for c in cur if c['date'][5:] == md]
    if not hit: sys.exit('no record ' + md)
    hit[0].update(ch)
    json.dump(cur, open(p, 'w'), ensure_ascii=False, indent=1)
print('ok')

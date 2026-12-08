"""Remove the records for the given MM-DD days (kept in cache/replaced.json) so new ones can be added. Usage: swap.py MM-DD ..."""
import json, sys, os
days = set(sys.argv[1:])
old = json.load(open('cache/replaced.json')) if os.path.exists('cache/replaced.json') else []
for m in sorted({d[:2] for d in days}):
    p = 'data/%s.json' % m
    r = json.load(open(p))
    old += [x for x in r if x['date'][5:] in days]
    json.dump([x for x in r if x['date'][5:] not in days], open(p, 'w'), ensure_ascii=False, indent=1)
json.dump(old, open('cache/replaced.json', 'w'), ensure_ascii=False, indent=1)
print('removed', len(days))

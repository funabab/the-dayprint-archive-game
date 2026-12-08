"""Full details of chosen candidates. Usage: show.py MM-DD "filename start" ..."""
import json, sys
j = json.load(open('cache/cand-%s.json' % sys.argv[1]))
for pref in sys.argv[2:]:
    for c in j['cands']:
        if c['file'][5:].startswith(pref):
            print(c['file']); print('  date:', c['date'], '| lic:', c['license'], '| by:', c['artist'], '|', c['credit'][:90]); print('  ', c['desc']); break

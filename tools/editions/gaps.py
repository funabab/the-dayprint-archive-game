"""Lists the days that have no print yet, and which of them already have Commons candidates."""
import json, glob, os
have = {r['date'][5:] for p in glob.glob('data/*.json') for r in json.load(open(p))} | {'12-07', '12-17'}
dim = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
miss = ['%02d-%02d' % (m + 1, d) for m in range(12) for d in range(1, dim[m] + 1) if '%02d-%02d' % (m + 1, d) not in have]
print(len(miss), 'missing;', 'with Commons candidates:', ' '.join(d for d in miss if os.path.exists('cache/cand-%s.json' % d)))

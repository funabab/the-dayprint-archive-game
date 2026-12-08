"""Lists the prints between two month-days (inclusive) into cache/sheet.json for sheet.js. Usage: sheet.py 02-06 02-17 [extra MM-DD ...]"""
import json, sys, glob
a, b, extra = sys.argv[1], sys.argv[2], sys.argv[3:]
img = {x['id']: x['img'] for x in json.load(open('cache/index.json'))}
recs = [r for p in sorted(glob.glob('data/*.json')) for r in json.load(open(p))]
ids = [r['date'] + '-' + r['slug'] for r in recs if a <= r['date'][5:] <= b or r['date'][5:] in extra]
json.dump([{'label': i[5:10], 'src': img[i]} for i in ids if i in img], open('cache/sheet.json', 'w')); print(len(ids))

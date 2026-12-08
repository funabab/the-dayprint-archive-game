"""Compact shortlist for curation: per day, candidates that are not routine US-government pictures first. Usage: pick.py MM-DD ..."""
import json, re, sys
JUNK = re.compile(r'identification card|dvids|us navy \d|usmc-|defense\.gov|yosemite|blue ridge|nps photo|sainte radegonde|\bmap\b|drawing|newsletter|convair negative|wind tunnel|\(arc-|\(grc-|lccn20147|coastwise|milepost|keikyu|burlington|santa fe atsf|wieslander|zion museum|dixon', re.I)
US = re.compile(r'nasa|navy|army|air force|defense|national photo company|bain news|harris & ewing|nps|national park|library of congress|usmc|marine|department of|u\.s\.|usgs|geological survey|coast guard|white house', re.I)
for d in sys.argv[1:]:
    c = json.load(open('cache/cand-%s.json' % d))['cands']
    ev = []
    try: ev = json.load(open('cache/events-%s.json' % d))
    except Exception: pass
    print('== %s (%d)' % (d, len(c)))
    non, us = [], []
    for x in c:
        t = x['file'] + ' ' + x.get('desc', '')
        if not x.get('year') or x['year'] > 2005 or JUNK.search(t): continue
        (us if US.search(x.get('artist', '') + ' ' + x['file'][:60]) else non).append(x)
    seen = set()
    def line(x, mark):
        k = re.sub(r'[\d\W]+', '', x['file'][5:30].lower())
        if k in seen: return
        seen.add(k)
        print('%s%s %s | %s | %s%s' % (mark, x['year'], x['file'][5:80], x.get('artist', '')[:22], x.get('desc', '')[:70].replace('\n', ' '), ' [cc0]' if x.get('cc0') else ''))
    for x in non[:int(__import__("os").environ.get("N", 12))]: line(x, '*')
    n = len(seen)
    for x in us:
        if len(seen) - n >= 3: break
        line(x, ' ')

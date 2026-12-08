"""Counts curated prints by topic, source and decade. With 'tag', applies the first-half topic tags below."""
import json, glob, sys, re, collections
TAGS = {
 'war': '01-02 01-03 01-07 01-08 01-09 01-10 01-11 01-12 01-13 01-21 01-26 02-10 02-11 02-12 02-16 02-17 02-24 02-26 02-29 03-07 03-08 03-10 03-12 03-13 03-15 03-17 03-19 03-25 03-26 03-28 04-06 04-09 04-13 04-17 04-20 04-22 05-03 05-08 05-16 05-17 05-25 05-27 05-31 06-04 06-05 06-13 06-15',
 'space': '01-17 01-19 01-20 01-22 01-24 01-27 01-31 02-02 02-05 02-07 02-09 02-20 03-05 03-11 03-14 03-30 04-04 04-08 04-14 04-16 04-25 05-04 05-05 05-14 05-15 05-19 05-28 06-03',
 'politics': '01-01 01-04 01-06 02-04 02-14 02-15 02-18 02-21 02-22 03-04 03-06 03-22 03-31 04-10 04-21 04-28 04-29 05-07 05-22 05-30 06-01 06-08 06-10',
 'society': '01-28 02-13 02-19 02-25 02-27 03-03 03-18 03-21 04-03 04-23 04-27 05-02 05-24 06-02 06-16',
 'exploration': '01-16 01-18 04-07 04-24',
 'technology': '01-05 01-25 02-01 02-06 03-16 03-20 03-23 03-24 03-29 04-02 04-12 04-19 04-30 05-09 05-10 05-12 05-13 05-26 06-07 06-09 06-12 06-14',
 'disaster': '01-14 01-15 04-01 04-15 04-26 05-29 06-06',
 'science': '03-09 04-18 05-18 05-20',
 'sport': '02-08 04-05 04-11 05-01',
 'daily life': '01-23 02-03 02-23 02-28 03-27 05-06 05-11 05-23 06-11',
 'arts': '01-29 01-30 05-21',
 'religion': '03-02',
}
US = re.compile(r'NASA|NACA|Library of Congress|National Archives|U\.S\.|White House|Presidential|National Park Service|Signal Corps')
by = {d: t for t, ds in TAGS.items() for d in ds.split()}
top, src, dec, none = collections.Counter(), collections.Counter(), collections.Counter(), []
for f in sorted(glob.glob('data/*.json')):
    recs = json.load(open(f))
    for r in recs:
        if 'tag' in sys.argv and not r.get('topic') and r['date'][5:] in by: r['topic'] = by[r['date'][5:]]
        top[r.get('topic') or '?'] += 1; src['US government' if US.search(r['credit']) else 'other'] += 1; dec[r['date'][:3] + '0s'] += 1
        if not r.get('topic'): none.append(r['date'][5:])
    if 'tag' in sys.argv: json.dump(recs, open(f, 'w'), ensure_ascii=False, indent=1)
print(sum(top.values()), 'prints'); print(top.most_common()); print(src.most_common()); print(sorted(dec.items())); print('untagged', none)

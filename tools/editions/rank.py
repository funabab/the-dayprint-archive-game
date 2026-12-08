"""Shortlists the harvested candidates for a day. Usage: rank.py MM-DD [count]"""
import json, re, sys, os
MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December']
BAD = re.compile(r'\b(map|poster|newspaper|document|letter|painting|drawing|engraving|stamp|logo|diagram|chart|cartoon|advertisement|coin|medal|manuscript|telegram|certificate|sheet music|title page|front page|page \d|memo|memorandum|report|text|illustration|lithograph|print by|sketch|plan of|blueprint|signature|ticket|brochure|leaflet|book|cover|negative image|scan of|ambrotype|greeting card|carte de visite|invitation|menu|program|programme|schedule|diary|log ?book|form|invoice|envelope|postmark|bookplate|seal|flag of|coat of arms)\b', re.I)
GORE = re.compile(r'\b(corpse|corpses|dead bod|bodies of|executed|execution|hanged|hanging of|lynch|massacre|mass grave|decapitat|autopsy|skull|severed|mutilat|victims? l(?:ie|ay|ying)|killed (?:men|soldiers|civilians)|casualt)', re.I)
STOP = set('the and for with from that this was were are his her their its into over after before during which when where while about near have has had been being first second third new old war world united states state national city south north east west day year years'.split())
SRC = re.compile(r'NASA|Library of Congress|National Archives|NARA|Imperial War Museum|Smithsonian|U\.?S\.? Navy|U\.?S\.? Army|Air Force|White House|State Library|Bain News|Harris & Ewing|Farm Security|Office of War Information|Nationaal Archief|Bundesarchiv|Powerhouse|National Library', re.I)
USGOV = re.compile(r'NASA|NACA|Library of Congress|LCCN|LOC |npcc|National Archives|NARA|U\.?S\.? ?(Navy|Army|Air|Marine|Coast|Signal|Department)|USN|USMC|USAF|Defense\.gov|Department of Defense|White House|Bain News|Harris & Ewing|National Photo Company|Signal Corps|DPLA|National Park Service|NPS |Presidential', re.I)

def toks(s): return {t for t in re.findall(r'[a-z]{4,}', s.lower()) if t not in STOP}

def exact(c, mm, dd):
    d = c.get('date') or ''
    if re.search(r'\b(ca\.?|circa|c\.|between|about|approx|before|after|or \d{4}|decade|century|\d{4}s)\b', d, re.I): return False
    if re.search(r'\b\d{4}-%02d-%02d\b' % (mm, dd), d): return True
    mon = MONTHS[mm - 1]
    return bool(re.search(r'\b%d(?:st|nd|rd|th)? %s,? \d{4}\b' % (dd, mon), d) or re.search(r'\b%s %d(?:st|nd|rd|th)?,? \d{4}\b' % (mon, dd), d))

def shortlist(day, n=10):
    mm, dd = int(day[:2]), int(day[3:])
    j = json.load(open('cache/cand-%s.json' % day))
    evp = 'cache/events-%s.json' % day
    events = json.load(open(evp)) if os.path.exists(evp) else []
    out = []
    for c in j['cands']:
        text = '%s %s' % (c['file'], c['desc'])
        if not c.get('year') or not exact(c, mm, dd): continue
        if re.search(r'\b(ca\.|circa|c\. ?\d{4}|between \d{4})', text, re.I): continue
        # a date known only to the year is filed under January 1: there, the text itself must name the day
        if day == '01-01' and not re.search(r'new year|jan(uary|\.)? ?1\b|1(st)? jan', text, re.I): continue
        if BAD.search(c['file']) or BAD.search(' '.join(c.get('cats', []))) or GORE.search(text): continue
        ar = c['w'] / c['h']
        if ar < 0.72 or ar > 1.9: continue
        s = 0.0
        ev = None
        ct = toks(text + ' ' + ' '.join(c.get('cats', [])))
        for e in events:
            if e['year'] != c['year']: continue
            ov = len(ct & toks(e['text'] + ' ' + ' '.join(e['pages']).replace('_', ' ')))
            if ov < 2: continue
            sc = min(9, 3 * ov) + 2 * (e.get('kind') == 'selected')
            if sc > s: s, ev = sc, e
        c['us'] = bool(USGOV.search(c['file'] + c.get('credit', '') + c.get('artist', '') + ' '.join(c.get('cats', []))))
        if ar >= 1.1: s += 0.5
        if min(c['w'], c['h']) >= 1500: s += 0.5
        if len(c['desc']) > 60: s += 0.5
        out.append((s, c, ev))
    out.sort(key=lambda x: -x[0])
    seen_series, per_year, per_span, picked = {}, {}, {}, []
    for s, c, ev in out:
        series = re.sub(r'[\d\W_]+', '', c['file'][5:])[:18].lower()
        if seen_series.get(series, 0) >= 1 or per_year.get(c['year'], 0) >= 2 or per_span.get(c['span'][0], 0) >= 3: continue
        per_span[c['span'][0]] = per_span.get(c['span'][0], 0) + 1
        seen_series[series] = seen_series.get(series, 0) + 1
        per_year[c['year']] = per_year.get(c['year'], 0) + 1
        picked.append((s, c, ev))
        if len(picked) >= n: break
    return picked, len(out)

if __name__ == '__main__':
    for day in sys.argv[1:]:
        wide, total = shortlist(day, 400)
        skip = re.compile(r'^File:File-|according to|Syced|asset [A-Za-z0-9]{20}|Keywords: (document|map|architectural)')
        other = [x for x in wide if not x[1]['us'] and not skip.search(x[1]['file'] + ' ' + x[1]['date'] + x[1]['artist'] + x[1]['desc'])]
        picked = [x for x in wide if x[1]['us']][:3] + other[:10]
        print('== %s (%d, %d not US-government)' % (day, total, len(other)))
        for i, (s, c, ev) in enumerate(picked):
            d = c['desc']
            for junk in ('Title: ', 'Scope and content: ', 'The full caption for this photograph reads: ', 'Original caption: '): d = d.replace(junk, '')
            d = re.sub(r'Abstract/medium:.*', '', d)
            print('%s%d [%d] %s | %s | %s' % ('' if c['us'] else '*', i + 1, c['year'], c['file'][5:125], (c['artist'] or c['credit'])[:40] + ' | ' + c['date'][:24], 'P' if c['h'] > c['w'] else 'L'))
            if d.strip() and d.strip()[:60] not in c['file']: print('   ' + re.sub(r'Collectie / Archief : \S+ \S+ Reportage / Serie : ', '', d)[:170])
            if ev: print('   EV: ' + ev['text'][:110])

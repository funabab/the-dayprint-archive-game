"""Compact list of a day's Europeana items for curation. Usage: pick_eu.py MM-DD ... (env N = items per archive, default 4)"""
import json, re, sys, os
N = int(os.environ.get('N', 2))
DULL = re.compile(r'porträtt|portret|landwirt|brief|letter|diploma|plakat|poster|kaart|\bmap\b|dr\d+|fornlämn|gravfält|runsten|expediente|albumbijdrage|manbyggnad|interiör|exteriör|byggnad|kyrka|stuga|modell|tekening|prent|gravure|schilderij|document|urkunde|verpfänd|verkauf|zeitung|krant|f-16|badge|handling|ritning|teckning|riksintresse|korrespondens|kiri |minutes|pažym|erlagschein|aufriß|bauteil|kloster|gravsten|ateljé|relä|mätare|flottör|rörförskruv|ansichtskarte|diplom|piletid|\d+:\d', re.I)
for d in sys.argv[1:]:
    try: j = json.load(open('cache/eu-%s.json' % d))
    except Exception: print('==', d, 'not harvested'); continue
    print('== %s (%s total, %d kept)' % (d, j['total'], len(j['items'])))
    seen = {}
    for i in j['items']:
        y = i['when'][:4]
        if not y.isdigit() or not (1850 <= int(y) <= 1990) or i['when'][5:10] != d: continue
        t = i['title'] + ' ' + i['desc'][:80]
        if DULL.search(t): continue
        if re.search(r'Railway Muse|Centre for Arch|Naval Museum|Sörmland|Leiden Univ|Air Force|Karlsborg|Falköping|Vana-Võromaa|Ministry of Culture|Malmö|Postmuseum|World Cult|Ájtte|Rural Museu|Jönköping|Tuglas|Literary|Miliseum|Firefight|Karilatsi|Muhu|Örebro|Nijmegen|Institute of Mil', i['provider']) or re.search(r'Otepää|Grup Tur|tunnistus|certificate|kviitung|receipt|newspaper|ajaleht|leping|protokoll|flygfoto|afrikaresa|sommarvilla|stereo karta|portrait|портрет', i['title'], re.I): continue
        seen[i['provider']] = seen.get(i['provider'], 0) + 1
        if seen[i['provider']] > N: continue
        ti = i['title'] if len(i['title']) > 14 and not i['title'].lower().startswith(('photograph', 'fotografi', '- foto')) else i['desc']
        print('%s %s | %s | %s' % (y, i['id'][-13:], ti[:120].replace('\n', ' '), i['provider'][:20]))

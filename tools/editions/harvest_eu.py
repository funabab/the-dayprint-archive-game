"""Harvests public-domain and CC0 photographs from Europeana by calendar day, whatever the year.
One facet request finds which archives hold pictures for the day, then a few are taken from each, so no archive crowds out the rest.
Writes cache/eu-MM-DD.json. Usage: harvest_eu.py MM-DD [MM-DD end]"""
import json, sys, time, re, os, urllib.request, urllib.parse
UA = {'User-Agent': 'photo-date-research/0.1 (python-urllib)'}
API = 'https://api.europeana.eu/record/v2/search.json?'
RIGHTS = 'RIGHTS:("http://creativecommons.org/publicdomain/mark/1.0/" OR "http://creativecommons.org/publicdomain/zero/1.0/")'
SKIP = re.compile(r'botanic|naturalis|herbar|natural history|naturkunde|natuurhistor|biodivers|geolog|zoolog|meise', re.I)
DIM = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

def get(params):
    for i in range(6):
        try:
            return json.load(urllib.request.urlopen(urllib.request.Request(API + urllib.parse.urlencode(params), headers=UA), timeout=50))
        except Exception as e:
            print('retry', e, flush=True); time.sleep(5 + 10 * i)
    return {}

def one(v):
    return (v[0] if isinstance(v, list) and v else v) or ''

WANT = ['National Archives of the Netherlands', 'Rijksmuseum', 'Digital Memory of Catalonia', 'The Dutch Olympic Committee, Dutch Sports Federation',
        'National Academic Library and Information System Foundation', 'Estonian History Museum', 'Regional Archive Nijmegen', 'Museum of World Culture',
        'Nationalmuseum, Sweden', 'Finnish Heritage Agency', 'National Library of France', 'Wellcome Collection', 'Museum of Gothenburg', 'Postmuseum']
NOT = ' AND NOT DATA_PROVIDER:("Swedish National Heritage Board" OR "Royal Botanic Garden Edinburgh" OR "Naturalis Biodiversity Center" OR "Meise Botanic Garden" OR "Upplands Museum")'

def day(md):
    q = '(proxy_dcterms_created:*-%s OR proxy_dc_date:*-%s)' % (md, md)
    base = [('wskey', 'api2demo'), ('qf', 'TYPE:IMAGE'), ('qf', RIGHTS), ('profile', 'rich')]
    items, seen, total = [], set(), None
    def take(j):
        for i in j.get('items', []):
            if not i.get('edmIsShownBy') or i['id'] in seen or SKIP.search(one(i.get('dataProvider'))): continue
            seen.add(i['id'])
            items.append({'id': i['id'], 'title': ' / '.join(i.get('title', []))[:200], 'provider': one(i.get('dataProvider')), 'country': one(i.get('country')),
                          'rights': one(i.get('rights')), 'creator': ' / '.join(i.get('dcCreator', []))[:120],
                          'desc': ' '.join(i.get('dcDescription', []))[:500], 'img': one(i.get('edmIsShownBy')), 'preview': one(i.get('edmPreview')),
                          'page': i.get('guid', '').split('?')[0], 'when': ' / '.join(str(t.get('def', '')) for t in i.get('edmTimespanLabel', []))[:80]})
    # a random spread over every archive, then a few from archives that tend to hold news and documentary pictures
    j = get(base + [('query', q + NOT), ('rows', '100'), ('sort', 'random')]); total = j.get('totalResults'); take(j)
    # then one request across the archives that tend to hold news and documentary pictures
    t = time.time()
    take(get(base + [('query', q), ('qf', 'DATA_PROVIDER:(%s)' % ' OR '.join('"%s"' % p for p in WANT)), ('rows', '100'), ('sort', 'random')]))
    json.dump({'day': md, 'total': total, 'items': items}, open('cache/eu-%s.json' % md, 'w'), ensure_ascii=False)
    print(md, total, len(items), round(time.time() - t), 's', flush=True)

if __name__ == '__main__':
    a = sys.argv[1]; b = sys.argv[2] if len(sys.argv) > 2 else a
    for m in range(12):
        for d in range(1, DIM[m] + 1):
            md = '%02d-%02d' % (m + 1, d)
            if a <= md <= b and not os.path.exists('cache/eu-%s.json' % md): day(md)

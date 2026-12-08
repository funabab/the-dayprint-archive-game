"""The public-domain Commons harvest with fewer requests per day (no CC0 pass, nothing after 1989): about twice as fast.
Europeana (harvest_eu.py) covers the European archives instead. Usage: harvest_fast.py MM-DD"""
import sys, os, calendar, harvest
harvest.SPANS = [(1850, 1919), (1920, 1944), (1945, 1964), (1965, 1989)]
start = sys.argv[1]
for mm in range(1, 13):
    for dd in range(1, calendar.monthrange(2024, mm)[1] + 1):
        if '%02d-%02d' % (mm, dd) >= start: harvest.day(mm, dd)

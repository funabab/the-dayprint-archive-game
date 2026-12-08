"""Commons harvest for named days only. Usage: harvest_days.py MM-DD ..."""
import sys, harvest
harvest.SPANS = [(1850, 1919), (1920, 1944), (1945, 1964), (1965, 1989)]
for d in sys.argv[1:]:
    harvest.day(int(d[:2]), int(d[3:]))

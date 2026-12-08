"""Build the data files for the dashboards in review/.

The pages load a snapshot (review/data.js) so they open instantly and work on hosts
that can't call the City data portal. GitHub Actions runs this every day at 5am
Chicago time (.github/workflows/daily-data.yml).

Privacy work happens here: each victim is assigned to a census block group and a
community area, and coordinates, blocks, names and times are never written out.

Run from the project folder:
  python3 -I scripts/build_review_data.py          # refresh victims (daily job)
  python3 -I scripts/build_review_data.py --geo    # also rebuild boundaries (rarely needed)
"""
import json, os, sys, time, urllib.parse, urllib.request
from datetime import date, datetime, timezone

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'review')
API = 'https://data.cityofchicago.org/resource/gumc-mgzr.json'
CA_API = 'https://data.cityofchicago.org/resource/igwz-8jzy.json'
TIGER = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/tigerWMS_Current/MapServer/10/query'
HUB_TAG = 'CRED West Side'
EPOCH = date(2020, 1, 1)   # 2020 is kept so 2021 has a prior year to compare with
MIN_ROWS = 10000           # a smaller download means something went wrong; keep the old file

def get(url, params, tries=4):
    # The data portal sometimes times out or returns a brief error; wait and try again.
    req = urllib.request.Request(url + '?' + urllib.parse.urlencode(params), headers={'User-Agent': 'cred-dashboard'})
    for attempt in range(1, tries + 1):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.load(r)
        except Exception as e:
            if attempt == tries: raise
            wait = 30 * attempt
            print(f'Request failed ({e}); trying again in {wait}s ({attempt}/{tries - 1})', file=sys.stderr)
            time.sleep(wait)

# --- geometry helpers -------------------------------------------------------
def dp(pts, tol):
    """Douglas-Peucker line simplification."""
    if len(pts) < 3: return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1
    norm = (dx * dx + dy * dy) ** 0.5 or 1e-12
    best, idx = 0, 0
    for i in range(1, len(pts) - 1):
        d = abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / norm
        if d > best: best, idx = d, i
    if best <= tol: return [pts[0], pts[-1]]
    return dp(pts[:idx + 1], tol)[:-1] + dp(pts[idx:], tol)

def simplify_polys(polys, tol):
    out = []
    for poly in polys:
        rings = []
        for ring in poly:
            pts = [[round(x, 5), round(y, 5)] for x, y in ring]
            # Rings are closed (first point == last), which DP can't handle as one line: simplify two halves.
            mid = len(pts) // 2
            r = dp(pts[:mid + 1], tol)[:-1] + dp(pts[mid:], tol)
            if len(r) >= 4: rings.append(r)
        if rings: out.append(rings)
    return out

def in_ring(x, y, ring):
    inside, j = False, len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]; xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside

def in_polys(x, y, polys):
    return any(in_ring(x, y, p[0]) and not any(in_ring(x, y, h) for h in p[1:]) for p in polys)

def bbox(polys):
    xs = [p[0] for poly in polys for ring in poly for p in ring]
    ys = [p[1] for poly in polys for ring in poly for p in ring]
    return [min(xs), min(ys), max(xs), max(ys)]

def as_polys(geom):
    return [geom['coordinates']] if geom['type'] == 'Polygon' else geom['coordinates']

def read_js(name):
    with open(os.path.join(OUT, name)) as f:
        text = f.read()
    return json.loads(text[text.index('=') + 1:].strip().rstrip(';'))

def write_js(name, var, comment, obj):
    tmp = os.path.join(OUT, name + '.tmp')
    with open(tmp, 'w') as f:
        f.write(f'/* {comment} */\nwindow.{var} = ' + json.dumps(obj, separators=(',', ':')) + ';\n')
    os.replace(tmp, os.path.join(OUT, name))

# --- boundaries (only with --geo) ---------------------------------------------
def build_geo():
    print('Fetching community areas…')
    cas = [{'name': f['community'].upper(), 'polys': simplify_polys(as_polys(f['the_geom']), 0.0002)}
           for f in get(CA_API, {'$limit': '100'})]
    cas.sort(key=lambda c: c['name'])
    print('Fetching block groups…')
    raw = get(TIGER, {
        'geometry': '-87.945,41.643,-87.523,42.024', 'geometryType': 'esriGeometryEnvelope', 'inSR': '4326',
        'spatialRel': 'esriSpatialRelIntersects', 'where': "STATE='17' AND COUNTY='031'",
        'outFields': 'GEOID,TRACT,BLKGRP', 'outSR': '4326', 'geometryPrecision': '5',
        'maxAllowableOffset': '0.0001', 'f': 'geojson',
    })
    bgs = []
    for f in raw['features']:
        if not f['geometry']: continue
        polys = simplify_polys(as_polys(f['geometry']), 0.00005)
        if not polys: continue
        # Keep block groups whose center sits inside the city (drops suburbs in the bounding box).
        x0, y0, x1, y1 = bbox(polys)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        if not any(in_polys(cx, cy, c['polys']) for c in cas) and not any(in_polys(*polys[0][0][0], c['polys']) for c in cas):
            continue
        p = f['properties']
        bgs.append({'geoid': p['GEOID'], 'tract': p['TRACT'], 'bg': p['BLKGRP'], 'bbox': [round(v, 5) for v in (x0, y0, x1, y1)], 'polys': polys})
    print(f'  {len(cas)} community areas, {len(bgs)} block groups')
    geo = {'areas': cas, 'blockGroups': bgs}
    write_js('geo.js', 'DASH_GEO', 'Community areas (City of Chicago) and 2020 Census block groups (US Census TIGERweb), simplified.', geo)
    return geo

geo = build_geo() if '--geo' in sys.argv else read_js('geo.js')
bgs = geo['blockGroups']

# Grid index so each point only tests nearby block groups.
CELL = 0.01
cell = lambda v: int(v // CELL)
grid = {}
for i, b in enumerate(bgs):
    x0, y0, x1, y1 = b['bbox']
    for gx in range(cell(x0), cell(x1) + 1):
        for gy in range(cell(y0), cell(y1) + 1):
            grid.setdefault((gx, gy), []).append(i)

def bg_of(x, y):
    near = []
    for i in grid.get((cell(x), cell(y)), []):
        x0, y0, x1, y1 = bgs[i]['bbox']
        if x0 <= x <= x1 and y0 <= y <= y1:
            if in_polys(x, y, bgs[i]['polys']): return i
            near.append(i)
    # Simplified outlines leave hairline gaps between neighbors: fall back to the
    # block group whose center is closest, among those whose box holds the point.
    if near:
        center = lambda b: ((b['bbox'][0] + b['bbox'][2]) / 2, (b['bbox'][1] + b['bbox'][3]) / 2)
        return min(near, key=lambda i: (center(bgs[i])[0] - x) ** 2 + (center(bgs[i])[1] - y) ** 2)
    return -1

# --- victims ----------------------------------------------------------------
print('Fetching victims…')
rows = get(API, {
    '$select': 'date,victimization_primary,gunshot_injury_i,victimization_iucr_secondary,'
               'location_description,age,community_area,street_outreach_organization,latitude,longitude',
    '$where': f"date >= '{EPOCH.isoformat()}T00:00:00'",
    '$order': 'date',
    '$limit': '200000',
})
print(f'  {len(rows)} victims')
if len(rows) < MIN_ROWS:
    sys.exit(f'Only {len(rows)} rows came back (expected at least {MIN_ROWS}). Keeping the existing data.js.')

dicts = {k: [] for k in ('offense', 'location', 'age', 'area')}
lookup = {k: {} for k in dicts}
def code(kind, value):
    value = value or 'UNKNOWN'
    if value not in lookup[kind]:
        lookup[kind][value] = len(dicts[kind]); dicts[kind].append(value)
    return lookup[kind][value]

cols = {k: [] for k in ('day', 'homicide', 'shot', 'offense', 'location', 'age', 'area', 'hub', 'bg')}
latest, unplaced = None, 0
for r in rows:
    d = datetime.fromisoformat(r['date'][:19])
    latest = max(latest or d, d)
    cols['day'].append((d.date() - EPOCH).days)
    cols['homicide'].append(1 if r.get('victimization_primary') == 'HOMICIDE' else 0)
    cols['shot'].append(1 if r.get('gunshot_injury_i') == 'YES' else 0)
    cols['offense'].append(code('offense', r.get('victimization_iucr_secondary')))
    cols['location'].append(code('location', r.get('location_description')))
    cols['age'].append(code('age', r.get('age')))
    cols['area'].append(code('area', r.get('community_area')))
    cols['hub'].append(1 if HUB_TAG in (r.get('street_outreach_organization') or '') else 0)
    b = bg_of(float(r['longitude']), float(r['latitude'])) if r.get('latitude') and r.get('longitude') else -1
    unplaced += b < 0
    cols['bg'].append(b)
print(f'  {unplaced} victims without a block group (no coordinates or outside the city)')

meta = {'asOf': latest.date().isoformat(), 'built': datetime.now(timezone.utc).isoformat(timespec='minutes'),
        'epoch': EPOCH.isoformat(), 'count': len(rows), 'hubTag': HUB_TAG,
        'source': 'City of Chicago Data Portal, Violence Reduction - Victims of Homicides and Non-Fatal Shootings (gumc-mgzr)'}
write_js('data.js', 'DASH_DATA', 'Snapshot built by scripts/build_review_data.py. No names, blocks, coordinates or times.',
         {'meta': meta, 'dicts': dicts, 'cols': cols})
write_js('meta.js', 'DASH_META', 'Data date and build time, for pages that only need to show them.', meta)
print('Done. Latest incident:', meta['asOf'])

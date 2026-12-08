/* Shared engine for the dashboards (v1-bold, v2-report, v3-tv).
   Every version reads the same data through these functions, so the numbers always
   match and only layout and styling differ. Colors come from each page's CSS custom
   properties: --series-1, --series-2, --text-*, --grid, --baseline, --hover-wash,
   --map-none, --map-edge, --map-outline, and the ramp passed to renderMap.

   Data: review/data.js is a snapshot rebuilt every day at 5am Chicago time.
   Dash.refresh() tops it up from the City data portal on demand (works where the
   page may call other sites, e.g. GitHub Pages; not inside a claude.ai artifact). */
(function () {
  'use strict';
  const D = window.DASH_DATA, G = window.DASH_GEO;
  const API = 'https://data.cityofchicago.org/resource/gumc-mgzr.json';
  const TYPES = ['Non-fatal shooting', 'Homicide']; // stack order, bottom to top
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const FIRST_YEAR = 2021;
  const fmt = n => n.toLocaleString('en-US');
  const title = s => (s || 'Unknown').toLowerCase().replace(/(^|[\s\-\/(])\w/g, c => c.toUpperCase());
  const fmtDay = d => d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const fmtShort = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  /* ---------- data ---------- */
  const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const endOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
  const epoch = parseDay(D.meta.epoch);
  let asOf = endOfDay(parseDay(D.meta.asOf));
  let refreshedAt = null;
  const c = D.cols, dict = D.dicts;
  const offenses = dict.offense.map(title), locations = dict.location.map(title);
  let rows = c.day.map((day, i) => ({
    date: new Date(epoch.getFullYear(), epoch.getMonth(), epoch.getDate() + day),
    type: c.homicide[i] ? 'Homicide' : 'Non-fatal shooting',
    shot: !!c.shot[i],
    offense: offenses[c.offense[i]],
    location: locations[c.location[i]],
    age: dict.age[c.age[i]],
    area: dict.area[c.area[i]],
    hub: !!c.hub[i],
    bg: c.bg[i]
  }));

  const AREAS = G.areas.map(a => a.name);
  const SCOPES = [
    // CRED sites count whole neighborhoods (community areas), not just the blocks a site covers.
    { id: 'west', label: 'CRED West', short: 'CRED West', note: 'All of North Lawndale', areas: ['NORTH LAWNDALE'], outline: ['NORTH LAWNDALE'] },
    { id: 'south', label: 'CRED South', short: 'CRED South', note: 'Roseland, West Pullman and Pullman combined', areas: ['ROSELAND', 'WEST PULLMAN', 'PULLMAN'], outline: ['ROSELAND', 'WEST PULLMAN', 'PULLMAN'] },
    { id: 'hub', label: 'Westside Hub 3', short: 'Hub 3', note: 'CRED West Side outreach zone in North Lawndale', outline: ['NORTH LAWNDALE'], hubArea: 'NORTH LAWNDALE' },
    { id: 'city', label: 'All of Chicago', short: 'Chicago', note: 'All 77 community areas' },
    ...AREAS.map(a => ({ id: 'ca:' + a, label: title(a), short: title(a), note: 'Community area', area: a, outline: [a] }))
  ];
  const scopeById = id => SCOPES.find(s => s.id === id) || SCOPES[0];
  const scopeCache = new Map();
  function scopeRows(id) {
    if (!scopeCache.has(id)) {
      const s = scopeById(id);
      scopeCache.set(id, s.areas ? rows.filter(r => s.areas.includes(r.area)) : s.id === 'hub' ? rows.filter(r => r.hub) : s.id === 'city' ? rows : rows.filter(r => r.area === s.area));
    }
    return scopeCache.get(id);
  }

  /* ---------- periods: one button per full year since 2021, then this year to date ---------- */
  function ranges() {
    const Y = asOf.getFullYear(), out = [];
    for (let y = FIRST_YEAR; y < Y; y++) out.push({ id: `y${y}`, label: `${y}`, period: `${y}`, inPeriod: `in ${y}`, prior: `${y - 1}`, year: y });
    out.push({ id: 'ytd', label: `${Y} YTD`, period: `${Y} so far`, inPeriod: `in ${Y} so far`, prior: `the same period of ${Y - 1}`, year: Y, ytd: true });
    return out;
  }
  const TYPE_OPTS = [
    { id: 'all', label: 'All victims', noun: ['victim of a shooting or homicide', 'victims of shootings and homicides'] },
    { id: 'Homicide', label: 'Homicides', noun: ['homicide', 'homicides'] },
    { id: 'Non-fatal shooting', label: 'Non-fatal shootings', noun: ['non-fatal shooting victim', 'non-fatal shooting victims'] }
  ];
  const rangeById = id => ranges().find(r => r.id === id) || ranges()[ranges().length - 1];
  function rangeBounds(range) {
    if (range.ytd) return [new Date(range.year, 0, 1), asOf];
    return [new Date(range.year, 0, 1), new Date(range.year, 11, 31, 23, 59, 59)];
  }
  function priorBounds(range) {
    const [s, e] = rangeBounds(range);
    const back = d => new Date(d.getFullYear() - 1, d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
    return [back(s), back(e)];
  }
  const inside = (r, [s, e]) => r.date >= s && r.date <= e;
  const ofTypeFn = type => r => type === 'all' || r.type === type;
  const daysBetween = (later, earlier) => Math.round((new Date(later.getFullYear(), later.getMonth(), later.getDate()) - new Date(earlier.getFullYear(), earlier.getMonth(), earlier.getDate())) / 864e5);

  /* ---------- the view model every version renders from ---------- */
  function view(state) {
    const scope = scopeById(state.scope);
    const range = rangeById(state.range);
    const typeOpt = TYPE_OPTS.find(t => t.id === state.type) || TYPE_OPTS[0];
    const scoped = scopeRows(scope.id);
    const bounds = rangeBounds(range), prior = priorBounds(range);
    const ofType = ofTypeFn(typeOpt.id);
    const cur = scoped.filter(r => inside(r, bounds) && ofType(r));
    const prev = scoped.filter(r => inside(r, prior) && ofType(r));

    const count = (rs, f) => rs.filter(f).length;
    const hom = r => r.type === 'Homicide', nfs = r => r.type === 'Non-fatal shooting', youth = r => r.age === '0-19';
    const kpis = [
      { id: 'total', label: 'Total victims', value: cur.length, prev: prev.length },
      { id: 'hom', label: 'Homicides', value: count(cur, hom), prev: count(prev, hom) },
      { id: 'nfs', label: 'Non-fatal shootings', value: count(cur, nfs), prev: count(prev, nfs) },
      { id: 'youth', label: 'Victims under 20', value: count(cur, youth), prev: count(prev, youth) }
    ];

    // Days since: the latest incident in this place, whatever the filters say, counted to the data date.
    const lastOf = f => { for (let i = scoped.length - 1; i >= 0; i--) if (f(scoped[i])) return scoped[i].date; return null; };
    const lastShot = lastOf(r => r.shot), lastHom = lastOf(hom);
    const daysSince = {
      shooting: { days: lastShot ? daysBetween(asOf, lastShot) : null, date: lastShot },
      homicide: { days: lastHom ? daysBetween(asOf, lastHom) : null, date: lastHom }
    };

    // Monthly buckets for the selected year.
    const buckets = [];
    const lastMonth = range.ytd ? asOf.getMonth() : 11;
    for (let mo = 0; mo <= lastMonth; mo++) {
      const b = { key: mo, label: mo === 0 ? `Jan '${String(range.year).slice(2)}` : MONTHS[mo], long: `${MONTHS[mo]} ${range.year}${range.ytd && mo === lastMonth ? ' (to date)' : ''}`, first: mo === 0, total: 0 };
      TYPES.forEach(t => b[t] = 0);
      buckets.push(b);
    }
    cur.forEach(r => { const b = buckets[r.date.getMonth()]; if (b) { b[r.type]++; b.total++; } });

    const tally = key => {
      const m = new Map();
      cur.forEach(r => m.set(r[key], (m.get(r[key]) || 0) + 1));
      let list = [...m].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
      if (list.length > 7) list = [...list.slice(0, 6), { name: 'Other', n: list.slice(6).reduce((s, x) => s + x.n, 0) }];
      return list;
    };

    const areas = areaStats(bounds, prior, ofType);
    const ranked = [...areas].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((a, i) => ({ ...a, rank: i + 1 }));
    const areaCounts = new Map(areas.map(a => [a.key, a.n]));

    const bgCounts = new Map();
    cur.forEach(r => r.bg >= 0 && bgCounts.set(r.bg, (bgCounts.get(r.bg) || 0) + 1));
    const footprint = new Set(scoped.map(r => r.bg).filter(b => b >= 0));

    const vm = { state, scope, range, typeOpt, cur, prev, kpis, daysSince, buckets,
      offense: tally('offense'), location: tally('location'), areas, ranked, areaCounts, bgCounts, footprint, asOf };
    vm.takeaways = takeaways(vm);
    return vm;
  }

  // Per community area figures for one period and type: used by the ranking, the city map and the all-77 table.
  function areaStats(bounds, prior, ofType) {
    const m = new Map(AREAS.map(a => [a, { key: a, name: title(a), n: 0, prev: 0, hom: 0, nfs: 0, youth: 0, lastShot: null }]));
    rows.forEach(r => {
      const a = m.get(r.area);
      if (!a) return;
      if (r.shot) a.lastShot = r.date; // rows are in date order, so the last one wins
      if (!ofType(r)) return;
      if (inside(r, bounds)) { a.n++; r.type === 'Homicide' ? a.hom++ : a.nfs++; if (r.age === '0-19') a.youth++; }
      else if (inside(r, prior)) a.prev++;
    });
    return [...m.values()].map(a => ({ ...a, change: a.prev ? (a.n - a.prev) / a.prev : null, daysSince: a.lastShot ? daysBetween(asOf, a.lastShot) : null }));
  }

  /* ---------- plain-language takeaways ---------- */
  function takeaways(vm) {
    const { scope, range, typeOpt, kpis, daysSince, buckets, ranked, cur } = vm;
    const out = [];
    const total = kpis[0];
    const noun = n => typeOpt.noun[n === 1 ? 0 : 1];
    let first = `${scope.label} had ${fmt(total.value)} ${noun(total.value)} ${range.inPeriod}`;
    const d = total.value - total.prev;
    if (d === 0) first += `, the same as ${range.prior}.`;
    else if (total.prev === 0) first += `, up from none in ${range.prior}.`;
    else first += `, ${Math.abs(Math.round(d / total.prev * 100))}% ${d < 0 ? 'fewer' : 'more'} than ${range.prior} (${fmt(total.prev)}).`;
    out.push({ text: first, tone: d < 0 ? 'good' : d > 0 ? 'bad' : 'neutral' });

    const ds = daysSince.shooting;
    if (ds.date) out.push({ text: ds.days === 0 ? `The most recent shooting was on ${fmtDay(ds.date)}, the latest day in the data.` : `The last shooting was ${fmt(ds.days)} ${ds.days === 1 ? 'day' : 'days'} before the latest data, on ${fmtDay(ds.date)}.`, tone: 'neutral' });

    if (scope.id === 'city') {
      const top = ranked[0], sum = ranked.reduce((s, r) => s + r.n, 0);
      if (top && top.n) out.push({ text: `${top.name} had the most, with ${fmt(top.n)} (${Math.round(top.n / sum * 100)}% of the city total). The top 5 community areas account for ${Math.round(ranked.slice(0, 5).reduce((s, r) => s + r.n, 0) / sum * 100)}%.`, tone: 'neutral' });
    } else if (scope.area) {
      const me = ranked.find(r => r.key === scope.area);
      if (me) out.push({ text: me.n ? `${scope.label} ranks #${me.rank} of 77 community areas for ${noun(2)} ${range.inPeriod}.` : `${scope.label} had none ${range.inPeriod}.`, tone: 'neutral' });
    } else if (cur.length) {
      const youth = kpis[3].value;
      out.push({ text: `${fmt(youth)} of ${fmt(cur.length)} ${youth === 1 ? 'was' : 'were'} under 20.`, tone: 'neutral' });
    }

    const peak = buckets.reduce((a, b) => (b.total > (a ? a.total : -1) ? b : a), null);
    if (peak && peak.total > 0 && buckets.length > 2) out.push({ text: `The highest month was ${peak.long.replace(' (to date)', '')} with ${fmt(peak.total)}.`, tone: 'neutral' });
    return out;
  }

  /* ---------- refresh from the City data portal ---------- */
  let bgIndex = null;
  function buildBgIndex() {
    const CELL = 0.01, cell = v => Math.floor(v / CELL), grid = new Map();
    G.blockGroups.forEach((b, i) => {
      const [x0, y0, x1, y1] = b.bbox;
      for (let gx = cell(x0); gx <= cell(x1); gx++) for (let gy = cell(y0); gy <= cell(y1); gy++) {
        const k = gx + ',' + gy; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
      }
    });
    const inRing = (x, y, ring) => { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) ins = !ins; } return ins; };
    const inPolys = (x, y, polys) => polys.some(p => inRing(x, y, p[0]) && !p.slice(1).some(h => inRing(x, y, h)));
    return (x, y) => {
      if (!isFinite(x) || !isFinite(y)) return -1;
      const near = [];
      for (const i of grid.get(cell(x) + ',' + cell(y)) || []) {
        const [x0, y0, x1, y1] = G.blockGroups[i].bbox;
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1) { if (inPolys(x, y, G.blockGroups[i].polys)) return i; near.push(i); }
      }
      // Same fallback as the build script: simplified outlines leave hairline gaps.
      const dist = i => { const [x0, y0, x1, y1] = G.blockGroups[i].bbox; return ((x0 + x1) / 2 - x) ** 2 + ((y0 + y1) / 2 - y) ** 2; };
      return near.length ? near.reduce((a, b) => dist(a) <= dist(b) ? a : b) : -1;
    };
  }

  // Replaces the last two weeks of the snapshot with what the City has now (cases get updated after the fact).
  async function refresh() {
    const cutoff = new Date(asOf.getFullYear(), asOf.getMonth(), asOf.getDate() - 14);
    const iso = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}T00:00:00`;
    const params = new URLSearchParams({
      // Coordinates are only used here to find the block group; they are never shown or kept.
      $select: 'date,victimization_primary,gunshot_injury_i,victimization_iucr_secondary,location_description,age,community_area,street_outreach_organization,latitude,longitude',
      $where: `date >= '${iso}'`, $order: 'date', $limit: '50000'
    });
    const res = await fetch(`${API}?${params}`);
    if (!res.ok) throw new Error(`The City data portal answered ${res.status}`);
    const raw = await res.json();
    if (!Array.isArray(raw)) throw new Error('The City data portal sent something unexpected');
    bgIndex = bgIndex || buildBgIndex();
    const fresh = raw.map(r => ({
      date: new Date(r.date),
      type: r.victimization_primary === 'HOMICIDE' ? 'Homicide' : 'Non-fatal shooting',
      shot: r.gunshot_injury_i === 'YES',
      offense: title(r.victimization_iucr_secondary || 'UNKNOWN'),
      location: title(r.location_description || 'UNKNOWN'),
      age: r.age || 'UNKNOWN',
      area: r.community_area || 'UNKNOWN',
      hub: (r.street_outreach_organization || '').includes(D.meta.hubTag),
      bg: bgIndex(parseFloat(r.longitude), parseFloat(r.latitude))
    }));
    const before = rows.filter(r => r.date >= cutoff).length;
    rows = rows.filter(r => r.date < cutoff).concat(fresh);
    const latest = fresh.length ? fresh[fresh.length - 1].date : null;
    const oldAsOf = asOf;
    if (latest && latest > asOf) asOf = endOfDay(latest);
    scopeCache.clear();
    refreshedAt = new Date();
    return { added: fresh.length - before, newer: asOf > oldAsOf, asOf };
  }

  function mountRefresh(el, onDone) {
    el.replaceChildren();
    el.classList.add('dash-refresh');
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'dash-refresh-btn'; btn.textContent = 'Refresh data';
    const status = document.createElement('span'); status.className = 'dash-refresh-status'; status.setAttribute('role', 'status');
    const say = () => {
      status.textContent = refreshedAt
        ? `Data through ${fmtShort(asOf)} · checked ${refreshedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
        : `Data through ${fmtShort(asOf)} · updates daily at 5am`;
    };
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Checking…';
      try {
        const r = await refresh();
        say();
        if (!r.newer && r.added <= 0) status.textContent += ' · no new incidents';
        onDone && onDone();
      } catch (e) {
        status.textContent = `Couldn't reach the City data portal, so this shows data through ${fmtShort(asOf)}. Try again later.`;
      } finally { btn.disabled = false; btn.textContent = 'Refresh data'; }
    });
    say();
    el.append(btn, status);
  }

  /* ---------- tooltip ---------- */
  let tip;
  function showTip(ev, head, items) {
    if (!tip) { tip = document.createElement('div'); tip.className = 'dash-tip'; tip.setAttribute('role', 'status'); document.body.append(tip); }
    tip.replaceChildren();
    const t = document.createElement('div'); t.className = 'dash-tip-head'; t.textContent = head; tip.append(t);
    items.forEach(([name, v, color]) => {
      const r = document.createElement('div'); r.className = 'dash-tip-row';
      const k = document.createElement('i'); k.className = 'dash-tip-key'; k.style.background = color || 'transparent';
      const b = document.createElement('b'); b.textContent = typeof v === 'number' ? fmt(v) : v;
      const s = document.createElement('span'); s.textContent = name;
      r.append(k, b, s); tip.append(r);
    });
    tip.hidden = false;
    let x, y;
    if (ev.clientX != null && ev.type !== 'focus') { x = ev.clientX; y = ev.clientY; }
    else { const bb = ev.target.getBoundingClientRect(); x = bb.left + bb.width / 2; y = bb.top + 30; }
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.min(window.innerWidth - w - 8, Math.max(8, x + 14))}px`;
    tip.style.top = `${y - h - 12 < 8 ? y + 16 : y - h - 12}px`;
  }
  const hideTip = () => { if (tip) tip.hidden = true; };

  /* ---------- controls ---------- */
  function placeSelect(id, value, onPick, opts = {}) {
    const sel = document.createElement('select'); sel.id = id;
    if (opts.label) sel.setAttribute('aria-label', opts.label);
    const g1 = document.createElement('optgroup'); g1.label = 'Views';
    const g2 = document.createElement('optgroup'); g2.label = 'Community areas';
    SCOPES.forEach(s => {
      const o = document.createElement('option'); o.value = s.id; o.textContent = s.label;
      (s.id.startsWith('ca:') ? g2 : g1).append(o);
    });
    sel.append(g1, g2); sel.value = value;
    sel.addEventListener('change', () => onPick(sel.value));
    return sel;
  }

  function mountControls(el, state, onChange) {
    el.replaceChildren();
    const wrapSel = document.createElement('label'); wrapSel.className = 'dash-scope';
    const lab = document.createElement('span'); lab.textContent = 'Place'; lab.className = 'dash-scope-label';
    const sel = placeSelect('dash-scope', state.scope, v => { state.scope = v; onChange(); });
    wrapSel.append(lab, sel);
    el.append(wrapSel);
    const segs = {};
    const seg = (key, opts, aria) => {
      const g = document.createElement('div'); g.className = 'dash-seg'; g.setAttribute('role', 'group'); g.setAttribute('aria-label', aria);
      opts.forEach(o => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = o.label; b.dataset.v = o.id;
        b.setAttribute('aria-pressed', String(state[key] === o.id));
        b.addEventListener('click', () => { state[key] = o.id; sync(); onChange(); });
        g.append(b);
      });
      segs[key] = g;
      el.append(g);
    };
    const sync = () => Object.entries(segs).forEach(([key, g]) => g.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === state[key]))));
    seg('range', ranges(), 'Year');
    seg('type', TYPE_OPTS, 'Victim type');
    return { setScope(id) { sel.value = id; }, sync };
  }

  function mountVersions(el, current) {
    const versions = [['v1-bold.html', '1', 'Bold black'], ['v2-report.html', '2', 'Clean report'], ['v3-tv.html', '3', 'TV screen']];
    el.replaceChildren();
    const home = document.createElement('a'); home.href = 'index.html'; home.textContent = 'All versions'; home.className = 'dash-ver-home';
    el.append(home);
    versions.forEach(([href, n, name]) => {
      const a = document.createElement('a'); a.href = href;
      const num = document.createElement('b'); num.textContent = n;
      a.append(num, ` ${name}`);
      if (href.startsWith(current)) a.setAttribute('aria-current', 'page');
      el.append(a);
    });
  }

  /* ---------- small renderers ---------- */
  function deltaParts(value, prev, range) {
    if (prev == null) return null;
    const d = value - prev;
    if (d === 0) return { dir: 'same', text: 'No change', rest: ` vs ${range.prior} (${fmt(prev)})` };
    const pct = prev ? ` (${d > 0 ? '+' : ''}${Math.round(d / prev * 100)}%)` : '';
    return { dir: d > 0 ? 'up' : 'down', text: `${d > 0 ? '▲ +' : '▼ '}${fmt(d)}${pct}`, rest: ` vs ${range.prior} (${fmt(prev)})` };
  }
  function renderDelta(el, value, prev, range, opts = {}) {
    el.replaceChildren();
    const p = deltaParts(value, prev, range);
    if (!p) return;
    const s = document.createElement('span'); s.className = `dash-delta-${p.dir}`; s.textContent = p.text;
    el.append(s, opts.short ? ` vs ${fmt(prev)}` : p.rest);
  }

  function renderBars(el, list, opts = {}) {
    el.replaceChildren();
    el.classList.add('dash-bars');
    if (!list.length || !list.some(x => x.n)) {
      const p = document.createElement('div'); p.className = 'dash-empty'; p.textContent = 'No victims in this period.'; el.append(p); return;
    }
    const max = Math.max(...list.map(x => x.n), 1);
    list.forEach(item => {
      const nm = document.createElement('div'); nm.className = 'dash-bar-name'; nm.textContent = opts.rank ? `${item.rank}. ${item.name}` : item.name;
      const tr = document.createElement('div'); tr.className = 'dash-bar-track';
      const bar = document.createElement('div'); bar.className = 'dash-bar';
      bar.style.width = `calc((100% - 48px) * ${item.n / max})`;
      const num = document.createElement('div'); num.className = 'dash-bar-num'; num.textContent = fmt(item.n);
      if (opts.highlight && item.key === opts.highlight) { nm.classList.add('is-current'); tr.classList.add('is-current'); }
      tr.append(bar, num);
      el.append(nm, tr);
    });
  }

  function rankList(vm, n = 10) {
    const top = vm.ranked.slice(0, n);
    const mine = vm.scope.area || vm.scope.hubArea;
    if (mine && !top.some(r => r.key === mine)) top.push(vm.ranked.find(r => r.key === mine));
    return top;
  }

  function renderTable(el, vm) {
    el.replaceChildren();
    const table = document.createElement('table'); table.className = 'dash-table';
    const thead = document.createElement('thead'), tr = document.createElement('tr');
    ['Month', 'Homicides', 'Non-fatal shootings', 'Total victims'].forEach((h, i) => {
      const th = document.createElement('th'); th.textContent = h; th.scope = 'col'; if (i) th.className = 'num'; tr.append(th);
    });
    thead.append(tr);
    const tbody = document.createElement('tbody');
    [...vm.buckets].reverse().forEach(b => {
      const r = document.createElement('tr');
      const th = document.createElement('th'); th.scope = 'row'; th.textContent = b.long; r.append(th);
      [b['Homicide'], b['Non-fatal shooting'], b.total].forEach(v => { const td = document.createElement('td'); td.className = 'num'; td.textContent = fmt(v); r.append(td); });
      tbody.append(r);
    });
    table.append(thead, tbody);
    el.append(table);
  }

  /* ---------- all 77 community areas: sortable table ---------- */
  const AREA_COLS = [
    { key: 'name', label: 'Community area', type: 'text' },
    { key: 'n', label: 'Victims' },
    { key: 'change', label: 'Change' },
    { key: 'hom', label: 'Homicides' },
    { key: 'nfs', label: 'Non-fatal shootings' },
    { key: 'youth', label: 'Under 20' },
    { key: 'daysSince', label: 'Days since last shooting' }
  ];
  const areaSort = new WeakMap();
  function renderAreaTable(el, vm, opts = {}) {
    const st = areaSort.get(el) || { key: 'n', dir: -1, q: '' };
    areaSort.set(el, st);
    el.replaceChildren();
    el.classList.add('dash-areas');

    const tools = document.createElement('div'); tools.className = 'dash-areas-tools';
    const search = document.createElement('input'); search.type = 'search'; search.id = (el.id || 'areas') + '-find';
    search.placeholder = 'Find a community area'; search.setAttribute('aria-label', 'Find a community area'); search.value = st.q;
    const note = document.createElement('span'); note.className = 'dash-areas-note';
    note.textContent = `${vm.typeOpt.label}, ${vm.range.period}. Change is vs ${vm.range.prior}. Select a row to open it.`;
    tools.append(search, note);

    const scroll = document.createElement('div'); scroll.className = 'dash-areas-scroll';
    const table = document.createElement('table'); table.className = 'dash-table dash-areas-table';
    const thead = document.createElement('thead'), hr = document.createElement('tr');
    AREA_COLS.forEach(col => {
      const th = document.createElement('th'); th.scope = 'col'; if (col.type !== 'text') th.className = 'num';
      th.setAttribute('aria-sort', st.key === col.key ? (st.dir > 0 ? 'ascending' : 'descending') : 'none');
      const b = document.createElement('button'); b.type = 'button'; b.className = 'dash-sort';
      b.textContent = col.label + (st.key === col.key ? (st.dir > 0 ? ' ▲' : ' ▼') : '');
      b.addEventListener('click', () => {
        if (st.key === col.key) st.dir = -st.dir; else { st.key = col.key; st.dir = col.type === 'text' ? 1 : -1; }
        renderAreaTable(el, vm, opts);
        const again = el.querySelector(`th:nth-child(${AREA_COLS.indexOf(col) + 1}) button`); if (again) again.focus();
      });
      th.append(b); hr.append(th);
    });
    thead.append(hr);
    const tbody = document.createElement('tbody');
    const current = vm.scope.area || vm.scope.hubArea;
    const val = (a, k) => a[k] == null ? (st.dir > 0 ? Infinity : -Infinity) : a[k];
    const sorted = [...vm.areas].sort((a, b) => st.key === 'name' ? st.dir * a.name.localeCompare(b.name) : st.dir * (val(a, st.key) - val(b, st.key)) || a.name.localeCompare(b.name));
    const fill = () => {
      tbody.replaceChildren();
      const q = st.q.trim().toLowerCase();
      sorted.filter(a => !q || a.name.toLowerCase().includes(q)).forEach(a => {
        const tr = document.createElement('tr'); tr.tabIndex = 0;
        if (a.key === current) tr.className = 'is-current';
        const th = document.createElement('th'); th.scope = 'row'; th.textContent = a.name; tr.append(th);
        const ch = a.change == null ? (a.n ? 'New' : '–') : `${a.change > 0 ? '+' : a.change < 0 ? '−' : ''}${Math.abs(Math.round(a.change * 100))}%`;
        [[fmt(a.n)], [ch, a.change > 0 || (a.change == null && a.n) ? 'dash-delta-up' : a.change < 0 ? 'dash-delta-down' : ''], [fmt(a.hom)], [fmt(a.nfs)], [fmt(a.youth)], [a.daysSince == null ? '–' : fmt(a.daysSince)]]
          .forEach(([v, cls]) => { const td = document.createElement('td'); td.className = 'num'; const s = document.createElement('span'); if (cls) s.className = cls; s.textContent = v; td.append(s); tr.append(td); });
        const open = () => opts.onPick && opts.onPick('ca:' + a.key);
        tr.addEventListener('click', open);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
        tr.setAttribute('aria-label', `${a.name}: ${fmt(a.n)} victims. Open its dashboard.`);
        tbody.append(tr);
      });
      if (!tbody.children.length) { const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = AREA_COLS.length; td.className = 'dash-empty'; td.textContent = 'No community area matches that name.'; tr.append(td); tbody.append(tr); }
    };
    search.addEventListener('input', () => { st.q = search.value; fill(); });
    fill();
    table.append(thead, tbody);
    scroll.append(table);
    el.append(tools, scroll);
  }

  /* ---------- trend chart: stacked columns ---------- */
  function niceTicks(max, count = 4) {
    const raw = max / count, mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const step = Math.max(1, [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= raw));
    const ticks = []; for (let v = 0; v < max + step; v += step) ticks.push(v);
    return ticks;
  }
  function roundTop(x, y, w, h, r) {
    if (h <= 0) return '';
    r = Math.min(r, h, w / 2);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }
  function renderTrend(el, vm, opts = {}) {
    const visible = TYPES.filter(t => vm.state.type === 'all' || t === vm.state.type);
    const color = { 'Non-fatal shooting': 'var(--series-1)', 'Homicide': 'var(--series-2)' };
    const W = Math.max(el.clientWidth, 200), H = opts.height || Math.max(el.clientHeight, 160);
    const m = { l: opts.compact ? 30 : 40, r: 6, t: 10, b: 24 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const buckets = vm.buckets;
    const ticks = niceTicks(Math.max(1, opts.max || 0, ...buckets.map(b => b.total)), opts.compact ? 3 : 4);
    const top = ticks[ticks.length - 1];
    const band = iw / buckets.length;
    const bw = Math.min(opts.maxBar || 28, Math.max(2, band * 0.66));
    const y = v => m.t + ih - v / top * ih;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', '100%'); svg.setAttribute('height', H);
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `Victims per month in ${vm.range.period}, stacked by type`);
    svg.classList.add('dash-trend');
    const add = (tag, attrs, parent = svg) => { const n = document.createElementNS(ns, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.append(n); return n; };
    ticks.forEach(t => {
      add('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), stroke: t === 0 ? 'var(--baseline)' : 'var(--grid)', 'stroke-width': 1 });
      add('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end', class: 'dash-axis' }).textContent = fmt(t);
    });
    const hl = add('rect', { x: 0, y: m.t, width: band, height: ih, fill: 'var(--hover-wash)', visibility: 'hidden' });
    const every = Math.max(1, Math.ceil((opts.labelGap || 40) / band));
    buckets.forEach((b, i) => {
      const x = m.l + band * i + (band - bw) / 2;
      let acc = 0;
      const segs = visible.filter(t => b[t] > 0);
      segs.forEach((t, si) => {
        const y0 = y(acc), y1 = y(acc + b[t]);
        const h = Math.max(0, y0 - y1 - (si > 0 ? 2 : 0)); // 2px gap between stacked segments
        add('path', { d: si === segs.length - 1 ? roundTop(x, y1, bw, h, 3) : `M${x},${y1}h${bw}v${h}h${-bw}z`, fill: color[t] });
        acc += b[t];
      });
      if (i % every === 0) add('text', { x: m.l + band * i + band / 2, y: H - 6, 'text-anchor': 'middle', class: 'dash-axis' }).textContent = opts.compact ? MONTHS[b.key][0] : b.label;
    });
    buckets.forEach((b, i) => {
      const hit = add('rect', { x: m.l + band * i, y: m.t, width: band, height: ih, fill: 'transparent', tabindex: 0 });
      hit.setAttribute('aria-label', `${b.long}: ${b.total} victims`);
      const show = ev => {
        hl.setAttribute('x', m.l + band * i); hl.setAttribute('visibility', 'visible');
        showTip(ev, (opts.place ? opts.place + ' · ' : '') + b.long, [['Total', b.total, null], ...visible.slice().reverse().map(t => [t, b[t], color[t]])]);
      };
      const hide = () => { hl.setAttribute('visibility', 'hidden'); hideTip(); };
      hit.addEventListener('pointermove', show); hit.addEventListener('focus', show);
      hit.addEventListener('pointerleave', hide); hit.addEventListener('blur', hide);
    });
    el.replaceChildren(svg);
  }

  /* ---------- year-to-date progress and the comparison with Chicago ---------- */
  // Every year counted over the same stretch of the calendar (Jan 1 to the latest data date),
  // so a partial year is never compared with a full one.
  const ytdLabel = () => `Jan 1–${MONTHS[asOf.getMonth()]} ${asOf.getDate()}`;
  function ytdRows(scopeId, type) {
    const f = ofTypeFn(type), scoped = scopeRows(scopeId);
    const m = asOf.getMonth(), d = asOf.getDate(), out = [];
    for (let y = FIRST_YEAR - 1; y <= asOf.getFullYear(); y++) {
      const b = [new Date(y, 0, 1), new Date(y, m, d, 23, 59, 59)];
      const r = { year: y, hom: 0, nfs: 0 };
      scoped.forEach(x => { if (inside(x, b) && f(x)) x.type === 'Homicide' ? r.hom++ : r.nfs++; });
      r.total = r.hom + r.nfs;
      out.push(r);
    }
    out.forEach((r, i) => { r.change = i && out[i - 1].total ? (r.total - out[i - 1].total) / out[i - 1].total : null; });
    return out.slice(1); // 2020 only serves as the prior year for 2021
  }
  const pct = v => v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 100))}%`;
  const pctWord = v => `${v < 0 ? 'down' : 'up'} ${Math.abs(Math.round(v * 100))}%`;
  const deltaSpan = v => { const s = document.createElement('span'); s.textContent = pct(v); if (v) s.className = v > 0 ? 'dash-delta-up' : 'dash-delta-down'; return s; };

  function renderYtdTable(el, vm) {
    el.replaceChildren();
    const place = ytdRows(vm.scope.id, vm.state.type);
    const withCity = vm.scope.id !== 'city';
    const city = withCity ? ytdRows('city', vm.state.type) : null;
    const table = document.createElement('table'); table.className = 'dash-table dash-ytd';
    const thead = document.createElement('thead');
    if (withCity) {
      const g = document.createElement('tr');
      [['', 1], [vm.scope.label, 2], ['All of Chicago', 2]].forEach(([t, n], i) => {
        const th = document.createElement('th'); th.colSpan = n; th.scope = 'colgroup'; th.textContent = t; if (i) th.className = 'dash-ytd-group'; g.append(th);
      });
      thead.append(g);
    }
    const hr = document.createElement('tr');
    ['Year', 'Total', 'vs year before', ...(withCity ? ['Total', 'vs year before'] : [])].forEach((h, i) => {
      const th = document.createElement('th'); th.scope = 'col'; th.textContent = h; if (i) th.className = 'num'; if (i === 3) th.classList.add('dash-ytd-split'); hr.append(th);
    });
    thead.append(hr);
    const tbody = document.createElement('tbody');
    place.forEach((r, i) => {
      const tr = document.createElement('tr'); if (r.year === asOf.getFullYear()) tr.className = 'is-current';
      const th = document.createElement('th'); th.scope = 'row'; th.textContent = r.year === asOf.getFullYear() ? `${r.year} (this year)` : r.year; tr.append(th);
      const cells = [fmt(r.total), deltaSpan(r.change)];
      if (withCity) cells.push(fmt(city[i].total), deltaSpan(city[i].change));
      cells.forEach((v, j) => { const td = document.createElement('td'); td.className = 'num'; if (j === 2) td.classList.add('dash-ytd-split'); td.append(v); tr.append(td); });
      tbody.append(tr);
    });
    table.append(thead, tbody);
    const scroll = document.createElement('div'); scroll.className = 'table-scroll'; scroll.append(table);
    el.append(scroll);
  }

  function renderVsCity(el, vm, opts = {}) {
    el.replaceChildren();
    el.classList.add('dash-vs');
    if (vm.scope.id === 'city') {
      const p = document.createElement('p'); p.className = 'dash-empty';
      p.textContent = 'Choose Westside Hub 3 or a community area in the Place menu to compare it with Chicago.';
      el.append(p); return;
    }
    const place = ytdRows(vm.scope.id, vm.state.type), city = ytdRows('city', vm.state.type);
    const now = place[place.length - 1], cityNow = city[city.length - 1], first = place[0], cityFirst = city[0];
    const name = vm.scope.label, thisYear = asOf.getFullYear();

    // Plain-language verdict: this year so far vs the same stretch of last year, then vs 2021.
    const lines = [];
    const p = now.change, c = cityNow.change;
    if (p != null && c != null) {
      let s;
      if (p < 0 && c < 0) s = p < c ? `${name} is ${pctWord(p)} from last year, a bigger drop than Chicago (${pctWord(c)}).` : p > c ? `${name} is ${pctWord(p)} from last year. Chicago dropped more (${pctWord(c)}).` : `${name} and Chicago are both ${pctWord(p)} from last year.`;
      else if (p < 0) s = `${name} is ${pctWord(p)} from last year while Chicago is ${pctWord(c)}.`;
      else if (c < 0) s = p === 0 ? `${name} is level with last year while Chicago is ${pctWord(c)}.` : `${name} is ${pctWord(p)} from last year while Chicago is ${pctWord(c)}.`;
      else s = p === 0 ? `${name} is level with last year; Chicago is ${pctWord(c)}.` : `${name} is ${pctWord(p)} from last year; Chicago is ${pctWord(c)}.`;
      lines.push(s);
    }
    if (first.total && cityFirst.total) lines.push(`Since ${FIRST_YEAR}, ${name} is ${pctWord((now.total - first.total) / first.total)} and Chicago is ${pctWord((cityNow.total - cityFirst.total) / cityFirst.total)} (${ytdLabel()} each year).`);
    const verdict = document.createElement('div'); verdict.className = 'dash-vs-verdict';
    lines.forEach(t => { const p = document.createElement('p'); p.textContent = t; verdict.append(p); });

    const stats = document.createElement('div'); stats.className = 'dash-vs-stats';
    const stat = (label, value, sub, cls) => {
      const d = document.createElement('div'); d.className = 'dash-vs-stat' + (cls ? ' ' + cls : '');
      const l = document.createElement('div'); l.className = 'dash-vs-label'; l.textContent = label;
      const v = document.createElement('div'); v.className = 'dash-vs-value'; v.append(value);
      const s = document.createElement('div'); s.className = 'dash-vs-sub'; s.textContent = sub;
      d.append(l, v, s); return d;
    };
    const share = t => cityNow.total ? t / cityNow.total : 0;
    stats.append(
      stat(name, deltaSpan(p), `${fmt(now.total)} this year vs ${fmt(place[place.length - 2].total)} last year`, 'is-place'),
      stat('All of Chicago', deltaSpan(c), `${fmt(cityNow.total)} this year vs ${fmt(city[city.length - 2].total)} last year`, 'is-city'),
      stat(`Share of Chicago's victims`, `${(share(now.total) * 100).toFixed(1)}%`, cityFirst.total ? `was ${(first.total / cityFirst.total * 100).toFixed(1)}% in ${FIRST_YEAR}` : '')
    );

    const head = document.createElement('div'); head.className = 'dash-vs-charthead';
    head.textContent = `Change since ${FIRST_YEAR}, ${ytdLabel()} each year`;
    const chart = document.createElement('div'); chart.className = 'dash-vs-chart';
    el.append(verdict, stats, head, chart);
    if (first.total < 20) {
      const n = document.createElement('div'); n.className = 'dash-vs-note';
      n.textContent = `${name} had ${fmt(first.total)} in ${FIRST_YEAR} over this stretch. With small numbers, a few incidents swing the percentage a lot.`;
      el.append(n);
    }
    if (!first.total) { chart.textContent = `No victims in ${FIRST_YEAR} to measure change from.`; return; }
    renderChangeChart(chart, [
      { name, rows: place, color: 'var(--vs-place)', base: first.total },
      { name: 'Chicago', rows: city, color: 'var(--vs-city)', base: cityFirst.total }
    ], { height: opts.height || 240, thisYear });
  }

  // Two lines, each as % change from its own 2021 figure, so a neighborhood and the whole city share one axis.
  function renderChangeChart(el, series, opts) {
    const W = Math.max(el.clientWidth, 260), H = opts.height;
    // opts.edge (TV): grid lines run edge to edge, y labels sit on the lines, text scales with opts.fontPx.
    const edge = !!opts.edge, fs = opts.fontPx || 16;
    const m = edge ? { l: 8, r: Math.round(fs * 4.4), t: Math.round(fs * 1.4), b: Math.round(fs * 1.6) } : { l: 44, r: 118, t: 12, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    series.forEach(s => s.pts = s.rows.map(r => ({ year: r.year, total: r.total, v: (r.total - s.base) / s.base * 100 })));
    const vals = series.flatMap(s => s.pts.map(p => p.v)).concat([0]);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    const span = Math.max(hi - lo, 10), raw = span / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(s => s * mag).find(s => s >= raw);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const years = series[0].pts.map(p => p.year);
    const x = i => m.l + (years.length === 1 ? iw / 2 : i / (years.length - 1) * iw);
    const y = v => m.t + (hi - v) / (hi - lo) * ih;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', '100%'); svg.setAttribute('height', H);
    svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `Percent change since ${years[0]} for ${series.map(s => s.name).join(' and ')}; the year-to-date table lists every value`);
    const add = (tag, attrs, parent = svg) => { const n = document.createElementNS(ns, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.append(n); return n; };
    for (let v = lo; v <= hi + 1e-9; v += step) {
      add('line', { x1: edge ? 0 : m.l, x2: edge ? W : W - m.r + 8, y1: y(v), y2: y(v), stroke: Math.abs(v) < 1e-9 ? 'var(--baseline)' : 'var(--grid)', 'stroke-width': Math.abs(v) < 1e-9 ? 1.5 : 1 });
      add('text', edge ? { x: 0, y: y(v) - 6, class: 'dash-axis' } : { x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'dash-axis' }).textContent = `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v))}%`;
    }
    years.forEach((yr, i) => add('text', { x: edge && i === 0 ? 0 : x(i), y: H - 6, 'text-anchor': edge && i === 0 ? 'start' : 'middle', class: 'dash-axis' }).textContent = yr === opts.thisYear ? `${yr} YTD` : yr);
    const crosshair = add('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--baseline)', 'stroke-width': 1, visibility: 'hidden' });
    // City first so the place line sits on top.
    [...series].reverse().forEach(s => {
      add('path', { d: s.pts.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.v)}`).join(''), fill: 'none', stroke: s.color, 'stroke-width': edge ? Math.max(3, fs / 4.5) : 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
      s.pts.forEach((p, i) => add('circle', { cx: x(i), cy: y(p.v), r: (i === s.pts.length - 1 ? 5 : 3.5) * (edge ? fs / 14 : 1), fill: s.color, stroke: 'var(--surface-ring, var(--page))', 'stroke-width': 2 }));
    });
    // End labels; nudge apart only if they would overlap.
    const ends = series.map(s => ({ s, ly: y(s.pts[s.pts.length - 1].v) }));
    const sep = edge ? fs * 3 : 30;
    if (ends.length === 2 && Math.abs(ends[0].ly - ends[1].ly) < sep) {
      const mid = (ends[0].ly + ends[1].ly) / 2, up = ends[0].ly <= ends[1].ly ? 0 : 1;
      ends[up].ly = mid - sep / 2; ends[1 - up].ly = mid + sep / 2;
    }
    ends.forEach(({ s, ly }) => {
      const last = s.pts[s.pts.length - 1];
      const t = add('text', { x: W - m.r + 12, y: edge ? ly - fs * 0.15 : ly - 2, class: 'dash-vs-endname' }); t.textContent = s.name.length > 16 ? s.name.slice(0, 15) + '…' : s.name;
      const v = add('text', { x: W - m.r + 12, y: edge ? ly + fs * 1.25 : ly + 13, class: 'dash-vs-endval' }); v.textContent = `${last.v > 0 ? '+' : last.v < 0 ? '−' : ''}${Math.abs(Math.round(last.v))}%`;
    });
    const band = years.length > 1 ? iw / (years.length - 1) : iw;
    years.forEach((yr, i) => {
      const hit = add('rect', { x: x(i) - band / 2, y: m.t, width: band, height: ih, fill: 'transparent', tabindex: 0 });
      const show = ev => {
        crosshair.setAttribute('x1', x(i)); crosshair.setAttribute('x2', x(i)); crosshair.setAttribute('visibility', 'visible');
        showTip(ev, `${yr}, ${ytdLabel()}`, series.map(s => [`${s.name}: ${fmt(s.pts[i].total)} victims`, `${s.pts[i].v > 0 ? '+' : s.pts[i].v < 0 ? '−' : ''}${Math.abs(Math.round(s.pts[i].v))}%`, s.color]));
      };
      const hide = () => { crosshair.setAttribute('visibility', 'hidden'); hideTip(); };
      hit.addEventListener('pointermove', show); hit.addEventListener('focus', show);
      hit.addEventListener('pointerleave', hide); hit.addEventListener('blur', hide);
    });
    el.replaceChildren(svg);
  }

  /* ---------- maps (SVG from boundary shapes, no basemap tiles) ---------- */
  // Project lon/lat to a flat plane once: x scaled by cos(latitude) so Chicago keeps its shape.
  const K = Math.cos(41.84 * Math.PI / 180);
  const flat = polys => polys.map(p => p.map(r => r.map(([x, y]) => [x * K, -y])));
  const areaGeo = G.areas.map(a => ({ type: 'Feature', properties: { key: a.name, name: title(a.name) }, geometry: { type: 'MultiPolygon', coordinates: flat(a.polys) } }));
  let bgGeo = null; // built on first local map (2,000+ shapes)
  const getBgGeo = () => bgGeo || (bgGeo = G.blockGroups.map((b, i) => ({ type: 'Feature', properties: { idx: i, name: `Tract ${String(parseInt(b.tract, 10) / 100)}, block group ${b.bg}` }, geometry: { type: 'MultiPolygon', coordinates: flat(b.polys) } })));

  function classes(values, ramp) {
    const big = values.filter(v => v >= 3).sort((a, b) => a - b);
    const out = [{ lo: 1, hi: 2, label: '1–2' }];
    const k = ramp.length - 1, cuts = [];
    for (let i = 1; i < k; i++) { const v = big[Math.floor(big.length * i / k)]; if (v > (cuts.length ? cuts[cuts.length - 1] : 3)) cuts.push(v); }
    let lo = 3;
    [...cuts, Infinity].forEach(cut => {
      const hi = cut === Infinity ? big[big.length - 1] : cut - 1;
      if (big.length && hi >= lo) { out.push({ lo, hi, label: lo === hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}` }); lo = hi + 1; }
    });
    const m = out.length - 1;
    out.forEach((cl, j) => { cl.color = j === 0 ? ramp[0] : ramp[m === 1 ? k : 1 + Math.round((j - 1) * (k - 1) / Math.max(1, m - 1))]; });
    return out;
  }
  const suppressed = n => n === 0 ? 'No victims' : n <= 2 ? '1–2 victims' : `${fmt(n)} victims`;

  function renderMap(el, vm, opts) {
    const d3 = window.d3;
    const W = Math.max(el.clientWidth, 240), H = opts.height || Math.max(el.clientHeight, 240);
    const city = vm.scope.id === 'city';
    let feats, countOf;
    if (city) { feats = areaGeo; countOf = f => vm.areaCounts.get(f.properties.key) || 0; }
    else { feats = getBgGeo().filter(f => vm.footprint.has(f.properties.idx)); countOf = f => vm.bgCounts.get(f.properties.idx) || 0; }
    const outline = city ? [] : areaGeo.filter(f => (vm.scope.outline || []).includes(f.properties.key));
    const fitTo = { type: 'FeatureCollection', features: city ? feats : [...feats, ...outline] };
    const pad = opts.pad == null ? 12 : opts.pad;
    const proj = d3.geoIdentity().fitExtent([[pad, pad], [W - pad, H - pad]], fitTo);
    const path = d3.geoPath(proj);
    const cls = classes(feats.map(countOf), opts.ramp);
    const colorOf = n => { const c = cls.find(c => n >= c.lo && n <= c.hi); return c ? c.color : 'var(--map-none)'; };

    const svg = d3.create('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('width', '100%').attr('height', H)
      .attr('role', 'img').attr('class', 'dash-map')
      .attr('aria-label', city ? 'Map of victims by community area' : `Map of victims by census block group in ${vm.scope.label}`);
    if (!city) svg.append('g').selectAll('path').data(areaGeo).join('path').attr('d', path)
      .attr('fill', 'none').attr('stroke', 'var(--map-edge)').attr('stroke-width', 0.5).attr('opacity', 0.6);
    const shapes = svg.append('g').selectAll('path').data(feats).join('path').attr('d', path)
      .attr('fill', f => colorOf(countOf(f))).attr('stroke', 'var(--map-edge)').attr('stroke-width', city ? 0.75 : 0.5)
      .attr('tabindex', 0).attr('aria-label', f => `${f.properties.name}: ${suppressed(countOf(f))}`);
    shapes.on('pointermove focus', function (ev, f) {
      d3.select(this).raise().attr('stroke', 'var(--map-outline)').attr('stroke-width', 2);
      showTip(ev, f.properties.name, [['', suppressed(countOf(f)), null]]);
    }).on('pointerleave blur', function () {
      d3.select(this).attr('stroke', 'var(--map-edge)').attr('stroke-width', city ? 0.75 : 0.5); hideTip();
    });
    if (city && opts.onPick) shapes.style('cursor', 'pointer').on('click', (ev, f) => opts.onPick('ca:' + f.properties.key));
    if (outline.length) svg.append('g').attr('pointer-events', 'none').selectAll('path').data(outline).join('path').attr('d', path)
      .attr('fill', 'none').attr('stroke', 'var(--map-outline)').attr('stroke-width', 2);
    el.replaceChildren(svg.node());

    if (opts.legendEl) {
      const lg = opts.legendEl; lg.replaceChildren(); lg.classList.add('dash-legend');
      [{ label: 'None', color: 'var(--map-none)' }, ...cls].forEach(c => {
        const s = document.createElement('span');
        const sw = document.createElement('i'); sw.className = 'dash-swatch'; sw.style.background = c.color;
        s.append(sw, c.label);
        lg.append(s);
      });
    }
  }

  /* ---------- helpers for pages ---------- */
  // A bare #city or #hub at the end of a link opens that view.
  function scopeFromHash() {
    const h = (location.hash || '').slice(1).toLowerCase();
    return h === 'city' || h === 'hub' ? h : null;
  }
  function onResize(fn) {
    // Height matters too (the TV version fills the screen), but ignore tiny changes from phone toolbars.
    let t, w = window.innerWidth, h = window.innerHeight;
    window.addEventListener('resize', () => {
      if (window.innerWidth === w && Math.abs(window.innerHeight - h) < 80) return;
      w = window.innerWidth; h = window.innerHeight; clearTimeout(t); t = setTimeout(fn, 150);
    });
  }

  window.Dash = {
    TYPES, SCOPES, TYPE_OPTS, meta: D.meta, fmt, fmtDay, fmtShort, title,
    get asOf() { return asOf; }, ranges, defaultRange: 'ytd',
    view, scopeFromHash, mountControls, mountVersions, mountRefresh, refresh, placeSelect,
    renderDelta, deltaParts, renderBars, rankList, renderTable, renderAreaTable, renderYtdTable, renderVsCity, ytdLabel,
    renderTrend, renderMap, onResize, hideTip
  };

  /* ---------- additions for the TV version (nothing above depends on these) ---------- */
  // Longest run of whole days without a shooting in this place this year, counted like "days since":
  // ignores the type filter, and the current run (last shooting to the data date) counts too.
  // An optional type ('Homicide' or 'Non-fatal shooting') measures the stretch between those instead.
  const eventFn = type => !type || type === 'all' ? (r => r.shot) : (r => r.type === type);
  function longestStretch(scopeId, type) {
    const start = new Date(asOf.getFullYear(), 0, 1), isEvent = eventFn(type);
    const shots = scopeRows(scopeId).filter(r => isEvent(r) && r.date >= start && r.date <= asOf).map(r => r.date);
    if (!shots.length) return { days: daysBetween(asOf, start) + 1, from: start, to: asOf, ongoing: true };
    const runs = [{ days: daysBetween(shots[0], start), from: start, to: shots[0], ongoing: false }];
    for (let i = 1; i < shots.length; i++) runs.push({ days: Math.max(0, daysBetween(shots[i], shots[i - 1]) - 1), from: shots[i - 1], to: shots[i], ongoing: false });
    runs.push({ days: daysBetween(asOf, shots[shots.length - 1]), from: shots[shots.length - 1], to: asOf, ongoing: true });
    return runs.reduce((a, b) => (b.days > a.days ? b : a));
  }

  // Full-year total for one year (used for "fewer than last year" goals).
  function yearTotal(scopeId, type, year) {
    const f = ofTypeFn(type), b = [new Date(year, 0, 1), new Date(year, 11, 31, 23, 59, 59)];
    return scopeRows(scopeId).filter(r => inside(r, b) && f(r)).length;
  }

  // One column per year: the year-to-date total over the same Jan 1–data-date stretch, this year highlighted.
  function renderYtdBars(el, rows, opts = {}) {
    const W = Math.max(el.clientWidth, 240), H = opts.height || Math.max(el.clientHeight, 160);
    const m = { l: 6, r: 6, t: 34, b: 30 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const max = Math.max(1, ...rows.map(r => r.total));
    const band = iw / rows.length, bw = Math.min(opts.maxBar || 96, band * (opts.barShare || 0.62));
    const y = v => m.t + ih - v / max * ih;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', '100%'); svg.setAttribute('height', H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Victims ${ytdLabel()} of each year: ` + rows.map(r => `${r.year} ${r.total}`).join(', '));
    const add = (tag, attrs) => { const n = document.createElementNS(ns, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.append(n); return n; };
    add('line', { x1: m.l, x2: W - m.r, y1: m.t + ih, y2: m.t + ih, stroke: 'var(--baseline)', 'stroke-width': 1 });
    const thisYear = asOf.getFullYear();
    rows.forEach((r, i) => {
      const cx = m.l + band * i + band / 2, x = cx - bw / 2, cur = r.year === thisYear;
      const h = Math.max(0, m.t + ih - y(r.total));
      if (h > 0) add('path', { d: roundTop(x, y(r.total), bw, h, 4), fill: cur ? 'var(--ytd-current)' : 'var(--ytd-past)' });
      add('text', { x: cx, y: y(r.total) - 8, 'text-anchor': 'middle', class: cur ? 'dash-ytdbar-val is-current' : 'dash-ytdbar-val' }).textContent = fmt(r.total);
      add('text', { x: cx, y: H - 8, 'text-anchor': 'middle', class: cur ? 'dash-ytdbar-year is-current' : 'dash-ytdbar-year' }).textContent = cur ? `${r.year} so far` : r.year;
      const hit = add('rect', { x: m.l + band * i, y: m.t, width: band, height: ih, fill: 'transparent', tabindex: 0 });
      const show = ev => showTip(ev, `${r.year}, ${ytdLabel()}`, [['Homicides', r.hom, 'var(--series-2)'], ['Non-fatal shootings', r.nfs, 'var(--series-1)'], ['Total', r.total, null]]);
      hit.addEventListener('pointermove', show); hit.addEventListener('focus', show);
      hit.addEventListener('pointerleave', hideTip); hit.addEventListener('blur', hideTip);
    });
    el.replaceChildren(svg);
  }

  // Average days between shooting days, Jan 1 to the data date, this year and the same stretch last year.
  // Several victims on one day count as one shooting day, so a multi-victim incident doesn't add gaps of 0.
  function shootingInterval(scopeId, type) {
    const isEvent = eventFn(type);
    const calc = year => {
      const b = [new Date(year, 0, 1), new Date(year, asOf.getMonth(), asOf.getDate(), 23, 59, 59)];
      const days = [...new Set(scopeRows(scopeId).filter(r => isEvent(r) && inside(r, b)).map(r => new Date(r.date.getFullYear(), r.date.getMonth(), r.date.getDate()).getTime()))].sort((x, y) => x - y);
      if (days.length < 2) return { avg: null, days: days.length };
      return { avg: daysBetween(new Date(days[days.length - 1]), new Date(days[0])) / (days.length - 1), days: days.length };
    };
    const y = asOf.getFullYear();
    return { now: calc(y), prev: calc(y - 1) };
  }

  // Most recent date of an event ('all' = any shooting, or a victim type) and days since it.
  function lastEvent(scopeId, type) {
    const rows = scopeRows(scopeId), isEvent = eventFn(type);
    for (let i = rows.length - 1; i >= 0; i--) if (isEvent(rows[i]) && rows[i].date <= asOf) return { date: rows[i].date, days: daysBetween(asOf, rows[i].date) };
    return { date: null, days: null };
  }

  Object.assign(window.Dash, { ytdRows, renderChangeChart, longestStretch, yearTotal, renderYtdBars, shootingInterval, lastEvent, FIRST_YEAR });
})();

/* LCMI Global Urban Heat Explorer — static front-end over pre-aggregated atlas JSON */
'use strict';

// Deployed builds store data as .json.gz (GitHub Pages 1 GB limit) and
// decompress in the browser; the build script flips this flag to true.
const DATA_GZ = true;

async function fetchJSON(url) {
  const r = await fetch(DATA_GZ ? url.replace('.json', '.json.gz') : url);
  if (!r.ok) throw new Error('fetch failed: ' + url);
  if (!DATA_GZ) return r.json();
  if (typeof DecompressionStream === 'undefined')
    throw new Error('This browser lacks DecompressionStream — please use a recent Chrome/Firefox/Safari.');
  return new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).json();
}

// ════════════════════════════════════════════════════════════════════
// State
// ════════════════════════════════════════════════════════════════════
const S = {
  idx: null,
  outcome: 'day',
  cityCache: {},
  mapCache: {},
  view: 'explore',
  map:  { metric: 'absbeta', driver: 'X_built', epoch: 2020, leaflet: null, layer: null },
  city: { id: 'shanghai', epoch: 2020, driver: 'X_built', vars: ['X_ndvi'],
          sections: { signed: false, bw: false, ksearch: false } },
  cmp:  { a: 'shanghai', b: 'delhi', drivers: ['X_built', 'X_ndvi'], stat: 'absbeta', epoch: 2020 },
  grp:  { by: 'dev', metric: 'absbeta', driver: 'X_built', epoch: 2020 },
};

const charts = {};   // dom id -> echarts instance

const DRIVER_COLORS = {
  X_ndvi: '#66bb6a', X_built: '#ef5350', X_built_expansion: '#ff8a65',
  X_built_vol: '#d4a056', X_albedo: '#4fc3f7', X_water: '#29b6f6',
  X_elev: '#a1887f', X_terrain_roughness: '#90a4ae', X_pop: '#ce93d8', X_ntl: '#fff176',
};
const EPOCH_COLORS = ['#5161d8', '#8a4fd1', '#c14fa8', '#e8636a', '#f9983e', '#f5e34b'];
const AB_COLORS = ['#4fc3f7', '#ef9a9a'];

// ════════════════════════════════════════════════════════════════════
// Generic helpers
// ════════════════════════════════════════════════════════════════════
const $  = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

function epochs()      { return S.idx.epochs; }
function drivers()     { return S.idx.drivers; }
function dLabel(d)     { return S.idx.driver_labels[d] || d; }
function cityById(id)  { return S.idx.cities.find(c => c.id === id); }
function epI(ep)       { return epochs().indexOf(+ep); }
function fmt(v, nd = 3){ return v == null ? '–' : (+v).toFixed(nd); }
function fmtPop(p) {
  if (p == null) return '–';
  return p >= 1e6 ? (p / 1e6).toFixed(1) + ' M' : Math.round(p / 1e3) + ' k';
}
function cityLabel(c)  { return `${c.name} (${c.country || '?'})`; }

async function loadCityDetail(id) {
  if (S.cityCache[id]) return S.cityCache[id];
  const j = await fetchJSON(`data/cities/${id}.json`);
  S.cityCache[id] = j;
  return j;
}

async function loadMapFile(id, key) {
  const ck = `${id}/${key}`;
  if (ck in S.mapCache) return S.mapCache[ck];
  let j = null;
  try {
    j = await fetchJSON(`data/maps/${id}/${key}.json?v=3`);
  } catch (e) { /* missing map data */ }
  // simple LRU-ish cap so memory does not grow unbounded
  const keys = Object.keys(S.mapCache);
  if (keys.length > 60) delete S.mapCache[keys[0]];
  S.mapCache[ck] = j;
  return j;
}

function summaryOf(c) { return (c.summary || {})[S.outcome] || null; }

function firstLast(arr) {
  const v = arr.map((x, i) => [x, i]).filter(p => p[0] != null);
  if (v.length < 2) return null;
  return [v[0][0], v[v.length - 1][0]];
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
function pctl(vals, q) {  // unsorted percentile helper
  return quantile([...vals].sort((a, b) => a - b), q);
}

// ── colormaps ──
const CMAPS = {
  viridis:  ['#440154','#46327e','#365c8d','#277f8e','#1fa187','#4ac16d','#a0da39','#fde725'],
  RdBu_r:   ['#2166ac','#67a9cf','#d1e5f0','#f7f7f7','#fddbc7','#ef8a62','#b2182b'],
  RdYlBu_r: ['#313695','#74add1','#abd9e9','#e0f3f8','#ffffbf','#fee090','#fdae61','#f46d43','#a50026'],
  RdYlGn:   ['#a50026','#d73027','#f46d43','#fdae61','#ffffbf','#a6d96a','#66bd63','#1a9850','#006837'],
  YlOrRd:   ['#ffffcc','#fed976','#fd8d3c','#e31a1c','#800026'],
  OrRd:     ['#fff7ec','#fdd49e','#fc8d59','#d7301f','#7f0000'],
  YlGnBu:   ['#ffffd9','#c7e9b4','#41b6c4','#225ea8','#081d58'],
  Blues:    ['#f7fbff','#c6dbef','#6baed6','#2171b5','#08306b'],
  terrain:  ['#333399','#0099f5','#00cc66','#ccbe66','#996633','#ffffff'],
  YlOrBr:   ['#ffffe5','#fee391','#fe9929','#cc4c02','#662506'],
};
const BAND_CMAP = {
  LST_day_K: 'RdYlBu_r', LST_night_K: 'RdYlBu_r',
  X_ndvi: 'RdYlGn', X_built: 'YlOrRd', X_built_expansion: 'OrRd',
  X_built_vol: 'YlOrRd', X_albedo: 'YlGnBu', X_water: 'Blues',
  X_elev: 'terrain', X_terrain_roughness: 'YlOrBr', X_pop: 'OrRd', X_ntl: 'YlOrRd',
};
const VIRIDIS = CMAPS.viridis, RDBU_R = CMAPS.RdBu_r;

function lerpColor(stops, t) {
  t = Math.max(0, Math.min(1, t));
  const x = t * (stops.length - 1), i = Math.min(Math.floor(x), stops.length - 2), f = x - i;
  const h2r = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
  const a = h2r(stops[i]), b = h2r(stops[i + 1]);
  const c = a.map((v, k) => Math.round(v + (b[k] - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

// ── echarts base ──
function chart(id) {
  const el = document.getElementById(id);
  if (!el) return null;
  if (charts[id] && charts[id].getDom() !== el) { charts[id].dispose(); delete charts[id]; }
  if (!charts[id]) charts[id] = echarts.init(el, null, { renderer: 'canvas' });
  return charts[id];
}
function axisStyle() {
  return {
    axisLine: { lineStyle: { color: '#3a4254' } },
    axisLabel: { color: '#8b94a5', fontSize: 11 },
    splitLine: { lineStyle: { color: '#222837' } },
    nameTextStyle: { color: '#8b94a5', fontSize: 11 },
  };
}
function baseOpt(extra = {}) {
  return Object.assign({
    backgroundColor: 'transparent',
    textStyle: { color: '#e8ecf2' },
    tooltip: { trigger: 'axis', backgroundColor: '#161b24', borderColor: '#2a3140',
               textStyle: { color: '#e8ecf2', fontSize: 12 } },
    grid: { left: 50, right: 20, top: 36, bottom: 30 },
    legend: { textStyle: { color: '#8b94a5', fontSize: 11 }, top: 4, type: 'scroll',
              pageTextStyle: { color: '#8b94a5' } },
  }, extra);
}
function resizeActive() {
  Object.entries(charts).forEach(([id, c]) => {
    if (c.getDom() && document.body.contains(c.getDom())) c.resize();
  });
}
window.addEventListener('resize', resizeActive);

// ════════════════════════════════════════════════════════════════════
// Canvas pixel-map renderer — sparse raster on the native ~1 km grid
// pts = {x0, y0, dx, dy, nx, ny, i (delta-encoded row*nx+col), v}
// bg  = optional grid of the same lattice (raw download footprint): its
//       non-NA cells are painted gray behind pts, and the canvas extent is
//       the UNION of both grids, so e.g. a β surface aligns with its raw map.
// ════════════════════════════════════════════════════════════════════
const STUDY_BG = '#39414f';

function drawPixelMap(canvas, pts, vmin, vmax, stops, bg) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.width = canvas.clientWidth * dpr;
  const H = canvas.height = canvas.clientHeight * dpr;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  const grids = [bg, pts].filter(g => g && g.i && g.i.length);
  if (!grids.length) {
    ctx.fillStyle = '#5a6375';
    ctx.font = `${12 * dpr}px Segoe UI`;
    ctx.textAlign = 'center';
    ctx.fillText('no data', W / 2, H / 2);
    return;
  }
  // union extent (cell edges) in degrees, equal aspect
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  grids.forEach(g => {
    minX = Math.min(minX, g.x0 - g.dx / 2); maxX = Math.max(maxX, g.x0 + (g.nx - 0.5) * g.dx);
    minY = Math.min(minY, g.y0 - g.dy / 2); maxY = Math.max(maxY, g.y0 + (g.ny - 0.5) * g.dy);
  });
  const pad = 3 * dpr;
  const scale = Math.min((W - 2 * pad) / (maxX - minX), (H - 2 * pad) / (maxY - minY));
  const offX = (W - (maxX - minX) * scale) / 2, offY = (H - (maxY - minY) * scale) / 2;

  function drawGrid(g, colorFn) {
    const cw = g.dx * scale, chh = g.dy * scale;
    let idx = 0;
    for (let k = 0; k < g.i.length; k++) {
      idx += g.i[k];
      const fill = colorFn(g.v[k]);
      if (!fill) continue;
      const row = Math.floor(idx / g.nx), col = idx % g.nx;
      const x = offX + (g.x0 + (col - 0.5) * g.dx - minX) * scale;
      const y = H - offY - (g.y0 + (row + 0.5) * g.dy - minY) * scale;  // row 0 = south
      ctx.fillStyle = fill;
      ctx.fillRect(x, y, cw + 0.5, chh + 0.5);
    }
  }
  if (bg && bg.i && bg.i.length)
    drawGrid(bg, v => v == null ? null : STUDY_BG);
  const rng = (vmax - vmin) || 1e-9;
  if (pts && pts.i && pts.i.length)
    drawGrid(pts, v => v == null ? null : lerpColor(stops, (v - vmin) / rng));
  else {
    ctx.fillStyle = '#8b94a5';
    ctx.font = `${11 * dpr}px Segoe UI`;
    ctx.textAlign = 'center';
    ctx.fillText('no β data', W / 2, H / 2);
  }
}

// unified range over a {epoch: {lon,lat,v}} dict (2–98 pct, optional symmetric)
function unifiedRange(epochDicts, symmetric = false) {
  const all = [];
  epochDicts.forEach(d => { if (d && d.v) d.v.forEach(x => { if (x != null) all.push(x); }); });
  if (!all.length) return [0, 1];
  let lo = pctl(all, 0.02), hi = pctl(all, 0.98);
  if (symmetric) { const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1e-6; lo = -m; hi = m; }
  if (hi <= lo) hi = lo + 1e-6;
  return [lo, hi];
}

function vbar(stops, lo, hi, unit) {
  const grad = `linear-gradient(to top, ${stops.join(',')})`;
  return `<div class="cbar">
    <div class="cbar-max">${fmt(hi, Math.abs(hi) >= 100 ? 0 : 2)}</div>
    <div class="cbar-bar" style="background:${grad}"></div>
    <div class="cbar-min">${fmt(lo, Math.abs(lo) >= 100 ? 0 : 2)}</div>
    <div class="cbar-unit">${unit || ''}</div>
  </div>`;
}

// render a 6-epoch map row into container: title, 6 canvases, right colorbar
// opts.bg: optional {"2000": grid} — gray study-area silhouette per epoch
function renderMapRow(container, epochData /* {"2000": grid} */, opts) {
  const { cmap, symmetric = false, title = '', unit = '', bg = null } = opts;
  const stops = CMAPS[cmap] || CMAPS.viridis;
  const dicts = epochs().map(ep => (epochData || {})[ep] || null);
  if (!epochData || dicts.every(d => !d)) {
    container.innerHTML = `<div class="map-row-title">${title}</div>
      <div class="hint" style="padding:8px">no pixel data exported for this city</div>`;
    return;
  }
  const [lo, hi] = unifiedRange(dicts, symmetric);
  container.innerHTML = `
    <div class="map-row-title">${title}</div>
    <div class="map-row-cells">
      ${epochs().map(ep => `
        <div class="map-cell"><div class="map-ep">${ep}</div>
          <canvas data-ep="${ep}"></canvas></div>`).join('')}
      ${vbar(stops, lo, hi, unit)}
    </div>`;
  container.querySelectorAll('canvas').forEach(cv => {
    drawPixelMap(cv, (epochData || {})[cv.dataset.ep] || null, lo, hi, stops,
                 bg ? bg[cv.dataset.ep] || null : null);
  });
}

// single map cell (compare view): canvas + value range shared externally
function renderSingleMap(canvas, pts, lo, hi, cmap, bg = null) {
  drawPixelMap(canvas, pts, lo, hi, CMAPS[cmap] || CMAPS.viridis, bg);
}

function hbar(stops, lo, hi) {
  const grad = `linear-gradient(to right, ${stops.join(',')})`;
  return `<div class="hbar"><span>${fmt(lo, 2)}</span>
    <div class="hbar-bar" style="background:${grad}"></div><span>${fmt(hi, 2)}</span></div>`;
}

// ── ridge plot (ECharts): one density line per epoch, vertically offset ──
function ridgeOption(ridgeEntry /* {x:[], epochs:{ep:{d:[],q:[]}}} */, title = '') {
  if (!ridgeEntry) return null;
  const eps = epochs().filter(ep => ridgeEntry.epochs[ep]);
  const X = ridgeEntry.x;
  const AMP = 1.45;   // overlap factor
  const series = eps.map(ep => {
    const k = epI(ep);
    const off = epochs().length - 1 - k;          // 2000 on top
    const dens = ridgeEntry.epochs[ep].d;
    return {
      name: String(ep), type: 'line', smooth: true, showSymbol: false, z: 10 - k,
      color: EPOCH_COLORS[k],
      lineStyle: { width: 1.6 },
      areaStyle: { color: EPOCH_COLORS[k], opacity: 0.38, origin: off },
      data: X.map((x, j) => [x, off + dens[j] * AMP]),
    };
  });
  // median markers
  const medpoints = eps.map(ep => {
    const off = epochs().length - 1 - epI(ep);
    return { value: [ridgeEntry.epochs[ep].q[2], off], itemStyle: { color: '#fff' } };
  });
  series.push({
    name: 'median', type: 'scatter', symbolSize: 5, z: 20,
    data: medpoints, tooltip: { show: false },
  });
  return {
    backgroundColor: 'transparent',
    tooltip: { show: false },
    grid: { left: 44, right: 14, top: 8, bottom: 26 },
    xAxis: { type: 'value', ...axisStyle(),
             axisLabel: { color: '#8b94a5', fontSize: 10 },
             splitLine: { show: false }, name: 'β (°C/SD)',
             nameLocation: 'middle', nameGap: 18 },
    yAxis: { type: 'value', min: -0.15, max: epochs().length - 1 + AMP, interval: 1,
             ...axisStyle(), splitLine: { show: false },
             axisLabel: { color: '#8b94a5', fontSize: 10,
               formatter: v => Number.isInteger(v) && v >= 0 && v < epochs().length
                 ? String(epochs()[epochs().length - 1 - v]) : '' } },
    series,
  };
}
// ════════════════════════════════════════════════════════════════════
// Searchable city dropdown
// ════════════════════════════════════════════════════════════════════
function citySearch(containerId, placeholder, getVal, setVal, allowClear = false) {
  const box = document.getElementById(containerId);
  box.innerHTML = `<input type="text" placeholder="${placeholder}" autocomplete="off">
                   <div class="dd"></div>`;
  const inp = box.querySelector('input');
  const dd  = box.querySelector('.dd');

  function show(list) {
    dd.innerHTML = list.slice(0, 40).map(c =>
      `<div class="opt" data-id="${c.id}">${c.name}<small>${c.country || ''} · ${c.region || ''}</small></div>`
    ).join('') || '<div class="opt">no match</div>';
    dd.classList.add('open');
  }
  function syncLabel() {
    const c = getVal() ? cityById(getVal()) : null;
    inp.value = c ? cityLabel(c) : '';
  }
  inp.addEventListener('focus', () => { inp.select(); show(S.idx.cities); });
  inp.addEventListener('input', () => {
    const q = inp.value.toLowerCase();
    if (allowClear && q.trim() === '') { setVal(null); }
    show(S.idx.cities.filter(c =>
      c.name.toLowerCase().includes(q) || (c.country || '').toLowerCase().includes(q)));
  });
  dd.addEventListener('mousedown', e => {
    const opt = e.target.closest('.opt');
    if (opt && opt.dataset.id) { setVal(opt.dataset.id); syncLabel(); }
    dd.classList.remove('open');
    e.preventDefault();
  });
  inp.addEventListener('blur', () => { setTimeout(() => dd.classList.remove('open'), 120); syncLabel(); });
  syncLabel();
  return { syncLabel };
}

// ════════════════════════════════════════════════════════════════════
// VIEW 1 — Map / Explore
// ════════════════════════════════════════════════════════════════════
function initMapView() {
  const m = L.map('map', { worldCopyJump: true }).setView([22, 12], 2);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap &copy; CARTO', subdomains: 'abcd', maxZoom: 12,
  }).addTo(m);
  S.map.leaflet = m;
  S.map.layer = L.layerGroup().addTo(m);

  $('#mapMetric').innerHTML = `
    <option value="absbeta">mean |β| — sensitivity strength</option>
    <option value="meanbeta">signed mean β — warming / cooling</option>
    <option value="trend">Δ mean |β| % (2000 → 2025)</option>
    <option value="r2_wls">model fit R² (WLS)</option>
    <option value="n">urban pixel count n</option>`;
  $('#mapDriver').innerHTML = drivers().map(d => `<option value="${d}">${dLabel(d)}</option>`).join('');
  $('#mapDriver').value = S.map.driver;
  $('#mapEpoch').innerHTML = epochs().map(e => `<option>${e}</option>`).join('');
  $('#mapEpoch').value = S.map.epoch;

  $('#mapMetric').onchange = e => { S.map.metric = e.target.value; renderMap(); };
  $('#mapDriver').onchange = e => { S.map.driver = e.target.value; renderMap(); };
  $('#mapEpoch').onchange  = e => { S.map.epoch = +e.target.value; renderMap(); };
}

function mapValue(c) {
  const s = summaryOf(c);
  if (!s) return null;
  const i = epI(S.map.epoch), d = S.map.driver;
  switch (S.map.metric) {
    case 'absbeta':  return s.absbeta[d] ? s.absbeta[d][i] : null;
    case 'meanbeta': return s.meanbeta[d] ? s.meanbeta[d][i] : null;
    case 'r2_wls':   return s.r2_wls[i];
    case 'n':        return s.n[i];
    case 'trend': {
      const fl = firstLast(s.absbeta[d] || []);
      return fl && fl[0] ? (fl[1] - fl[0]) / fl[0] * 100 : null;
    }
  }
  return null;
}

function renderMap() {
  const driverFree = ['r2_wls', 'n'].includes(S.map.metric);
  $('#mapDriver').disabled = driverFree;
  $('#mapEpoch').disabled  = S.map.metric === 'trend';

  const vals = S.idx.cities.map(c => ({ c, v: mapValue(c) })).filter(o => o.v != null);
  const sorted = vals.map(o => o.v).sort((a, b) => a - b);
  const signed = ['meanbeta', 'trend'].includes(S.map.metric);
  let lo = quantile(sorted, 0.05), hi = quantile(sorted, 0.95);
  if (signed) { const m = Math.max(Math.abs(lo), Math.abs(hi)); lo = -m; hi = m; }
  const stops = signed ? RDBU_R : VIRIDIS;

  S.map.layer.clearLayers();
  vals.forEach(({ c, v }) => {
    if (c.lat == null) return;
    const t = (v - lo) / (hi - lo || 1);
    const col = lerpColor(stops, t);
    const mk = L.circleMarker([c.lat, c.lon], {
      radius: 6, weight: 1, color: '#0e1117', fillColor: col, fillOpacity: 0.92,
    });
    mk.bindTooltip(`<b>${c.name}</b> (${c.country || ''})<br>${metricLabel()}: <b>${fmt(v, S.map.metric === 'n' ? 0 : 3)}</b>`);
    mk.on('click', () => { S.city.id = c.id; switchView('city'); });
    S.map.layer.addLayer(mk);
  });

  const grad = `linear-gradient(to right, ${stops.join(',')})`;
  $('#mapLegend').innerHTML = `
    <div style="font-size:11px;color:#8b94a5;margin-bottom:3px">${metricLabel()}</div>
    <div class="bar" style="background:${grad}"></div>
    <div class="ticks"><span>${fmt(lo, 2)}</span><span>${fmt((lo + hi) / 2, 2)}</span><span>${fmt(hi, 2)}</span></div>`;

  const desc = [...vals].sort((a, b) => b.v - a.v);
  const maxAbs = Math.max(...vals.map(o => Math.abs(o.v)));
  const row = o => `
    <div class="rk-row" data-id="${o.c.id}">
      <span class="rk-name" title="${cityLabel(o.c)}">${o.c.name}</span>
      <span class="rk-bar" style="width:${Math.max(4, Math.abs(o.v) / maxAbs * 90)}px;background:${lerpColor(stops, (o.v - lo) / (hi - lo || 1))}"></span>
      <span class="rk-val">${fmt(o.v, S.map.metric === 'n' ? 0 : 3)}</span>
    </div>`;
  $('#mapRanking').innerHTML =
    `<div class="rk-head">Top 12</div>` + desc.slice(0, 12).map(row).join('') +
    `<div class="rk-head">Bottom 12</div>` + desc.slice(-12).reverse().map(row).join('');
  $$('#mapRanking .rk-row').forEach(el =>
    el.onclick = () => { S.city.id = el.dataset.id; switchView('city'); });
}

function metricLabel() {
  const d = dLabel(S.map.driver);
  switch (S.map.metric) {
    case 'absbeta':  return `mean |β| · ${d} · ${S.map.epoch} (°C/SD)`;
    case 'meanbeta': return `mean β · ${d} · ${S.map.epoch} (°C/SD)`;
    case 'trend':    return `Δ mean |β| 2000→2025 · ${d} (%)`;
    case 'r2_wls':   return `R² (WLS) · ${S.map.epoch}`;
    case 'n':        return `urban pixels · ${S.map.epoch}`;
  }
}

// ════════════════════════════════════════════════════════════════════
// VIEW 2 — City dashboard
// ════════════════════════════════════════════════════════════════════
function initCityView() {
  citySearch('citySearch1', 'search city …', () => S.city.id,
    id => { S.city.id = id; renderCity(); });

  $('#cityEpoch').innerHTML = epochs().map(e => `<option>${e}</option>`).join('');
  $('#cityEpoch').value = S.city.epoch;
  $('#cityEpoch').onchange = e => { S.city.epoch = +e.target.value; renderCity(); };

  $('#cityDriver').innerHTML = drivers().map(d => `<option value="${d}">${dLabel(d)}</option>`).join('');
  $('#cityDriver').value = S.city.driver;
  $('#cityDriver').onchange = e => { S.city.driver = e.target.value; renderCity(); };

  const SEC_LABELS = { signed: 'Signed β', bw: 'BW search', ksearch: 'K search' };
  $('#cityToggles').innerHTML = Object.entries(SEC_LABELS).map(([k, lab]) =>
    `<button class="stg ${S.city.sections[k] ? 'on' : ''}" data-sec="${k}">${lab}</button>`).join('');
  $$('#cityToggles .stg').forEach(b => b.onclick = () => {
    S.city.sections[b.dataset.sec] = !S.city.sections[b.dataset.sec];
    b.classList.toggle('on');
    renderCity();
  });

  $('#cityVars').innerHTML = drivers().map(d =>
    `<button class="chip ${S.city.vars.includes(d) ? 'on' : ''}" data-d="${d}">${dLabel(d)}</button>`).join('');
  $$('#cityVars .chip').forEach(b => b.onclick = () => {
    const d = b.dataset.d, i = S.city.vars.indexOf(d);
    if (i >= 0) S.city.vars.splice(i, 1); else S.city.vars.push(d);
    b.classList.toggle('on');
    renderCityVarBlocks();   // only the variable blocks need refresh
  });
}

let cityRenderSeq = 0;
async function renderCity() {
  const seq = ++cityRenderSeq;
  const c = cityById(S.city.id);
  if (!c) return;
  const det = await loadCityDetail(c.id).catch(() => null);
  if (seq !== cityRenderSeq) return;
  const D = det ? det[S.outcome] : null;

  $('#cityInfo').innerHTML = `
    <div class="kv"><b>${c.name}</b>${c.country || ''}</div>
    <div class="kv"><b>${c.region || '–'}</b>region</div>
    <div class="kv"><b>${c.continent || '–'}</b>continent</div>
    <div class="kv"><b>${c.dev || '–'}</b>development</div>
    <div class="kv"><b>${c.income || '–'}</b>income group</div>
    <div class="kv"><b>${fmtPop(c.pop)}</b>population (2015)</div>
    <div class="kv"><b>${c.lat != null ? c.lat.toFixed(2) + ', ' + c.lon.toFixed(2) : '–'}</b>lat, lon</div>
    ${!D ? '<div class="kv" style="color:#ef9a9a"><b>no model output</b>for this outcome</div>' : ''}`;

  $('#cityTop').style.display = D ? '' : 'none';
  $('#lstBlock').style.display = '';
  $$('#cityCharts2 .card').forEach(card =>
    card.style.display = S.city.sections[card.dataset.sec] && D ? '' : 'none');

  const eps = epochs();

  if (D) {
    // Row 1 — model fit
    chart('ch-fit').setOption(baseOpt({
      legend: { top: 0 },
      xAxis: { type: 'category', data: eps, ...axisStyle() },
      yAxis: [
        { type: 'value', name: 'R²', min: 0, max: 1, ...axisStyle() },
        { type: 'value', name: 'n', ...axisStyle(), splitLine: { show: false } },
      ],
      series: [
        { name: 'R² raw', type: 'line', data: D.r2, color: '#80cbc4', symbol: 'circle' },
        { name: 'R² WLS', type: 'line', data: D.r2_wls, color: '#4fc3f7', symbol: 'rect' },
        { name: 'pixels n', type: 'bar', yAxisIndex: 1, data: D.n, color: 'rgba(206,147,216,.35)', barWidth: 12 },
      ],
    }), true);

    // Row 1 — driver ranking
    $('#rankEpochLabel').textContent = `· ${S.city.epoch} · ${S.outcome}`;
    const i = epI(S.city.epoch);
    const rows = drivers().map(d => [d, D.absbeta[d] ? D.absbeta[d][i] : null])
      .filter(r => r[1] != null).sort((a, b) => a[1] - b[1]);
    chart('ch-rank').setOption(baseOpt({
      tooltip: { trigger: 'item' },
      grid: { left: 118, right: 24, top: 8, bottom: 24 },
      xAxis: { type: 'value', name: '|β|', ...axisStyle() },
      yAxis: { type: 'category', data: rows.map(r => dLabel(r[0])),
               ...axisStyle(), axisLabel: { color: '#8b94a5', fontSize: 10, interval: 0 } },
      series: [{ type: 'bar', data: rows.map(r => ({ value: r[1], itemStyle: { color: DRIVER_COLORS[r[0]] } })), barWidth: 12 }],
    }), true);

    // Row 1 — all-driver |β| trajectories
    chart('ch-traj').setOption(baseOpt({
      legend: { top: 0, type: 'scroll' },
      grid: { left: 48, right: 14, top: 30, bottom: 26 },
      xAxis: { type: 'category', data: eps, ...axisStyle() },
      yAxis: { type: 'value', name: '|β|', ...axisStyle() },
      series: drivers().filter(d => D.absbeta[d] && D.absbeta[d].some(v => v != null)).map(d => ({
        name: dLabel(d), type: 'line', data: D.absbeta[d],
        color: DRIVER_COLORS[d], symbol: 'circle', symbolSize: 5, connectNulls: true,
      })),
    }), true);

    // optional sections
    if (S.city.sections.signed) {
      chart('ch-signed').setOption(baseOpt({
        grid: { left: 55, right: 20, top: 64, bottom: 30 },
        xAxis: { type: 'category', data: eps, ...axisStyle() },
        yAxis: { type: 'value', name: 'mean β (°C/SD)', ...axisStyle() },
        series: drivers().filter(d => D.meanbeta[d] && D.meanbeta[d].some(v => v != null)).map(d => ({
          name: dLabel(d), type: 'line', data: D.meanbeta[d],
          color: DRIVER_COLORS[d], symbol: 'circle', symbolSize: 6, connectNulls: true,
        })),
      }), true);
    }
    if (S.city.sections.bw) {
      const cur = (D.bw_search || {})[S.city.driver] || {};
      $('#ch-bw').closest('.card').querySelector('h4').innerHTML =
        `Bandwidth search — ${dLabel(S.city.driver)} <span class="muted">CMI score vs σ (pixels)</span>`;
      chart('ch-bw').setOption(baseOpt({
        xAxis: { type: 'value', name: 'σ (px)', ...axisStyle() },
        yAxis: { type: 'value', name: 'CMI score', scale: true, ...axisStyle() },
        series: eps.filter(ep => cur[ep]).map(ep => ({
          name: String(ep), type: 'line', smooth: true, symbolSize: 5,
          color: EPOCH_COLORS[epI(ep)],
          data: cur[ep].bw.map((x, j) => [x, cur[ep].score[j]]),
        })),
      }), true);
    }
    if (S.city.sections.ksearch) {
      const cur = (D.k_search || {})[S.city.driver] || {};
      $('#ch-k').closest('.card').querySelector('h4').innerHTML =
        `k-NN search — ${dLabel(S.city.driver)} <span class="muted">CMI score vs k</span>`;
      chart('ch-k').setOption(baseOpt({
        xAxis: { type: 'value', name: 'k neighbours', ...axisStyle() },
        yAxis: { type: 'value', name: 'CMI score', scale: true, ...axisStyle() },
        series: eps.filter(ep => cur[ep]).map(ep => ({
          name: String(ep), type: 'line', symbolSize: 5,
          color: EPOCH_COLORS[epI(ep)],
          data: cur[ep].k.map((x, j) => [x, cur[ep].score[j]]),
        })),
      }), true);
    }
  }

  // LST raw map rows (independent of day/night toggle: both shown)
  $('#mr-lst-day').innerHTML  = '<div class="hint" style="padding:8px">loading LST day …</div>';
  $('#mr-lst-night').innerHTML = '<div class="hint" style="padding:8px">loading LST night …</div>';
  loadMapFile(c.id, 'raw_LST_day_K').then(j => {
    if (seq !== cityRenderSeq) return;
    renderMapRow($('#mr-lst-day'), j && j.epochs, {
      cmap: 'RdYlBu_r', title: 'LST day (K)', unit: 'K' });
  });
  loadMapFile(c.id, 'raw_LST_night_K').then(j => {
    if (seq !== cityRenderSeq) return;
    renderMapRow($('#mr-lst-night'), j && j.epochs, {
      cmap: 'RdYlBu_r', title: 'LST night (K)', unit: 'K' });
  });

  renderCityVarBlocks();
  setTimeout(resizeActive, 30);
}

let varBlockSeq = 0;
async function renderCityVarBlocks() {
  const seq = ++varBlockSeq;
  const c = cityById(S.city.id);
  const host = $('#varBlocks');
  if (!c || !S.city.vars.length) {
    host.innerHTML = '<div class="hint" style="padding:6px 2px">select one or more variables above to view raw maps, β surfaces, LOWESS and β distributions</div>';
    return;
  }
  const det = await loadCityDetail(c.id).catch(() => null);
  if (seq !== varBlockSeq) return;
  const D = det ? det[S.outcome] : null;

  host.innerHTML = S.city.vars.map(d => `
    <div class="card wide var-block" data-d="${d}">
      <h4 style="color:${DRIVER_COLORS[d]}">${dLabel(d)}
        <span class="muted">raw band · LCMI β surface (${S.outcome}) · LOWESS · β distribution</span></h4>
      <div class="map-row" id="mr-raw-${d}"><div class="hint" style="padding:8px">loading raw maps …</div></div>
      <div class="map-row" id="mr-beta-${d}"><div class="hint" style="padding:8px">loading β surface …</div></div>
      <div class="duo">
        <div class="half"><h5>LOWESS — driver vs ΔLST, 6 epochs</h5><div class="chart" id="ch-lo-${d}"></div></div>
        <div class="half"><h5>β distribution by epoch <span class="muted">(white dot = median)</span></h5><div class="chart" id="ch-ridge-${d}"></div></div>
      </div>
    </div>`).join('');

  for (const d of S.city.vars) {
    // raw + β fetched together: the raw footprint doubles as the gray
    // study-area backdrop of the β surface, with a shared spatial extent
    Promise.all([
      loadMapFile(c.id, `raw_${d}`),
      loadMapFile(c.id, `beta_${d}_${S.outcome}`),
    ]).then(([rawJ, betaJ]) => {
      if (seq !== varBlockSeq) return;
      const elR = document.getElementById(`mr-raw-${d}`);
      if (elR) renderMapRow(elR, rawJ && rawJ.epochs, {
        cmap: BAND_CMAP[d] || 'viridis', title: `${dLabel(d)} — raw` });
      const elB = document.getElementById(`mr-beta-${d}`);
      if (elB) renderMapRow(elB, betaJ && betaJ.epochs, {
        cmap: 'RdBu_r', symmetric: true,
        title: `${dLabel(d)} — β surface (°C/SD) · gray = study area`,
        unit: '°C/SD', bg: rawJ && rawJ.epochs });
    });

    // LOWESS
    const cur = D && D.lowess ? (D.lowess[d] || {}) : {};
    const lc = chart(`ch-lo-${d}`);
    if (lc) lc.setOption(baseOpt({
      legend: { top: 0 },
      grid: { left: 46, right: 14, top: 30, bottom: 28 },
      xAxis: { type: 'value', name: `${dLabel(d)} (SD)`, ...axisStyle() },
      yAxis: { type: 'value', name: 'ΔT (°C)', ...axisStyle() },
      series: epochs().filter(ep => cur[ep]).map(ep => ({
        name: String(ep), type: 'line', showSymbol: false, smooth: true,
        color: EPOCH_COLORS[epI(ep)],
        data: cur[ep].x.map((x, j) => [x, cur[ep].y[j]]),
      })),
    }), true);

    // ridge
    loadMapFile(c.id, `ridge_${S.outcome}`).then(rj => {
      if (seq !== varBlockSeq) return;
      const rc = chart(`ch-ridge-${d}`);
      if (!rc) return;
      const opt = rj && rj[d] ? ridgeOption(rj[d]) : null;
      if (opt) rc.setOption(opt, true);
      else rc.setOption(baseOpt({ title: { text: 'no distribution data', textStyle: { color: '#5a6375', fontSize: 12 }, left: 'center', top: 'middle' }, xAxis: { show: false }, yAxis: { show: false }, series: [] }), true);
    });
  }
  setTimeout(resizeActive, 30);
}

// ════════════════════════════════════════════════════════════════════
// VIEW 3 — Compare (1–2 cities, selectable indicators)
// ════════════════════════════════════════════════════════════════════
function initCompareView() {
  citySearch('citySearchA', 'city A …', () => S.cmp.a, id => { S.cmp.a = id; renderCompare(); });
  citySearch('citySearchB', 'city B (optional) …', () => S.cmp.b, id => { S.cmp.b = id; renderCompare(); }, true);

  $('#cmpEpoch').innerHTML = epochs().map(e => `<option>${e}</option>`).join('');
  $('#cmpEpoch').value = S.cmp.epoch;
  $('#cmpEpoch').onchange = e => { S.cmp.epoch = +e.target.value; renderCompare(); };

  $('#cmpDrivers').innerHTML = drivers().map(d =>
    `<button class="chip ${S.cmp.drivers.includes(d) ? 'on' : ''}" data-d="${d}">${dLabel(d)}</button>`).join('');
  $$('#cmpDrivers .chip').forEach(b => b.onclick = () => {
    const d = b.dataset.d;
    const i = S.cmp.drivers.indexOf(d);
    if (i >= 0) S.cmp.drivers.splice(i, 1); else S.cmp.drivers.push(d);
    b.classList.toggle('on');
    renderCompare();
  });

  $$('#cmpStat .seg-btn').forEach(b => b.onclick = () => {
    $$('#cmpStat .seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    S.cmp.stat = b.dataset.stat;
    renderCompare();
  });
}

let cmpRenderSeq = 0;
async function renderCompare() {
  const seq = ++cmpRenderSeq;
  const A = cityById(S.cmp.a);
  const B = S.cmp.b ? cityById(S.cmp.b) : null;
  if (!A) return;
  const pair = [A, B].filter(Boolean);
  const dets = await Promise.all(pair.map(c => loadCityDetail(c.id).catch(() => null)));
  if (seq !== cmpRenderSeq) return;

  $('#cmpInfo').innerHTML = pair.map((c, k) => `
    <div class="city-block" style="border-left:3px solid ${AB_COLORS[k]};padding-left:12px">
      <span class="cname" style="color:${AB_COLORS[k]}">${c.name}</span>
      <span class="kv"><b>${c.country || '–'}</b>country</span>
      <span class="kv"><b>${c.continent || '–'}</b>continent</span>
      <span class="kv"><b>${c.dev || '–'}</b>development</span>
      <span class="kv"><b>${c.income || '–'}</b>income</span>
      <span class="kv"><b>${fmtPop(c.pop)}</b>population</span>
    </div>`).join('');

  const eps = epochs();
  const i = epI(S.cmp.epoch);
  const statKey = S.cmp.stat;
  const statName = statKey === 'absbeta' ? 'mean |β|' : 'mean β';
  $('#cmpRadarEpoch').textContent = `· ${S.cmp.epoch}`;

  // radar
  const radarDrivers = drivers().filter(d =>
    dets.some(D => D && D[S.outcome] && D[S.outcome].absbeta[d] && D[S.outcome].absbeta[d][i] != null));
  const maxV = Math.max(...radarDrivers.flatMap(d =>
    dets.map(D => (D && D[S.outcome] && D[S.outcome].absbeta[d]) ? (D[S.outcome].absbeta[d][i] || 0) : 0)), 0.001);
  chart('ch-cmp-radar').setOption({
    backgroundColor: 'transparent',
    tooltip: { backgroundColor: '#161b24', borderColor: '#2a3140', textStyle: { color: '#e8ecf2' } },
    legend: { textStyle: { color: '#8b94a5' }, top: 0 },
    radar: {
      indicator: radarDrivers.map(d => ({ name: dLabel(d), max: maxV * 1.15 })),
      axisName: { color: '#8b94a5', fontSize: 10 },
      splitArea: { areaStyle: { color: ['rgba(255,255,255,.02)', 'rgba(255,255,255,.04)'] } },
      axisLine: { lineStyle: { color: '#2a3140' } },
      splitLine: { lineStyle: { color: '#2a3140' } },
    },
    series: [{
      type: 'radar',
      data: pair.map((c, k) => ({
        name: c.name, value: radarDrivers.map(d => {
          const D = dets[k];
          return (D && D[S.outcome] && D[S.outcome].absbeta[d]) ? (D[S.outcome].absbeta[d][i] ?? 0) : 0;
        }),
        lineStyle: { color: AB_COLORS[k], width: 2 },
        itemStyle: { color: AB_COLORS[k] },
        areaStyle: { color: AB_COLORS[k], opacity: 0.12 },
      })),
    }],
  }, true);

  // R2 compare
  chart('ch-cmp-r2').setOption(baseOpt({
    xAxis: { type: 'category', data: eps, ...axisStyle() },
    yAxis: { type: 'value', name: 'R² (WLS)', min: 0, max: 1, ...axisStyle() },
    series: pair.map((c, k) => ({
      name: c.name, type: 'line', color: AB_COLORS[k], symbol: 'circle', symbolSize: 6,
      data: dets[k] && dets[k][S.outcome] ? dets[k][S.outcome].r2_wls : [], connectNulls: true,
    })),
  }), true);

  // trajectories of selected indicators
  const trajSeries = [];
  S.cmp.drivers.forEach(d => pair.forEach((c, k) => {
    const D = dets[k] && dets[k][S.outcome];
    if (!D || !D[statKey][d]) return;
    trajSeries.push({
      name: `${c.name} · ${dLabel(d)}`, type: 'line',
      data: D[statKey][d], connectNulls: true,
      color: DRIVER_COLORS[d], symbol: k === 0 ? 'circle' : 'rect', symbolSize: 6,
      lineStyle: { type: k === 0 ? 'solid' : 'dashed', width: 2 },
    });
  }));
  chart('ch-cmp-traj').setOption(baseOpt({
    legend: { top: 0, type: 'scroll' },
    grid: { left: 55, right: 20, top: 50, bottom: 30 },
    xAxis: { type: 'category', data: eps, ...axisStyle() },
    yAxis: { type: 'value', name: `${statName} (°C/SD)`, scale: true, ...axisStyle() },
    series: trajSeries,
  }), true);

  renderCompareVarBlocks(pair, dets, seq);
  setTimeout(resizeActive, 30);
}

// per-variable element rows: raw map @epoch | β surface @epoch | β ridge
async function renderCompareVarBlocks(pair, dets, seq) {
  const host = $('#cmpVarBlocks');
  if (!S.cmp.drivers.length) {
    host.innerHTML = '<div class="hint" style="padding:6px 2px">select indicators above to compare raw maps, β surfaces and β distributions</div>';
    return;
  }
  const ep = S.cmp.epoch;

  host.innerHTML = S.cmp.drivers.map(d => `
    <div class="card wide var-block" data-d="${d}">
      <h4 style="color:${DRIVER_COLORS[d]}">${dLabel(d)}
        <span class="muted">raw · β surface (${S.outcome}) @ ${ep} · β distribution 2000–2025 · LOWESS @ ${ep}</span></h4>
      <div class="cmp-grid" id="cg-${d}">
        <div class="cg-corner"></div>
        <div class="cg-head">Raw band — ${ep}</div>
        <div class="cg-head">LCMI β surface — ${ep} (°C/SD)</div>
        <div class="cg-head">β distribution by epoch</div>
        <div class="cg-head">LOWESS — ${ep}</div>
        ${pair.map((c, k) => `
          <div class="cg-city" style="color:${AB_COLORS[k]}">${c.name}</div>
          <div class="cg-cell"><canvas id="cv-raw-${d}-${k}"></canvas></div>
          <div class="cg-cell"><canvas id="cv-beta-${d}-${k}"></canvas></div>
          <div class="cg-cell"><div class="chart cg-chart" id="ch-cridge-${d}-${k}"></div></div>
          ${k === 0 ? `<div class="cg-cell" style="grid-row: span ${pair.length}"><div class="chart cg-chart-tall" id="ch-clo-${d}"></div></div>` : ''}
        `).join('')}
        <div class="cg-corner"></div>
        <div class="cg-bar" id="cb-raw-${d}"></div>
        <div class="cg-bar" id="cb-beta-${d}"></div>
        <div class="cg-bar"></div>
        <div class="cg-bar"></div>
      </div>
    </div>`).join('');

  for (const d of S.cmp.drivers) {
    // fetch raw + beta + ridge for each city
    const raws  = await Promise.all(pair.map(c => loadMapFile(c.id, `raw_${d}`)));
    const betas = await Promise.all(pair.map(c => loadMapFile(c.id, `beta_${d}_${S.outcome}`)));
    const ridges = await Promise.all(pair.map(c => loadMapFile(c.id, `ridge_${S.outcome}`)));
    if (seq !== cmpRenderSeq) return;

    // unified scales ACROSS cities at the chosen epoch
    const rawPts  = raws.map(j => j && j.epochs && j.epochs[ep] || null);
    const betaPts = betas.map(j => j && j.epochs && j.epochs[ep] || null);
    const [rLo, rHi] = unifiedRange(rawPts);
    const [bLo, bHi] = unifiedRange(betaPts, true);
    const rawCmap = BAND_CMAP[d] || 'viridis';

    pair.forEach((c, k) => {
      const cvR = document.getElementById(`cv-raw-${d}-${k}`);
      const cvB = document.getElementById(`cv-beta-${d}-${k}`);
      if (cvR) renderSingleMap(cvR, rawPts[k], rLo, rHi, rawCmap);
      if (cvB) renderSingleMap(cvB, betaPts[k], bLo, bHi, 'RdBu_r', rawPts[k]);

      const rc = chart(`ch-cridge-${d}-${k}`);
      if (rc) {
        const opt = ridges[k] && ridges[k][d] ? ridgeOption(ridges[k][d]) : null;
        if (opt) { opt.grid = { left: 40, right: 8, top: 4, bottom: 22 }; rc.setOption(opt, true); }
        else rc.setOption({ backgroundColor: 'transparent', xAxis: { show: false }, yAxis: { show: false }, series: [] }, true);
      }
    });

    const cbR = document.getElementById(`cb-raw-${d}`);
    if (cbR) cbR.innerHTML = hbar(CMAPS[rawCmap], rLo, rHi);
    const cbB = document.getElementById(`cb-beta-${d}`);
    if (cbB) cbB.innerHTML = hbar(CMAPS.RdBu_r, bLo, bHi);

    // LOWESS overlay A vs B at chosen epoch
    const lc = chart(`ch-clo-${d}`);
    if (lc) lc.setOption(baseOpt({
      legend: { top: 0 },
      grid: { left: 44, right: 10, top: 28, bottom: 26 },
      xAxis: { type: 'value', name: `${dLabel(d)} (SD)`, ...axisStyle() },
      yAxis: { type: 'value', name: 'ΔT (°C)', ...axisStyle() },
      series: pair.map((c, k) => {
        const D = dets[k] && dets[k][S.outcome];
        const cur = D && D.lowess && D.lowess[d] && D.lowess[d][ep];
        return cur ? {
          name: c.name, type: 'line', showSymbol: false, smooth: true, color: AB_COLORS[k],
          data: cur.x.map((x, q) => [x, cur.y[q]]),
        } : null;
      }).filter(Boolean),
    }), true);
  }
  setTimeout(resizeActive, 30);
}

// ════════════════════════════════════════════════════════════════════
// VIEW 4 — Group comparison
// ════════════════════════════════════════════════════════════════════
function initGroupsView() {
  $('#grpMetric').innerHTML = `
    <option value="absbeta">mean |β| — sensitivity strength</option>
    <option value="meanbeta">signed mean β</option>
    <option value="r2_wls">model fit R² (WLS)</option>`;
  $('#grpDriver').innerHTML = drivers().map(d => `<option value="${d}">${dLabel(d)}</option>`).join('');
  $('#grpDriver').value = S.grp.driver;
  $('#grpEpoch').innerHTML = epochs().map(e => `<option>${e}</option>`).join('');
  $('#grpEpoch').value = S.grp.epoch;

  $('#grpBy').onchange     = e => { S.grp.by = e.target.value; renderGroups(); };
  $('#grpMetric').onchange = e => { S.grp.metric = e.target.value; renderGroups(); };
  $('#grpDriver').onchange = e => { S.grp.driver = e.target.value; renderGroups(); };
  $('#grpEpoch').onchange  = e => { S.grp.epoch = +e.target.value; renderGroups(); };
}

function groupKey(c) {
  const v = c[S.grp.by];
  return v == null || v === '' ? null : String(v);
}

function groupValue(c, i) {
  const s = summaryOf(c);
  if (!s) return null;
  if (S.grp.metric === 'r2_wls') return s.r2_wls[i];
  const arr = s[S.grp.metric][S.grp.driver];
  return arr ? arr[i] : null;
}

function renderGroups() {
  $('#grpDriver').disabled = S.grp.metric === 'r2_wls';
  const i = epI(S.grp.epoch);
  const metricName = S.grp.metric === 'r2_wls' ? 'R² (WLS)'
    : `${S.grp.metric === 'absbeta' ? 'mean |β|' : 'mean β'} · ${dLabel(S.grp.driver)} (°C/SD)`;
  $('#grpBoxLabel').textContent = `· ${metricName} · ${S.grp.epoch} · ${S.outcome}`;

  const groups = {};
  S.idx.cities.forEach(c => {
    const k = groupKey(c);
    if (!k) return;
    (groups[k] = groups[k] || []).push(c);
  });
  let names = Object.keys(groups);
  if (S.grp.by === 'country') names = names.filter(k => groups[k].length >= 3);

  const stats = names.map(name => {
    const vals = groups[name].map(c => groupValue(c, i)).filter(v => v != null).sort((a, b) => a - b);
    if (!vals.length) return null;
    const q1 = quantile(vals, 0.25), q3 = quantile(vals, 0.75), med = quantile(vals, 0.5);
    const iqr = q3 - q1;
    const lo = Math.max(vals[0], q1 - 1.5 * iqr), hi = Math.min(vals[vals.length - 1], q3 + 1.5 * iqr);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, vals.length - 1));
    return { name, n: vals.length, box: [lo, q1, med, q3, hi], mean, med, sd, vals };
  }).filter(Boolean).sort((a, b) => b.med - a.med);

  const scatterData = [];
  stats.forEach((g, gi) => g.vals.forEach(v =>
    scatterData.push([gi + (Math.random() - 0.5) * 0.45, v])));
  chart('ch-grp-box').setOption(baseOpt({
    tooltip: {
      trigger: 'item',
      formatter: p => p.seriesType === 'boxplot'
        ? `<b>${p.name}</b><br>median: ${fmt(p.value[3])}<br>IQR: ${fmt(p.value[2])} – ${fmt(p.value[4])}<br>n = ${stats[p.dataIndex].n}`
        : fmt(p.value[1]),
    },
    grid: { left: 60, right: 20, top: 30, bottom: 80 },
    xAxis: { type: 'category', data: stats.map(g => `${g.name} (${g.n})`),
             ...axisStyle(),
             axisLabel: { color: '#8b94a5', fontSize: 10, interval: 0,
                          rotate: stats.length > 7 ? 28 : 0 } },
    yAxis: { type: 'value', name: metricName, scale: true, ...axisStyle() },
    series: [
      { type: 'boxplot', data: stats.map(g => g.box),
        itemStyle: { color: 'rgba(79,195,247,.25)', borderColor: '#4fc3f7' }, boxWidth: ['25%', '45%'] },
      { type: 'scatter', data: scatterData, symbolSize: 4,
        itemStyle: { color: 'rgba(239,154,154,.45)' }, tooltip: { show: false } },
    ],
  }), true);

  const palette = ['#4fc3f7', '#ef9a9a', '#a5d6a7', '#ce93d8', '#ffcc80', '#80cbc4',
                   '#fff176', '#f48fb1', '#90caf9', '#bcaaa4', '#b0bec5', '#aed581'];
  const trajSeries = stats.map((g, k) => ({
    name: `${g.name} (${g.n})`, type: 'line', symbol: 'circle', symbolSize: 6, connectNulls: true,
    color: palette[k % palette.length],
    data: epochs().map((_, j) => {
      const vals = groups[g.name].map(c => groupValue(c, j)).filter(v => v != null);
      return vals.length ? +(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4) : null;
    }),
  }));
  chart('ch-grp-traj').setOption(baseOpt({
    legend: { top: 0, type: 'scroll' },
    grid: { left: 60, right: 20, top: 46, bottom: 30 },
    xAxis: { type: 'category', data: epochs(), ...axisStyle() },
    yAxis: { type: 'value', name: `group mean — ${metricName}`, scale: true, ...axisStyle() },
    series: trajSeries,
  }), true);

  const rowsHtml = stats.map((g, k) => {
    const tr = trajSeries[k].data;
    const fl = firstLast(tr);
    const chg = fl && fl[0] ? ((fl[1] - fl[0]) / Math.abs(fl[0]) * 100) : null;
    return `<tr>
      <td>${g.name}</td><td>${g.n}</td>
      <td>${fmt(g.mean)}</td><td>${fmt(g.med)}</td><td>${fmt(g.sd)}</td>
      <td style="color:${chg == null ? '#8b94a5' : chg > 0 ? '#ef9a9a' : '#a5d6a7'}">
        ${chg == null ? '–' : (chg > 0 ? '+' : '') + chg.toFixed(1) + ' %'}</td>
    </tr>`;
  }).join('');
  $('#grpTable').innerHTML = `
    <table class="grp">
      <thead><tr><th>Group</th><th>cities</th><th>mean</th><th>median</th><th>SD</th>
      <th>Δ group mean 2000→2025</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>`;
  setTimeout(resizeActive, 30);
}

// ════════════════════════════════════════════════════════════════════
// Navigation + boot
// ════════════════════════════════════════════════════════════════════
function switchView(v) {
  S.view = v;
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === v));
  $$('.view').forEach(s => s.classList.toggle('active', s.id === 'view-' + v));
  if (v === 'explore') { S.map.leaflet.invalidateSize(); renderMap(); }
  if (v === 'city')    renderCity();
  if (v === 'compare') renderCompare();
  if (v === 'groups')  renderGroups();
  setTimeout(resizeActive, 40);
}

async function boot() {
  S.idx = await fetchJSON('data/index.json');
  if (!cityById(S.city.id)) S.city.id = S.idx.cities[0].id;
  if (!cityById(S.cmp.a)) S.cmp.a = S.idx.cities[0].id;
  if (!cityById(S.cmp.b)) S.cmp.b = S.idx.cities[1] ? S.idx.cities[1].id : null;

  $('#loading').remove();
  $('main').hidden = false;

  initMapView();
  initCityView();
  initCompareView();
  initGroupsView();

  $$('.tab').forEach(t => t.onclick = () => switchView(t.dataset.view));
  $$('#outcomeSeg .seg-btn').forEach(b => b.onclick = () => {
    $$('#outcomeSeg .seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active');
    S.outcome = b.dataset.outcome;
    switchView(S.view);
  });

  renderMap();
}

boot().catch(e => {
  $('#loading').textContent = 'Failed to load data/index.json — run export_webapp_data.py first, and serve this folder over HTTP. (' + e + ')';
});

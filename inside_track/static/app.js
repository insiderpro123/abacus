/* Inside Track V2: the page. All money rules live on the server (model.py); this file
   only adds up the months the server sends and draws them. */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PREF_KEY = 'insideTrackV2';

const VIEWS = ['packages', 'financials', 'headlines', 'kpis', 'jira', 'changes'];
const freshFilters = () => ({stages: null, types: null, pepco: new Set(['Yes', 'No']),
  nul: new Set(['No']), owner: '', customer: '', q: '', all: false, chk: false});
const S = {
  data: null, view: 'packages', fy: null, cols: 'Quarters', measure: 'cash', sort: 'end', hq: 0, fold: true,
  f: freshFilters(),
  open: null, shut: new Set(), finOpen: new Set(), chgDays: 30, chgQ: '', kpiOpen: new Set(),
  jira: null, jp: 'q', kv: 'look', kinOpen: false, burn: null, burnAt: 0, burnBusy: false, vel: null, velAt: 0, velBusy: false,
};

/* ------------------------------------------------------------------ formatting */
const nf = new Intl.NumberFormat('en-GB', {maximumFractionDigits: 0});
const nf2 = new Intl.NumberFormat('en-GB', {maximumFractionDigits: 2});
function fmt(v) {
  const r = Math.round(v || 0);
  if (r === 0) return '-';
  return r < 0 ? `(${nf.format(-r)})` : nf.format(r);
}
function money(v, dash = '-') {
  if (v === null || v === undefined || v === '' || isNaN(v)) return dash;
  const r = Math.round(v);
  return (r < 0 ? '-£' : '£') + nf.format(Math.abs(r));
}
function kmoney(v) {
  const a = Math.abs(v || 0), s = v < 0 ? '-' : '';
  if (a >= 1e6) return `${s}£${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}m`;
  if (a >= 1e3) return `${s}£${Math.round(a / 1e3)}k`;
  return `${s}£${Math.round(a)}`;
}
function moneyIn(v) { // for inputs
  if (v === null || v === undefined || v === '') return '';
  return nf2.format(v);
}
function parseMoney(s) {
  if (s === null || s === undefined) return null;
  const t = String(s).replace(/[£,\s]/g, '');
  if (t === '') return null;
  const n = Number(t);
  return isNaN(n) ? null : n;
}
function dmy(iso) {
  if (!iso) return '-';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MON[m - 1]} ${y}`;
}
function dmyhm(iso) {
  if (!iso) return '';
  return `${dmy(iso)} ${iso.slice(11, 16)}`;
}
const miOf = iso => { const [y, m] = iso.slice(0, 7).split('-').map(Number); return y * 12 + m - 1; };
const keyOf = m => `${Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}`;
const monLabel = m => `${MON[m % 12]} ${String(Math.floor(m / 12)).slice(2)}`;
const fyOf = m => { const y = Math.floor(m / 12), mo = m % 12 + 1; return mo >= 4 ? y : y - 1; };
const fyStart = fy => fy * 12 + 3;
const fyLabel = fy => `${fy}/${String((fy + 1) % 100).padStart(2, '0')}`;

/* ------------------------------------------------------------------ data */
// Every call goes to /api/inside-track/..., the blueprint's API (on a PC and on the site alike).
async function api(method, url, body) {
  const r = await fetch(url.replace(/^\/api\//, '/api/inside-track/'), {method, headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  let j = {};
  try { j = await r.json(); } catch (e) { /* not json */ }
  // signed out (of the site, or of Inside Track on the site): reload, which shows the sign-in
  if (r.status === 401) { location.reload(); throw new Error(j.error || 'Signed out'); }
  if (!r.ok) throw new Error(j.error || `The app replied ${r.status}`);
  return j;
}
function setData(d) {
  S.data = d;
  const people = d.settings.people || [];
  S.code = Object.fromEntries(people.map(p => [p.name, p.code]));
  S.pk = Object.fromEntries(d.packages.map(p => [p.id, p]));
  if (S.fy === null) S.fy = fyOf(d.today_mi);
  if (!S.f.stages) S.f.stages = new Set(d.stages);
  if (!S.f.types) S.f.types = new Set(d.types);
}
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    if (p.cols) S.cols = p.cols;
    if (p.measure) S.measure = p.measure;
    if (p.sort) S.sort = p.sort;
    if (VIEWS.includes(p.view)) S.view = p.view;
    if ([0, 1, 2, 3, 4].includes(p.hq)) S.hq = p.hq;
    if (['q', 'y'].includes(p.jp)) S.jp = p.jp;
    if (['look', 'fva', 'sum'].includes(p.kv)) S.kv = p.kv;
    if (typeof p.fold === 'boolean') S.fold = p.fold;
  } catch (e) { /* ignore */ }
}
function savePrefs() {
  localStorage.setItem(PREF_KEY, JSON.stringify({cols: S.cols, measure: S.measure, sort: S.sort, view: S.view, hq: S.hq,
    jp: S.jp, kv: S.kv, fold: S.fold}));
}

function series(p, measure = S.measure) {
  if (measure === 'cash') return p.cash.map(([m, , v]) => [m, v]);
  return p.rev.concat(p.ye);
}
function sumIn(ser, from, to) {
  let s = 0;
  for (const [m, v] of ser) if (m >= from && m <= to) s += v;
  return s;
}
const isPepco = p => (p.partner || '').toUpperCase() === 'PEPCO';

// Data checks: what an open package may have wrong. Collected and nullified packages are left out.
const CHECK_NAMES = {end: 'End date passed', start: 'Start date passed', order: 'Ends before it starts',
  rev: 'No revenue figure', fee: 'Partner fee is 0%', noend: 'No end date'};
function checksFor(p) {
  if (p.nullified || p.stage === 'Collected') return [];
  const out = [], today = S.data.today;
  if (!p.end) out.push({k: 'noend', t: 'No end date'});
  if (p.end && p.end < today && ['Pipeline', 'Assessment', 'Execution'].includes(p.stage)) out.push({k: 'end', t: `End date ${dmy(p.end)} has passed, still ${p.stage}`});
  if (p.stage === 'Pipeline' && p.start && p.start < today) out.push({k: 'start', t: `Start date ${dmy(p.start)} has passed, still Pipeline`});
  if (p.start && p.end && p.end < p.start) out.push({k: 'order', t: 'Ends before it starts'});
  if (!p.revenue && !p.v1_revenue_months) out.push({k: 'rev', t: p.type === 'Gainshare' ? 'No revenue: impact or gainshare % missing' : `No revenue: ${p.type === 'Drawdown' ? 'amount' : 'fee'} missing`});
  if (p.partner && !p.partner_pct) out.push({k: 'fee', t: `${p.partner} named, but its fee is 0%`});
  return out;
}

// Column kinds (k-prev / k-sub / k-fy / k-next / k-el / k-tot) pick the box colour, as V1 did.
function colDefs() {
  const fy = S.fy, a = fyStart(fy), cols = [];
  cols.push({label: fyLabel(fy - 1), from: fyStart(fy - 1), to: a - 1, cls: 'k-prev', year: fy - 1});
  cols.push({gap: true});
  if (S.cols === 'Quarters') for (let q = 0; q < 4; q++) cols.push({label: `Q${q + 1}`, from: a + 3 * q, to: a + 3 * q + 2, cls: 'k-sub',
    sub: `${MON[(3 + 3 * q) % 12]} to ${MON[(5 + 3 * q) % 12]}`,
    long: `Q${q + 1} ${fyLabel(fy)} (${MON[(3 + 3 * q) % 12]} to ${MON[(5 + 3 * q) % 12]})`});
  if (S.cols === 'Months') for (let k = 0; k < 12; k++) cols.push({label: monLabel(a + k), from: a + k, to: a + k, month: a + k, cls: 'k-sub'});
  if (S.cols !== 'Years') cols.push({gap: true});
  cols.push({label: fyLabel(fy), from: a, to: a + 11, cls: 'k-fy', year: fy, tip: 'Full year'});
  cols.push({gap: true});
  cols.push({label: fyLabel(fy + 1), from: a + 12, to: a + 23, cls: 'k-next', year: fy + 1, tip: 'Year after'});
  cols.push({gap: true});
  cols.push({label: 'Earlier', from: -1e9, to: fyStart(fy - 1) - 1, cls: 'k-el', tip: `Before ${fyLabel(fy - 1)}`});
  cols.push({label: 'Later', from: a + 24, to: 1e9, cls: 'k-el', tip: `After ${fyLabel(fy + 1)}`});
  cols.push({label: 'Total', from: -1e9, to: 1e9, cls: 'k-tot', tip: 'All years'});
  cols[0].tip = 'Year before';
  return cols;
}
function headCells(cols) {
  return cols.map(c => c.gap ? '<th class="gap"></th>' :
    `<th class="${c.cls}"${c.tip ? ` data-tip="${c.tip}"` : ''}><span class="hp">${c.label}${c.sub ? `<small>${c.sub}</small>` : ''}</span></th>`).join('');
}
function cell(v, c, tdCls = '', attrs = '') {
  const r = Math.round(v || 0);
  return `<td class="n ${c.cls || ''} ${tdCls}" ${attrs}><span class="v ${r === 0 ? 'z' : ''} ${r < 0 ? 'neg' : ''}">${fmt(v)}</span></td>`;
}
function cells(vals, cols) {
  return cols.map((c, i) => c.gap ? '<td class="gap"></td>' : cell(vals[i], c)).join('');
}
function rowVals(ser, cols) { return cols.map(c => c.gap ? 0 : sumIn(ser, c.from, c.to)); }

// a customer's badge colour: fixed per name, from the house blues and teals
const AV_COLS = ['#1663C7', '#0E9C8E', '#1C4570', '#2B74D6', '#12488C', '#4A5B70', '#0E3A63', '#3F86D9'];
function avatar(name) {
  const s = (name || '?').trim();
  let h = 0; for (const ch of s.toUpperCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const words = s.replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const ini = (words.length > 1 ? words[0][0] + words[1][0] : s.slice(0, 2)).toUpperCase();
  const col = AV_COLS[h % AV_COLS.length];
  return `<span class="av" style="background:${col}1A;color:${col}" aria-hidden="true">${esc(ini)}</span>`;
}

/* ------------------------------------------------------------------ which packages */
function matches(p, anyCheck = false) {
  const f = S.f;
  if (f.chk && !anyCheck && !checksFor(p).length) return false;
  if (!f.nul.has(p.nullified ? 'Yes' : 'No')) return false;
  if (!f.stages.has(p.stage) || !f.types.has(p.type)) return false;
  if (!f.pepco.has(isPepco(p) ? 'Yes' : 'No')) return false;
  if (f.owner && p.owner !== f.owner) return false;
  if (f.customer && p.customer !== f.customer) return false;
  if (f.q) {
    const hay = `${p.customer} ${p.name} ${p.owner} ${S.code[p.owner] || ''} ${p.notes || ''} ${p.id}`.toLowerCase();
    if (!f.q.toLowerCase().split(/\s+/).every(w => hay.includes(w))) return false;
  }
  return true;
}
function inWindow(p) {
  // As in V1: a package shows when it has money in the three years on screen. Open
  // packages also show while their end date is not before the first year on screen, so
  // a new package appears before its money is filled in.
  if (S.f.all || S.f.q || S.f.chk) return true;
  const lo = fyStart(S.fy - 1), hi = fyStart(S.fy + 1) + 11;
  if (series(p).some(([m, v]) => m >= lo && m <= hi && Math.round(v) !== 0)) return true;
  if (p.stage !== 'Collected') return !p.end || miOf(p.end) >= lo;
  return false;
}
function visible() { return S.data.packages.filter(p => matches(p) && inWindow(p)); }
function sorter() {
  const by = S.sort, far = '9999-12-31';
  const cmp = {
    end: (a, b) => (a.end || far).localeCompare(b.end || far) || a.id - b.id,
    start: (a, b) => (a.start || far).localeCompare(b.start || far) || a.id - b.id,
    customer: (a, b) => a.customer.localeCompare(b.customer) || a.name.localeCompare(b.name),
    impact: (a, b) => (b.impact || 0) - (a.impact || 0),
    ott: (a, b) => (b.ott || 0) - (a.ott || 0),
    revenue: (a, b) => (b.weighted || 0) - (a.weighted || 0),
  };
  return cmp[by] || cmp.end;
}

/* ------------------------------------------------------------------ views */
// Each page fills the sticky second header row (its tickboxes and controls) and the main area.
function render() {
  if (!VIEWS.includes(S.view)) S.view = 'packages';
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === S.view));
  const V = {
    packages: [packagesBar, packagesShell, refreshPackages],
    financials: [financialsBar, financialsShell, refreshFinancials],
    headlines: [headlinesBar, headlinesShell, refreshHeadlines],
    kpis: [kpisBar, kpisShell, refreshKpis],
    jira: [jiraBar, jiraShell, refreshJira],
    changes: [changesBar, changesShell, refreshChanges],
  }[S.view];
  $('#bar').innerHTML = `<div class="bar-inner">${V[0]()}</div>`;
  $('#main').innerHTML = V[1]();
  measureTop();
  if (V[2]) V[2]();
}
function measureTop() {
  document.documentElement.style.setProperty('--toph', `${$('.ip-top').offsetHeight}px`);
}

/* ---------- the tickboxes in the header (as in V1) */
function tick(group, v, label, on, swatch = '') {
  return `<label class="tick"><input type="checkbox" data-tick="${group}" value="${esc(v)}" ${on ? 'checked' : ''}><span class="box"></span>${swatch ? `<span class="sw-st" style="background:${swatch}"></span>` : ''}<span class="tl">${esc(label)}</span></label>`;
}
function tgroup(label, items, all = '') {
  return `<div class="tgroup"><span class="tg-l" ${all ? `data-tgall="${all}" title="Tick them all"` : ''}>${label}</span><div class="tg-items">${items.join('')}</div></div>`;
}
function colTicks() {
  return tgroup('Columns', ['Years', 'Quarters', 'Months'].map(v =>
    `<label class="tick"><input type="radio" name="cols" data-colsr="1" value="${v}" ${S.cols === v ? 'checked' : ''}><span class="box"></span><span class="tl">${v}</span></label>`));
}
const SEARCH_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

function fySwitch() {
  return `<div class="fysw"><button class="btn btn-ghost navbtn" data-fy="-1" title="Previous year">&#8249;</button>
    <span class="lbl">${fyLabel(S.fy)}</span>
    <button class="btn btn-ghost navbtn" data-fy="1" title="Next year">&#8250;</button></div>`;
}
function seg(name, opts, cur, cls = '') {
  return `<div class="seg ${cls}" data-seg="${name}">${opts.map(([v, l]) =>
    `<button data-v="${v}" class="${v === cur ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}

/* ---------- packages */
// The filters that differ from a fresh start, for the folded bar's Filters button.
function activeFilters() {
  const d = S.data, f = S.f, out = [];
  const nm = t => t === 'Fixed Fee' ? 'Fixed fee' : t;
  if (f.stages && f.stages.size < d.stages.length) out.push(`Stage: ${f.stages.size ? [...f.stages].join(', ') : 'none'}`);
  if (f.types && f.types.size < d.types.length) out.push(`Type: ${f.types.size ? [...f.types].map(nm).join(', ') : 'none'}`);
  if (f.pepco.size < 2) out.push(`PEPCO: ${f.pepco.size ? [...f.pepco][0] : 'none'}`);
  if (!(f.nul.size === 1 && f.nul.has('No'))) out.push(`Nullified: ${f.nul.size === 2 ? 'shown' : f.nul.has('Yes') ? 'only' : 'none'}`);
  if (f.owner) out.push(`Owner: ${f.owner}`);
  if (f.customer) out.push(`Customer: ${f.customer}`);
  if (f.all) out.push('Include empty years');
  return out;
}
const FUNNEL_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"/></svg>';
const CHEV_ICON = '<svg class="chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
function packagesBar() {
  const d = S.data, f = S.f;
  const search = `<div class="search">${SEARCH_ICON}<input id="q" type="search" placeholder="Search packages" value="${esc(f.q)}" autocomplete="off"></div>`;
  if (S.fold) {
    const act = activeFilters();
    const tip = act.length ? act.map(esc).join('<br>') : 'Stage, type, columns, PEPCO, owner, customer and sort';
    return `
    <div class="fold-l"><button class="foldbtn" id="fFold" data-tip="${esc(tip)}" aria-expanded="false">${FUNNEL_ICON}Filters${act.length ? ` <b>${act.length}</b>` : ''}${CHEV_ICON}</button>
      <span class="fold-cols">${S.cols}, sorted by ${({end: 'end date', start: 'start date', customer: 'customer', revenue: 'revenue', impact: 'impact', ott: 'on the table'})[S.sort] || S.sort}</span>
      ${act.length ? '<button class="link" id="fClear">Clear filters</button>' : ''}</div>
    <div class="bar-right"><div class="bar-row">${fySwitch()}${seg('measure', [['cash', 'Cash in'], ['rev', 'Revenue']], S.measure)}${search}</div></div>`;
  }
  const owners = [...new Set(d.packages.map(p => p.owner).filter(Boolean))].sort();
  const customers = [...new Set(d.packages.map(p => p.customer).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return `
    ${tgroup('Stage', d.stages.map(s => tick('stages', s, s, f.stages.has(s), `var(--st-${s})`)), 'stages')}
    ${tgroup('Type', d.types.map(t => tick('types', t, t === 'Fixed Fee' ? 'Fixed fee' : t, f.types.has(t))), 'types')}
    ${colTicks()}
    ${tgroup('PEPCO', [tick('pepco', 'Yes', 'Yes', f.pepco.has('Yes')), tick('pepco', 'No', 'No', f.pepco.has('No'))], 'pepco')}
    ${tgroup('Nullified', [tick('nul', 'Yes', 'Yes', f.nul.has('Yes')), tick('nul', 'No', 'No', f.nul.has('No'))])}
    <div class="tgroup"><span class="tg-l">Show</span><div class="tg-sel">
      <select class="pill" id="fOwner" title="Owner"><option value="">Every owner</option>
        ${owners.map(o => `<option ${o === f.owner ? 'selected' : ''} value="${esc(o)}">${esc(o)}${S.code[o] ? ` (${S.code[o]})` : ''}</option>`).join('')}</select>
      <select class="pill" id="fCust" title="Customer"><option value="">Every customer</option>
        ${customers.map(c => `<option ${c === f.customer ? 'selected' : ''} value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
      <select class="pill" id="fSort" title="Order within each stage">
        ${[['end', 'End date'], ['start', 'Start date'], ['customer', 'Customer'], ['revenue', 'Revenue (weighted)'], ['impact', 'Impact'], ['ott', 'On the table']]
          .map(([v, l]) => `<option value="${v}" ${v === S.sort ? 'selected' : ''}>Sort by ${l.toLowerCase()}</option>`).join('')}</select>
    </div></div>
    <div class="bar-right">
      <div class="bar-row">${fySwitch()}${seg('measure', [['cash', 'Cash in'], ['rev', 'Revenue']], S.measure)}</div>
      <div class="bar-row">${search}</div>
      <div class="bar-row"><label class="chk" title="Also list packages with no money in the three years on screen"><input type="checkbox" id="fAll" ${f.all ? 'checked' : ''}> Include empty years</label>
        <button class="link" id="fClear">Clear filters</button><button class="foldbtn sm open" id="fFold" aria-expanded="true">Hide filters${CHEV_ICON}</button></div>
    </div>`;
}
function packagesShell() {
  return `
  <div class="overview">
    <div class="tiles" id="pTiles"></div>
    <div class="card chartcard"><div class="card-head"><h2 id="cTitle"></h2><div class="legend" id="cLegend"></div></div><div class="plot" id="pChart"></div></div>
  </div>
  <div class="card flush">
    <div class="card-head"><h2 id="pTitle"></h2><span class="hint" id="pHint"></span><button class="chkbtn" id="pChk" data-chk="1"></button></div>
    <div class="gridwrap" id="pGrid"></div>
  </div>
  <div class="card" id="pStages"></div>`;
}

function refreshPackages() {
  const d = S.data, cols = colDefs(), vis = visible(), cmp = sorter();
  const fy = S.fy, a = fyStart(fy), measureName = S.measure === 'cash' ? 'Cash in' : 'Revenue';
  const live = vis.filter(p => !p.nullified);

  // tiles
  const cashFY = live.reduce((s, p) => s + sumIn(series(p, 'cash'), a, a + 11), 0);
  const revFY = live.reduce((s, p) => s + sumIn(series(p, 'rev'), a, a + 11), 0);
  const pipe = live.filter(p => p.stage === 'Pipeline' && p.type !== 'Drawdown');
  const pipeW = pipe.reduce((s, p) => s + p.weighted, 0), pipeF = pipe.reduce((s, p) => s + p.revenue, 0);
  const open = live.filter(p => p.stage !== 'Collected');
  const byStage = s => open.filter(p => p.stage === s).length;
  $('#pTiles').innerHTML = `
    <div class="tile total" data-tip="Weighted by confidence"><div class="lbl">Cash in ${fyLabel(fy)}</div><div class="val">${money(cashFY)}</div></div>
    <div class="tile teal" data-tip="Earned in the year, weighted by confidence"><div class="lbl">Revenue ${fyLabel(fy)}</div><div class="val">${money(revFY)}</div></div>
    <div class="tile amber" data-tip="${esc(`${pipe.length} packages${tipRow('At 100%', pipeF)}`)}"><div class="lbl">Pipeline, weighted</div><div class="val">${money(pipeW)}</div></div>
    <div class="tile ink" data-tip="${esc(['Pipeline', 'Assessment', 'Execution', 'Collecting'].map(s =>
      `<div class="tr"><span><i style="background:var(--st-${s})"></i>${s}</span><span>${byStage(s)}</span></div>`).join(''))}"><div class="lbl">Open packages</div><div class="val">${open.length}</div></div>`;
  $('#pTitle').textContent = `${measureName} by ${S.cols === 'Years' ? 'year' : S.cols === 'Quarters' ? 'quarter' : 'month'}`;
  $('#pHint').textContent = `${live.length} packages`;
  $('#pHint').dataset.tip = 'Weighted by confidence. Click a package for its details; double-click to edit.';
  const flagged = d.packages.filter(p => matches(p, true) && checksFor(p).length), chkBtn = $('#pChk');
  const byRule = {};
  flagged.forEach(p => checksFor(p).forEach(c => { byRule[c.k] = (byRule[c.k] || 0) + 1; }));
  chkBtn.hidden = !flagged.length && !S.f.chk;
  chkBtn.classList.toggle('on', S.f.chk);
  chkBtn.innerHTML = S.f.chk ? 'Show all packages' : `To check <b>${flagged.length}</b>`;
  chkBtn.dataset.tip = S.f.chk ? `Showing the ${flagged.length} open packages with something to check` :
    `Open packages with something to check. Collected packages are left out.${Object.entries(byRule).map(([k, v]) => kRow(CHECK_NAMES[k], nf.format(v))).join('')}`;
  if (S.f.chk) $('#pHint').textContent = `${live.length} to check`;
  stageChart(live, cols);

  // grid
  const head = `<thead><tr><th class="pk l">Package</th>${headCells(cols)}</tr></thead>`;
  let body = '';
  const grand = cols.map(() => 0);
  const ncol = cols.length + 1;
  for (const stage of d.stages) {
    if (!S.f.stages.has(stage)) continue;
    const rows = vis.filter(p => p.stage === stage).sort(cmp);
    const sub = cols.map(() => 0);
    const rowHtml = [];
    for (const p of rows) {
      const vals = rowVals(series(p), cols);
      vals.forEach((v, i) => { sub[i] += v; grand[i] += v; });
      rowHtml.push(pkgRow(p, vals, cols, ncol));
    }
    const shut = S.shut.has(stage);
    body += `<tr class="stage ${shut ? 'shut' : ''}" data-stage="${stage}"><td class="pk"><span class="chev">&#9662;</span><span class="sdot" style="background:var(--st-${stage})"></span>${stage}<span class="cnt">${rows.length}</span></td>${cells(sub, cols)}</tr>`;
    if (!shut) body += rowHtml.join('') || `<tr><td class="pk muted" style="font-size:12.5px;padding:10px 24px">None</td>${cols.map(c => c.gap ? '<td class="gap"></td>' : '<td></td>').join('')}</tr>`;
  }
  body += `<tr class="grand"><td class="pk">Total</td>${cells(grand, cols)}</tr>`;
  $('#pGrid').innerHTML = `<table class="grid${S.cols !== 'Years' ? ' m' : ''}">${head}<tbody>${body}</tbody></table>`;

  // stage summary
  const sRows = d.stages.filter(s => S.f.stages.has(s)).map(s => {
    const ps = live.filter(p => p.stage === s);
    const nd = ps.filter(p => p.type !== 'Drawdown');
    return {s, n: ps.length, impact: ps.reduce((t, p) => t + (p.impact || 0), 0), ott: ps.reduce((t, p) => t + (p.ott || 0), 0),
      all: nd.reduce((t, p) => t + p.weighted, 0), cy: nd.reduce((t, p) => t + sumIn(series(p, 'rev'), a, a + 11), 0)};
  });
  const T = k => sRows.reduce((t, r) => t + r[k], 0);
  const revTip = 'Net of the PEPCO fee, weighted by confidence. Drawdowns are cash only, so they add no revenue.';
  $('#pStages').innerHTML = `<div class="card-head"><h2 data-tip="The packages on screen">By stage</h2></div>
    <table class="plain"><thead><tr><th class="l">Stage</th><th>Packages</th><th>Impact</th><th>On the table</th><th data-tip="${revTip}">All revenue</th><th data-tip="${revTip}">${fyLabel(fy)} revenue</th></tr></thead><tbody>
    ${sRows.map(r => `<tr><td class="l"><span class="sdot" style="background:var(--st-${r.s})"></span>${r.s}</td><td>${r.n}</td><td class="n">${fmt(r.impact)}</td><td class="n">${fmt(r.ott)}</td><td class="n">${fmt(r.all)}</td><td class="n">${fmt(r.cy)}</td></tr>`).join('')}
    <tr class="t"><td class="l">Total</td><td>${T('n')}</td><td class="n">${fmt(T('impact'))}</td><td class="n">${fmt(T('ott'))}</td><td class="n">${fmt(T('all'))}</td><td class="n">${fmt(T('cy'))}</td></tr>
    </tbody></table>`;
}

function pkgRow(p, vals, cols, ncol) {
  const code = S.code[p.owner] || (p.owner ? p.owner.split(' ').map(w => w[0]).join('') : '');
  const openCls = S.open === p.id ? 'open' : '';
  const meta = [esc(p.customer), p.type === 'Fixed Fee' ? 'Fixed fee' : esc(p.type)];
  if (p.confidence < 100) meta.push(`<span class="conf">${nf2.format(p.confidence)}% confidence</span>`);
  let html = `<tr class="pkg ${p.nullified ? 'null' : ''} ${openCls}" data-id="${p.id}">
    <td class="pk"><div class="pkcell">${avatar(p.customer)}
      <div class="pkmain" title="${esc(p.name)}"><div class="pname">${esc(p.name)}${chkMark(p)}</div><div class="pmeta">${meta.join('<i>·</i>')}</div></div>
      ${code ? `<span class="owner" title="Owner: ${esc(p.owner)}">${esc(code)}</span>` : ''}</div></td>${cells(vals, cols)}</tr>`;
  if (S.open === p.id) html += `<tr class="detail"><td colspan="${ncol}">${detail(p)}</td></tr>`;
  return html;
}

function chkMark(p) {
  const R = checksFor(p);
  return R.length ? `<span class="chkmark" data-tip="${esc(`<b>To check</b>${R.map(r => `<div>${esc(r.t)}</div>`).join('')}`)}">!</span>` : '';
}

function patternText(p) {
  if (p.pattern === 'Custom') return `Custom, ${p.custom_payments.length} payment${p.custom_payments.length === 1 ? '' : 's'}`;
  const n = p.payments_n || 1;
  const when = p.first_payment ? ` from ${dmy(p.first_payment)}` : '';
  if (p.pattern === 'Monthly') return `${n} monthly${when}`;
  if (p.pattern === 'Quarterly') return `${n} quarterly${when}`;
  if (p.pattern === 'Single') return `Single${p.first_payment ? `, ${dmy(p.first_payment)}` : ''}`;
  return `${p.pattern}${when}`;
}

function detail(p) {
  const byM = {};
  for (const [m, , v] of p.cash) byM[m] = (byM[m] || 0) + v;
  const pays = Object.entries(byM).map(([m, v]) => [Number(m), v]).filter(([, v]) => Math.round(v) !== 0).sort((a, b) => a[0] - b[0]);
  const f = (k, v, small) => `<div class="fact"><div class="k">${k}</div><div class="v ${small ? 'small' : ''}">${v}</div></div>`;
  const partner = p.partner ? `${esc(p.partner)} ${nf2.format(p.partner_pct)}%` : 'None';
  const money2 = p.type === 'Gainshare' ? f('Gainshare', `${nf2.format(p.gainshare_pct)}%`) :
    f(p.type === 'Drawdown' ? 'Drawdown amount' : 'Fee', money(p.fee));
  const notes = [];
  if (p.v1_revenue_months) notes.push('Revenue months carried over from Inside Track V1.');
  if (p.source === 'V1' && p.pattern === 'Custom') notes.push('Payment months carried over from Inside Track V1.');
  if (p.type === 'Drawdown') notes.push(p.offset === 'none' ? 'Offsets are fixed months from V1.' :
    `Netted off against ${esc(p.customer)}'s packages marked part of a drawdown, ${p.offset === 'late' ? 'latest' : 'earliest'} payments first.`);
  if (p.part_of_drawdown) notes.push(`Part of ${esc(p.customer)}'s drawdown.`);
  if (p.exclude_ttv) notes.push('Left out of time to value.');
  if (p.notes) notes.push(esc(p.notes));
  const R = checksFor(p);
  return `<div class="dbox">
    <div style="flex:1;min-width:420px">
      ${R.length ? `<div class="dchk"><b>To check</b>${R.map(r => `<div>${esc(r.t)}</div>`).join('')}</div>` : ''}
      <div class="facts">
        ${f('Impact', money(p.impact))}${f('On the table', money(p.ott))}${f('Revenue (net)', money(p.revenue))}
        ${f(`Weighted at ${nf2.format(p.confidence)}%`, money(p.weighted))}${money2}${f('Partner fee', partner, true)}
        ${f('Start', dmy(p.start), true)}${f('End', dmy(p.end), true)}${f('Duration', p.duration != null ? `${p.duration} days` : '-', true)}
        ${f('Payments', patternText(p), true)}${f('Owner', esc(p.owner || '-'), true)}${f('Spend in scope', money(p.scope), true)}
      </div>
      ${pays.length ? `<div class="paylist">${pays.map(([m, v]) => `<span class="${v < 0 ? 'neg' : ''}">${monLabel(m)} · ${money(v)}</span>`).join('')}</div>` : ''}
      ${notes.length ? `<div class="dnote">${notes.join(' ')}</div>` : ''}
      ${abacusLine(p)}
      <div class="dnote muted">#${p.id} · updated ${p.updated ? dmy(p.updated) : '-'}${p.updated_by ? ` by ${esc(p.updated_by)}` : ''}</div>
    </div>
    <div class="dactions">
      <button class="btn btn-primary btn-sm" data-act="edit" data-id="${p.id}">Edit</button>
      <button class="btn btn-ghost btn-sm" data-act="dup" data-id="${p.id}">Duplicate</button>
      <button class="btn btn-ghost btn-sm" data-act="null" data-id="${p.id}">${p.nullified ? 'Restore' : 'Nullify'}</button>
    </div></div>`;
}

/* ---------- Abacus 3.0: where each package is in the six steps (on the site, where both run) */
function abacusLine(p) {
  if (!S.abacus) return '';
  const a = S.abacus[String(p.id)];
  if (!a) return `<div class="dnote abl">Abacus 3.0: not tracked yet. <a href="/abacus3/#add-it=${p.id}">Add to Abacus</a></div>`;
  return `<div class="dnote abl">Abacus 3.0: <b>${a.closed ? 'Closed' : esc(a.title)}</b>, ${a.n} of ${a.of} tasks done. <a href="/abacus3/#it=${p.id}">Open in Abacus</a></div>`;
}
async function loadAbacus() {
  try {
    const r = await fetch('/api/abacus3/by-inside-track', {credentials: 'same-origin'});
    if (!r.ok) return;
    S.abacus = await r.json();
    if (S.view === 'packages' && S.open != null) refreshPackages();
  } catch (e) { /* no Abacus beside Inside Track (a PC): the line stays off */ }
}
function openFromHash() {
  // a link from Abacus 3.0: #pkg=<id> opens that package
  const m = location.hash.match(/^#pkg=(\d+)$/);
  if (!m || !S.pk[m[1]]) return;
  history.replaceState(null, '', location.pathname);
  const p = S.pk[m[1]];
  S.view = 'packages'; S.f.q = `${p.customer} ${p.name}`; S.open = p.id;
  render();
  document.querySelector(`[data-id="${p.id}"]`)?.scrollIntoView({block: 'center'});
}

/* ---------- charts (plain SVG, no library) */
function niceScale(lo, hi, n = 4) {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), r = raw / mag;
  const step = (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
  return {lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step};
}
// a bar with rounded ends only where it meets nothing (top of a positive stack, bottom of a negative one)
function barPath(x, y, w, h, rt, rb) {
  if (h <= 0 || w <= 0) return '';
  rt = Math.min(rt, h / 2, w / 2); rb = Math.min(rb, h / 2, w / 2);
  return `M${x},${y + rt}a${rt},${rt} 0 0 1 ${rt},${-rt}h${w - 2 * rt}a${rt},${rt} 0 0 1 ${rt},${rt}` +
    `v${h - rt - rb}a${rb},${rb} 0 0 1 ${-rb},${rb}h${-(w - 2 * rb)}a${rb},${rb} 0 0 1 ${-rb},${-rb}z`;
}
function axisMoney(v) {
  if (v === 0) return '0';
  const a = Math.abs(v), s = v < 0 ? '-' : '';
  if (a >= 1e6) return `${s}£${+(a / 1e6).toFixed(2)}m`;
  if (a >= 1e3) return `${s}£${+(a / 1e3).toFixed(0)}k`;
  return `${s}£${Math.round(a)}`;
}
function tipRow(label, v, colour, cls = '') {
  return `<div class="tr ${cls}"><span>${colour ? `<i style="background:${colour}"></i>` : ''}${label}</span><span>${money(v)}</span></div>`;
}
const STAGE_COLOUR = s => getComputedStyle(document.documentElement).getPropertyValue(`--st-${s}`).trim();

// Packages page: the grid's columns as bars, stacked by stage (most certain at the bottom).
function stageChart(live, cols) {
  const el = $('#pChart');
  if (!el) return;
  let bars = cols.filter(c => c.cls === 'k-sub');
  if (!bars.length) bars = cols.filter(c => ['k-prev', 'k-fy', 'k-next'].includes(c.cls));
  const stages = S.data.stages.filter(s => S.f.stages.has(s));
  const by = {};
  for (const s of stages) by[s] = live.filter(p => p.stage === s);
  const data = bars.map(c => {
    const seg = stages.map(s => [s, by[s].reduce((t, p) => t + sumIn(series(p), c.from, c.to), 0)]);
    return {c, seg, total: seg.reduce((t, [, v]) => t + v, 0)};
  });
  const what = S.measure === 'cash' ? 'Cash in' : 'Revenue';
  $('#cTitle').textContent = `${what} ${S.cols === 'Years' ? 'by year' : `by ${S.cols === 'Quarters' ? 'quarter' : 'month'}, ${fyLabel(S.fy)}`}`;
  $('#cLegend').innerHTML = stages.slice().reverse().map(s => `<span><i style="background:var(--st-${s})"></i>${s}</span>`).join('');
  let hi = 0, lo = 0;
  for (const b of data) {
    let pos = 0, neg = 0;
    for (const [, v] of b.seg) { if (v > 0) pos += v; else neg += v; }
    hi = Math.max(hi, pos); lo = Math.min(lo, neg);
  }
  // gridlines step from the positive side; a small negative (a drawdown netted off) only
  // gets the room it needs below zero, not a whole step
  const sc = niceScale(0, Math.max(hi, -lo) * 1.1);
  sc.lo = lo < 0 ? Math.max(lo * 1.25, -sc.hi) : 0;
  el.innerHTML = '';  // measure the space the card gives, not the last drawing
  const W = Math.max(300, el.clientWidth), H = Math.max(200, el.clientHeight || 230);
  const pl = 50, pr = 4, pt = 18, pb = 24, ih = H - pt - pb;
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  const band = (W - pl - pr) / Math.max(1, data.length);
  const bw = Math.min(band * 0.62, 70);
  let svg = '';
  for (let v = Math.ceil(sc.lo / sc.step - 1e-9) * sc.step; v <= sc.hi + 1e-6; v += sc.step) {
    svg += `<line class="${Math.abs(v) < 1e-6 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/>` +
      `<text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${axisMoney(v)}</text>`;
  }
  if (sc.lo < 0) svg += `<line class="zero" x1="${pl}" x2="${W - pr}" y1="${y(0)}" y2="${y(0)}"/>`;
  data.forEach((b, i) => {
    const x = pl + band * i + (band - bw) / 2;
    // order bottom-up: Collected first
    const order = b.seg.slice().reverse();
    const posSegs = order.filter(([, v]) => Math.round(v) > 0), negSegs = order.filter(([, v]) => Math.round(v) < 0);
    let acc = 0;
    posSegs.forEach(([s, v], k) => {
      const top = y(acc + v), bot = y(acc), last = k === posSegs.length - 1;
      svg += `<path d="${barPath(x, top, bw, Math.max(0, bot - top - (k ? 2 : 0)), last ? 4 : 0, 0)}" fill="var(--st-${s})"/>`;
      acc += v;
    });
    acc = 0;
    negSegs.forEach(([s, v], k) => {
      const top = y(acc), bot = y(acc + v), last = k === negSegs.length - 1;
      svg += `<path d="${barPath(x, top + (k ? 2 : 0), bw, Math.max(0, bot - top - (k ? 2 : 0)), 0, last ? 4 : 0)}" fill="var(--st-${s})"/>`;
      acc += v;
    });
    const posTop = y(posSegs.reduce((t, [, v]) => t + v, 0));
    if (Math.round(b.total) !== 0 && bw >= 30) svg += `<text class="tot" x="${x + bw / 2}" y="${posTop - 6}" text-anchor="middle">${axisMoney(b.total)}</text>`;
    svg += `<text class="xl" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${b.c.label}</text>`;
    const tip = `<b>${esc(b.c.long || b.c.label)}</b>${b.seg.slice().reverse().filter(([, v]) => Math.round(v) !== 0)
      .map(([s, v]) => tipRow(s, v, STAGE_COLOUR(s))).join('')}${tipRow('Total', b.total, '', 't')}`;
    svg += `<rect class="hit" x="${pl + band * i + 2}" y="${pt - 14}" width="${band - 4}" height="${ih + 14}" rx="6" data-tip="${esc(tip)}"/>`;
  });
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc($('#cTitle').textContent)}; the same figures are in the table below">${svg}</svg>`;
}

/* ---------- financials */
const COST_LINES =[['staff', 'Internal staff costs'], ['consultants', 'External consultant costs'], ['overheads', 'Overheads']];
function financialsBar() {
  const b = S.data.bank || {};
  // folded with the Packages filters (one remembered setting, S.fold): one row, the year on the right
  if (S.fold) {
    const bm = /^(\d{4})-(\d{2})/.exec(b.month || '');
    const bank = b.balance != null && bm ? `, bank ${money(b.balance)} at the end of ${MON[Number(bm[2]) - 1]} ${bm[1]}` : '';
    return `<div class="fold-l"><button class="foldbtn" id="fFold" data-tip="Columns and the bank balance" aria-expanded="false">${FUNNEL_ICON}Filters${CHEV_ICON}</button>
      <span class="fold-cols">${S.cols}${bank}</span></div>
    <div class="bar-right"><div class="bar-row">${fySwitch()}</div></div>`;
  }
  return `${colTicks()}
    <div class="bar-right">
      <div class="bar-row">${fySwitch()}</div>
      <div class="bar-row bankform"><span>Bank balance at the end of</span>
        <input type="month" id="bankM" value="${esc(b.month || '')}">
        <input type="text" id="bankV" placeholder="£ balance" value="${b.balance != null ? moneyIn(b.balance) : ''}">
        <button class="btn btn-ghost btn-sm" id="bankSave">Set</button><button class="foldbtn sm open" id="fFold" aria-expanded="true">Hide filters${CHEV_ICON}</button></div>
    </div>`;
}
function hasMarks() {
  return Object.values(S.data.cost_marks || {}).some(m => Object.keys(m || {}).length);
}
function financialsShell() {
  return `<div class="card flush" style="margin-top:18px"><div class="card-head"><h2 data-tip="Money in and revenue come from the packages">Cash flow and P&amp;L</h2></div>
    <div class="gridwrap" id="fGrid"></div></div>`;
}
// hover on a cost line: how to type costs in
function costTip() {
  const typed = S.cols === 'Months' ? 'Click a month to type its figure.' : 'Tick Months to type costs in.';
  const v1 = hasMarks() ? (S.cols === 'Months' ? ' A teal corner marks a quarter total copied from V1.' : ' Costs copied from V1 are quarter totals.') : '';
  return typed + v1;
}
function costSeries(line) {
  const c = (S.data.costs || {})[line] || {};
  return Object.entries(c).map(([k, v]) => [miOf(k), v]);
}
// Every Financials line as [month, amount] lists; Headlines and KPI 6 use the same figures.
function finSeries() {
  const d = S.data, live = d.packages.filter(p => !p.nullified);
  const L = {};
  d.cash_cats.forEach((c, i) => { L[c] = live.flatMap(p => p.cash.filter(x => x[1] === i).map(([m, , v]) => [m, v])); });
  L.inflows = [].concat(...d.cash_cats.map(c => L[c]));
  COST_LINES.forEach(([k]) => { L[k] = costSeries(k).map(([m, v]) => [m, -v]); });
  L.outflows = [].concat(L.staff, L.consultants, L.overheads);
  L.opcf = [].concat(L.inflows, L.outflows);
  L.nonop = costSeries('nonop');
  L.move = [].concat(L.opcf, L.nonop);
  L.rev = live.flatMap(p => p.rev);
  L.ye = live.flatMap(p => p.ye);
  L.earned = [].concat(L.rev, L.ye);
  L.profit = [].concat(L.earned, L.outflows);
  // bank balance at the end of month m, worked forwards or backwards from the balance typed in
  const b = d.bank || {};
  L.bankAt = m => {
    if (!b.month || b.balance == null) return null;
    const am = miOf(b.month);
    return m >= am ? b.balance + sumIn(L.move, am + 1, m) : b.balance - sumIn(L.move, m + 1, am);
  };
  return L;
}
function refreshFinancials() {
  const d = S.data, cols = colDefs(), L = finSeries(), b = d.bank || {}, marks = d.cost_marks || {};
  const editable = S.cols === 'Months';
  const head = `<thead><tr><th class="pk l"></th>${headCells(cols)}</tr></thead>`;
  const line = (key, label, cls = '', opts = {}) => {
    const vals = rowVals(L[key], cols);
    const drill = opts.drill;
    const isOpen = drill && S.finOpen.has(key);
    let tds = cells(vals, cols);
    if (opts.cost && editable) {
      tds = cols.map((c, i) => {
        if (c.gap) return '<td class="gap"></td>';
        if (c.month === undefined) return cell(vals[i], c);
        const mk = (marks[key] || {})[keyOf(c.month)];
        return cell(vals[i], c, `edit ${mk ? 'mk' : ''}`, `data-line="${key}" data-month="${keyOf(c.month)}" title="${mk ? `${esc(mk)}. ` : ''}Click to type the figure for ${monLabel(c.month)}"`);
      }).join('');
    }
    let html = `<tr class="ln ${cls} ${drill ? 'drill' : ''} ${isOpen ? 'open' : ''}" data-key="${key}"><td class="pk"${opts.q ? ` data-tip="${esc(opts.q)}"` : ''}>${drill ? '<span class="chev">&#9656;</span>' : ''}<span class="lname">${label}</span></td>${tds}</tr>`;
    if (isOpen) html += drillRows(drill, cols);
    return html;
  };
  const bankRow = `<tr class="ln bank"><td class="pk"${b.month ? ` data-tip="From the balance at the end of ${monLabel(miOf(b.month))}"` : ''}><span class="lname">Bank balance</span>${b.month ? '' : '<span class="q">set a balance above</span>'}</td>${cols.map(c => {
    if (c.gap) return '<td class="gap"></td>';
    if (['Earlier', 'Later', 'Total'].includes(c.label)) return `<td class="n ${c.cls}"></td>`;
    const v = L.bankAt(c.to);
    return v == null ? `<td class="n ${c.cls}"><span class="v z">-</span></td>` : cell(v, c);
  }).join('')}</tr>`;
  const hd = t => `<tr class="hd"><td class="pk">${t}</td>${cols.map(c => c.gap ? '<td class="gap"></td>' : '<td></td>').join('')}</tr>`;
  const catIx = Object.fromEntries(d.cash_cats.map((c, i) => [c, i]));
  const body = [
    hd('Cash flow'),
    line('Drawdown', 'Drawdown', '', {drill: {cat: catIx.Drawdown}}),
    line('Wave', 'Wave work packages', '', {drill: {cat: catIx.Wave}, q: 'Paid in a year after the end date'}),
    line('Carryover', 'Carryover work packages', '', {drill: {cat: catIx.Carryover}, q: 'Started in an earlier year'}),
    line('New', 'New work packages', '', {drill: {cat: catIx.New}, q: 'Started this year'}),
    line('inflows', 'Total inflows', 'sum'),
    line('staff', 'Internal staff costs', '', {cost: true, q: costTip()}),
    line('consultants', 'External consultant costs', '', {cost: true, q: costTip()}),
    line('overheads', 'Overheads', '', {cost: true, q: costTip()}),
    line('outflows', 'Operating outflows', 'sum'),
    line('opcf', 'Operating cash flow', 'key'),
    line('nonop', 'Non-operating cash flow', '', {cost: true, q: `Type outflows as negatives. ${costTip()}`}),
    line('move', 'Cash flow movement', 'key'),
    bankRow,
    hd('P&amp;L'),
    line('rev', 'Revenue', '', {drill: {rev: true}}),
    line('ye', 'Year end adjustments', ''),
    line('earned', 'Total earned revenue', 'sum'),
    line('outflows', 'Operating costs (see above)', ''),
    line('profit', 'Operating profit', 'key'),
  ].join('');
  $('#fGrid').innerHTML = `<table class="grid fin${S.cols !== 'Years' ? ' m' : ''}">${head}<tbody>${body}</tbody></table>`;
}
function drillRows(drill, cols) {
  const lo = fyStart(S.fy - 1), hi = fyStart(S.fy + 1) + 11, fyA = fyStart(S.fy);
  const rows = [];
  for (const p of S.data.packages) {
    if (p.nullified) continue;
    const ser = drill.rev ? p.rev : p.cash.filter(c => c[1] === drill.cat).map(([m, , v]) => [m, v]);
    if (!ser.some(([m, v]) => m >= lo && m <= hi && Math.round(v) !== 0)) continue;
    rows.push([p, rowVals(ser, cols), sumIn(ser, fyA, fyA + 11)]);
  }
  rows.sort((a, b) => Math.abs(b[2]) - Math.abs(a[2]));
  if (!rows.length) return `<tr class="sub"><td class="pk muted">Nothing in these years</td>${cols.map(c => c.gap ? '<td class="gap"></td>' : '<td></td>').join('')}</tr>`;
  return rows.map(([p, vals]) => `<tr class="sub"><td class="pk">${esc(p.customer)} · ${esc(p.name)}</td>${cells(vals, cols)}</tr>`).join('');
}

/* ---------- headlines (V1's Spend / Collect / Generate against budget) */
const HL = [
  {k: 'spend', name: 'Spend', sub: 'Costs out', sign: -1, lowGood: true, ser: L => L.outflows,
   what: 'Internal staff, external consultants and overheads, from the Financials page.'},
  {k: 'collect', name: 'Collect', sub: 'Cash in', ser: L => L.inflows,
   what: 'Cash in from every package that is not nullified, weighted by confidence (total inflows).'},
  {k: 'generate', name: 'Generate', sub: 'Revenue earned', ser: L => L.earned,
   what: 'Revenue earned in the P&L, weighted by confidence.'},
];
const HL_COL = {budget: '#0E9C8E', done: '#1663C7', rest: '#86B2EA'};
function headlinesBar() {
  // one row, like KPIs and Changes (21 Dec 2026): the period buttons stay on screen
  return `<div class="bar-title">Headlines</div>${seg('hq', [['0', 'Full year'], ['1', 'Q1'], ['2', 'Q2'], ['3', 'Q3'], ['4', 'Q4']], String(S.hq))}
    <div class="bar-right"><div class="bar-row">${fySwitch()}</div></div>`;
}
function hlRange() {
  const a = fyStart(S.fy);
  return S.hq ? [a + 3 * (S.hq - 1), a + 3 * S.hq - 1] : [a, a + 11];
}
function budgetsFor(fy) {
  const b = (S.data.budgets || {})[String(fy)] || {};
  return Object.fromEntries(HL.map(h => [h.k, [0, 1, 2, 3].map(i => (b[h.k] || [])[i] ?? null)]));
}
function headlinesShell() {
  return `<div class="hl-head"><h1>Headline numbers <b>${fyLabel(S.fy)}${S.hq ? ` Q${S.hq}` : ''}</b></h1><div class="legend" id="hlLegend"></div></div>
    <div class="card hl-chart"><div class="plot" id="hlChart"></div></div>
    <div class="hl-cards" id="hlCards"></div>
    <div class="card" id="hlBudget"></div>`;
}
// Costs copied from V1 are lump sums ("V1 Q3 2026/27 total", "V1 2025/26 total") in one month.
// A lump that covers months both inside and outside the period on screen can't be split, so
// the period's spend isn't known: returns that lump's label, or ''.
function lumpAcross(from, to) {
  const l = lumps().find(x => x.from <= to && x.to >= from && !(x.from >= from && x.to <= to));
  return l ? l.label : '';
}
function headlineRows() {
  const L = finSeries(), [from, to] = hlRange(), t = S.data.today_mi, bud = budgetsFor(S.fy);
  const qs = S.hq ? [S.hq] : [1, 2, 3, 4];
  const lump = lumpAcross(from, to);
  return HL.map(h => {
    const ser = h.ser(L), sg = h.sign || 1;
    let done = sg * sumIn(ser, from, Math.min(to, t));
    let rest = sg * sumIn(ser, Math.max(from, t + 1), to);
    let unsplit = h.k === 'spend' ? lump : '', src = '';
    // a finished quarter of a year whose costs are one figure: V1's Headline Numbers quarter, if on file
    const v1 = quarterSpend(S.fy);
    if (unsplit && S.hq && to < t && v1 && v1.amounts[S.hq - 1] != null) {
      done = v1.amounts[S.hq - 1]; rest = 0; unsplit = ''; src = v1.source;
    }
    const vals = qs.map(q => bud[h.k][q - 1]);
    const typed = vals.filter(v => v != null);
    return {...h, done, rest, fc: done + rest, budget: typed.length ? typed.reduce((s, v) => s + v, 0) : null,
      missing: typed.length && typed.length < vals.length ? qs.filter((q, i) => vals[i] == null) : [],
      unsplit, src};
  });
}
function refreshHeadlines(keepForm = false) {
  const t = S.data.today_mi, [from, to] = hlRange();
  const span = S.hq ? 'quarter' : 'year';
  const doneLbl = `To end ${MON[t % 12]} ${String(Math.floor(t / 12)).slice(2)}`;
  const restLbl = `Rest of ${span}`;
  const rows = headlineRows();
  $('#hlLegend').innerHTML = `<span><i style="background:${HL_COL.budget}"></i>Budget</span>
    <span><i style="background:${HL_COL.done}"></i>${doneLbl}</span><span><i class="hatch"></i>${restLbl}</span>`;

  // chart: one scale for all three, as in V1
  const el = $('#hlChart');
  el.innerHTML = '';
  const W = Math.max(520, el.clientWidth), H = 360, pl = 58, pr = 6, pt = 44, pb = 30, ih = H - pt - pb;
  const top = Math.max(1, ...rows.map(r => Math.max(r.budget || 0, r.unsplit ? 0 : Math.max(r.fc, r.done))));
  const sc = niceScale(0, top * 1.12);
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  const pw = (W - pl - pr) / 3, bw = Math.min(pw * 0.3, 120);
  let svg = `<defs><pattern id="hlHatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
    <rect width="6" height="6" fill="${HL_COL.rest}"/><rect width="1.6" height="6" fill="#4C8FE0"/></pattern></defs>`;
  for (let v = sc.lo; v <= sc.hi + 1e-6; v += sc.step) {
    svg += `<line class="${v === 0 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${axisMoney(v)}</text>`;
  }
  rows.forEach((r, i) => {
    const x0 = pl + pw * i, cx = x0 + pw / 2;
    if (i) svg += `<line class="sep" x1="${x0}" x2="${x0}" y1="${pt - 34}" y2="${y(0)}"/>`;
    svg += `<text class="pt" x="${cx}" y="${pt - 18}" text-anchor="middle">${r.name.toUpperCase()}</text>`;
    const bx = cx - bw - 7, fx = cx + 7;
    if (r.budget != null && r.budget > 0) {
      svg += `<path d="${barPath(bx, y(r.budget), bw, y(0) - y(r.budget), 4, 0)}" fill="${HL_COL.budget}"/>` +
        `<text class="tot" x="${bx + bw / 2}" y="${y(r.budget) - 7}" text-anchor="middle">${axisMoney(r.budget)}</text>`;
    } else {
      svg += `<text x="${bx + bw / 2}" y="${y(0) - 10}" text-anchor="middle">No budget</text>`;
    }
    const d = Math.max(0, r.done), rest = Math.max(0, r.rest);
    if (r.unsplit) {
      svg += `<text class="na" x="${fx + bw / 2}" y="${y(0) - 28}" text-anchor="middle">Not split</text><text x="${fx + bw / 2}" y="${y(0) - 10}" text-anchor="middle">by quarter</text>`;
    } else {
      if (d > 0) svg += `<path d="${barPath(fx, y(d), bw, y(0) - y(d), rest > 0 ? 0 : 4, 0)}" fill="${HL_COL.done}"/>`;
      if (rest > 0) svg += `<path d="${barPath(fx, y(d + rest), bw, Math.max(0, y(d) - y(d + rest) - (d > 0 ? 2 : 0)), 4, 0)}" fill="url(#hlHatch)"/>`;
      svg += `<text class="tot" x="${fx + bw / 2}" y="${y(Math.max(0, r.fc)) - 7}" text-anchor="middle">${axisMoney(r.fc)}</text>`;
    }
    svg += `<text class="xl" x="${bx + bw / 2}" y="${H - 8}" text-anchor="middle">${r.missing.length ? 'Budget (part)' : 'Budget'}</text><text class="xl" x="${fx + bw / 2}" y="${H - 8}" text-anchor="middle">Forecast</text>`;
    const tip = `<b>${r.name}</b> · ${r.sub.toLowerCase()}${r.budget != null ? tipRow(r.missing.length ? `Budget (no Q${r.missing.join(', Q')})` : 'Budget', r.budget, HL_COL.budget) : ''}` +
      (r.unsplit ? `<div class="tr">Costs on file: ${esc(r.unsplit)}</div>` :
        `${tipRow(doneLbl, r.done, HL_COL.done)}${tipRow(restLbl, r.rest, HL_COL.rest)}${tipRow('Forecast', r.fc, '', 't')}` +
        (r.src ? `<div class="tr sm"><span>${esc(r.src)}</span></div>` : ''));
    svg += `<rect class="hit" x="${x0 + 4}" y="${pt - 8}" width="${pw - 8}" height="${ih + 8}" rx="8" data-tip="${esc(tip)}"/>`;
  });
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Spend, collect and generate against budget; the figures are in the cards below">${svg}</svg>`;

  // the three cards
  const tLbl = `${MON[t % 12]} ${String(Math.floor(t / 12)).slice(2)}`;
  $('#hlCards').innerHTML = rows.map(r => {
    // only judge against a whole budget: a year with some quarters blank is not compared
    let state = 'none', txt = 'No budget yet', bud = 'Type it in below', icon = '';
    if (r.budget != null) bud = `Budget ${money(r.budget)}`;
    if (r.unsplit) {
      txt = S.hq ? 'Year total only' : 'Quarter totals only';
    } else if (r.budget != null && r.missing.length) {
      txt = `No Q${r.missing.join(', Q')} budget`;
      bud = `Budget for Q${[1, 2, 3, 4].filter(q => !r.missing.includes(q)).join(', Q')} only: ${money(r.budget)}`;
    } else if (r.budget != null) {
      const diff = r.fc - r.budget, ok = r.lowGood ? diff <= 0 : diff >= 0;
      state = ok ? 'good' : 'bad';
      icon = Math.round(diff) === 0 ? '' : diff > 0 ? '&#9650; ' : '&#9660; ';
      txt = Math.round(diff) === 0 ? 'On budget' : `${money(Math.abs(diff))} ${r.lowGood ? (diff > 0 ? 'over' : 'under') : (diff > 0 ? 'ahead of' : 'behind')} budget`;
    }
    const split = r.unsplit ? `${esc(r.unsplit.replace(/^V1 /, 'V1\'s '))} is one figure, so this ${span} can't be picked out` :
      r.src ? `${esc(r.src)}` :
      from > t ? `All still to come` : to <= t ? `The ${span} is over` :
      `${money(r.done)} to end ${tLbl}, ${money(r.rest)} still to come`;
    const tip = `<b>${r.name}</b> · ${r.sub.toLowerCase()}<div class="tr sm"><span>${split}</span></div><div class="tr sm"><span>${esc(r.what)}</span></div>`;
    // say plainly that the big number is the forecast for the whole period, and what is in to date
    const what = to <= t ? (S.hq ? `Q${S.hq}` : 'Year') : `${S.hq ? `Q${S.hq}` : 'Full year'} forecast`;
    const sofar = !r.unsplit && !r.src && from <= t && t < to ? `<span class="sofar">${doneLbl} <b>${money(r.done)}</b></span>` : '';
    return `<div class="hlc ${state}" data-tip="${esc(tip)}"><div class="no">${r.name}<span>${what}</span></div>
      <div class="big">${r.unsplit ? 'Not split' : money(r.fc)}</div>
      <div class="state">${icon}${txt}</div>
      <div class="foot">${sofar}<span class="bud">${bud}</span></div></div>`;
  }).join('');
  if (!keepForm) budgetForm(); else budgetTotals();
}
function budgetForm() {
  const bud = budgetsFor(S.fy), a = fyStart(S.fy);
  const qh = [1, 2, 3, 4].map(q => `<th>Q${q}<span>${MON[(a + 3 * (q - 1)) % 12]} to ${MON[(a + 3 * q - 1) % 12]}</span></th>`).join('');
  $('#hlBudget').innerHTML = `<div class="card-head"><h2 data-tip="Type a budget for each quarter. It saves when you leave the box.">Budgets ${fyLabel(S.fy)}</h2></div>
    <table class="plain budget"><thead><tr><th class="l"></th>${qh}<th>Full year</th></tr></thead><tbody>
    ${HL.map(h => `<tr><td class="l" data-tip="${esc(`${h.sub}. ${h.what}`)}"><b>${h.name}</b></td>
      ${[1, 2, 3, 4].map(q => `<td><span class="bin"><i>£</i><input type="text" inputmode="decimal" data-bud="${h.k}" data-q="${q}" value="${moneyIn(bud[h.k][q - 1])}" placeholder="-"></span></td>`).join('')}
      <td class="fyt" id="bt-${h.k}"></td></tr>`).join('')}
    </tbody></table>`;
  budgetTotals();
}
function budgetTotals() {
  const bud = budgetsFor(S.fy);
  for (const h of HL) {
    const el = $(`#bt-${h.k}`);
    const typed = bud[h.k].filter(v => v != null);
    if (el) el.textContent = typed.length ? money(typed.reduce((s, v) => s + v, 0)) : '-';
  }
}
async function saveBudget(inp) {
  const v = parseMoney(inp.value), measure = inp.dataset.bud, q = Number(inp.dataset.q);
  const cur = budgetsFor(S.fy)[measure][q - 1];
  inp.value = moneyIn(v);
  if (v === cur) return;
  try {
    const j = await api('PUT', '/api/budget', {fy: S.fy, measure, q, amount: v});
    setData(j.data);
    refreshHeadlines(true);
  } catch (e) { toast(e.message, true); }
}

/* ---------- KPIs */
function kpiQuarter() {
  const t = S.data.today_mi, fy = fyOf(t), a = fyStart(fy);
  const q0 = a + 3 * Math.floor((t - a) / 3), q = Math.floor((t - a) / 3) + 1;
  return {t, fy, a, q0, q, label: `Q${q} ${fyLabel(fy)} (${MON[q0 % 12]} to ${MON[(q0 + 2) % 12]} ${Math.floor((q0 + 2) / 12)})`};
}
function kpisBar() {
  return `<div class="bar-title">KPIs</div>${seg('kv', [['look', 'Lookahead'], ['fva', 'Forecast vs actual'], ['sum', 'Summary']], S.kv)}
    ${S.kv === 'sum' ? `<div class="bar-note">As at <b>${dmy(S.data.today)}</b> · ${kpiQuarter().label}</div>` : S.kv === 'look' ? `<div class="bar-right"><div class="bar-row">${fySwitch()}</div></div>` : ''}`;
}
function kpisShell() { return S.kv === 'sum' ? kpisView() : S.kv === 'fva' ? fvaShell() : lookShell(); }
function refreshKpis() { if (S.kv === 'look') refreshLook(); if (S.kv === 'fva') refreshFva(); }
function kpisView() {
  const d = S.data, live = d.packages.filter(p => !p.nullified);
  const {fy, a, q0, label: qLabel} = kpiQuarter();
  const qEndIso = (() => { const y = Math.floor((q0 + 2) / 12), m = (q0 + 2) % 12 + 1; return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); })();
  const fyStartIso = `${fy}-04-01`;
  const today = d.today;
  const plus3 = (() => { const [y, m, dd] = today.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1 + 3, dd)); return x.toISOString().slice(0, 10); })();

  const k1 = live.reduce((s, p) => s + sumIn(series(p, 'cash'), q0, q0 + 2), 0);
  const k2 = live.reduce((s, p) => s + sumIn(series(p, 'rev'), a, q0 + 2), 0);
  const ttv = live.filter(p => p.stage !== 'Pipeline' && !p.exclude_ttv && p.type !== 'Drawdown' && p.start && p.end &&
    p.end >= fyStartIso && p.end <= qEndIso).sort((x, y) => x.end.localeCompare(y.end));
  const k3 = ttv.length ? ttv.reduce((s, p) => s + p.duration + 1, 0) / ttv.length : null;
  const starting = live.filter(p => p.type !== 'Drawdown' && p.start && p.start >= today && p.start < plus3).sort((x, y) => x.start.localeCompare(y.start));
  const k4 = starting.reduce((s, p) => s + p.weighted, 0);
  const pipeCust = {};
  for (const p of live) {
    if (p.stage !== 'Pipeline' || p.type === 'Drawdown' || p.confidence < 50) continue;
    const c = pipeCust[p.customer] ||= {customer: p.customer, full: 0, disc: 0, confs: []};
    c.full += p.revenue; c.disc += p.weighted; c.confs.push(p.confidence);
  }
  const pc = Object.values(pipeCust).sort((x, y) => y.full - x.full);
  const k5 = pc.filter(c => c.full >= 50000).length;

  // H2 bank balance from Financials, if a balance has been set
  const b = d.bank || {};
  let k6 = null;
  if (b.month && b.balance != null) {
    const L = finSeries();
    let s = 0; for (let m = a + 6; m <= a + 11; m++) s += L.bankAt(m);
    k6 = s / 6;
  }
  // costs copied from V1 sit in each quarter's last month, so month-end balances inside a quarter run high
  const h2Marked = Object.values(d.cost_marks || {}).some(mk => Object.keys(mk || {}).some(k => miOf(k) >= a + 6 && miOf(k) <= a + 11));
  const card = (no, title, val, target, good, why, rule, more, warn = '') => {
    const state = good === null ? 'none' : good ? 'good' : 'bad';
    const stateTxt = good === null ? (target ? 'Not tracked yet' : 'No target') : good ? '&#10003; On target' : '&#10007; Off target';
    const open = S.kpiOpen.has(no);
    return `<div class="kpi ${state}"><div class="no">KPI ${no}</div><h3 data-tip="${esc(why)}">${title}</h3>
      <div class="val">${val}</div>
      <div class="meta"><span class="state">${stateTxt}</span>${target ? `<span class="tgt">Target ${target}</span>` : ''}</div>
      ${warn ? `<div class="kwarn" data-tip="${esc(warn)}">Reads high</div>` : ''}
      <details class="rule"><summary>How it's worked out</summary>${rule}</details>
      ${more ? `<div class="more"><button class="link" data-kpi="${no}">${open ? 'Hide' : 'Show'} the packages</button>${open ? more : ''}</div>` : ''}</div>`;
  };
  const tbl = (hdr, rows) => `<table class="plain" style="margin-top:8px"><thead><tr>${hdr.map((h, i) => `<th class="${i < 2 ? 'l' : ''}">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td class="l muted" colspan="${hdr.length}">None</td></tr>`}</tbody></table>`;
  return `<div class="kpis">
    ${card(1, 'Value of cash collected this quarter', money(k1), '£300k', k1 >= 300000,
      'Critical business health number given our cost structure.', `Cash in during ${qLabel}, confidence-weighted, including months still to come.`)}
    ${card(2, 'Value of revenue earned YTD at end of current quarter', money(k2), '', null,
      'Ensures we are delivering value rhythmically; a leading indicator for next quarter cash flows.', `P&amp;L revenue from 1 Apr ${fy} to the end of ${qLabel.split(' (')[0]}.`)}
    ${card(3, 'Time to value for work packages closed YTD at end of current quarter', k3 === null ? '-' : `${Math.round(k3)} days`, '90 days', k3 === null ? null : k3 <= 90,
      'Confirms we are meeting the customer promise and can deliver 4 cycles a year.', 'Average days from start to end, both days counted, for packages ending this year up to the quarter end. Leaves out pipeline, drawdowns and packages marked "leave out of time to value".',
      tbl(['Customer', 'Package', 'Start', 'End', 'Days', 'Revenue'], ttv.map(p => `<tr><td class="l">${esc(p.customer)}</td><td class="l">${esc(p.name)}</td><td>${dmy(p.start)}</td><td>${dmy(p.end)}</td><td>${p.duration + 1}</td><td class="n">${fmt(p.revenue)}</td></tr>`)))}
    ${card(4, 'Value of work packages (discounted for confidence) starting next 3 months rolling', money(k4), '£300k', k4 >= 300000,
      'Avoids switchover lulls as we progress through phases of work.', `Weighted revenue of packages starting ${dmy(today)} to ${dmy(plus3)}.`,
      tbl(['Customer', 'Package', 'Start', 'Revenue', 'Confidence', 'Weighted'], starting.map(p => `<tr><td class="l">${esc(p.customer)}</td><td class="l">${esc(p.name)}</td><td>${dmy(p.start)}</td><td class="n">${fmt(p.revenue)}</td><td>${nf2.format(p.confidence)}%</td><td class="n">${fmt(p.weighted)}</td></tr>`)))}
    ${card(5, 'No. pipeline customers with £50k+ potential revenue (undiscounted) at 50%+ confidence', `${k5}`, '5', k5 >= 5,
      'A medium-term view of new business health.', 'Pipeline-stage packages at 50% confidence or more, added up by customer at 100%.',
      tbl(['Customer', '', 'Full revenue', 'Discounted', 'Avg confidence'], pc.map(c => `<tr><td class="l">${esc(c.customer)}</td><td class="l">${c.full >= 50000 ? '£50k+' : ''}</td><td class="n">${fmt(c.full)}</td><td class="n">${fmt(c.disc)}</td><td>${Math.round(c.confs.reduce((s, x) => s + x, 0) / c.confs.length)}%</td></tr>`)))}
    ${card(6, 'Average H2 bank balance', k6 === null ? '-' : money(k6), '£200k', k6 === null ? null : k6 >= 200000,
      'Enables focus on delivery and growth rather than short-term cash firefighting.', k6 === null ? 'Needs a bank balance and the costs, typed in on the Financials tab.' : `Average month-end balance, Oct ${fy} to Mar ${fy + 1}, from the Financials tab.${h2Marked ? ' The costs copied from V1 are quarter totals in each quarter\'s last month, so this reads high until monthly costs are typed in.' : ''}`,
      '', k6 !== null && h2Marked ? 'Costs copied from V1 are quarter totals, so month-end balances inside a quarter run high.' : '')}
    ${card(7, 'Operating margin of work packages closed YTD', '-', '28%', null,
      'Warns us on underpricing and whether we are delivering efficiently.', 'Worked out by hand in V1 too: it needs time spent per package, which Inside Track does not hold.')}
  </div>`;
}

/* ---------- KPIs lookahead: V1's "KPIs Lookahead" page, six charts each against budget.
   Budgets the data file does not hold (bank balance, work won, FTEs) are typed in under the charts. */
const KL = {fc: '#1663C7', bud: '#0E9C8E', cost: '#C2477A', med: '#8E5CC9', roll: '#E07B24', bar: '#C9D9F0', barLine: '#8FB0DD'};
const KL_IDS = ['bank', 'ocf', 'ttv', 'fte', 'won', 'clv'];
const KIN_ROWS = [['bank', 'Bank balance budget'], ['won', 'Work won budget'], ['fte', 'FTEs'], ['fte_budget', 'Budget FTEs']];
function kinFor(fy) {
  const k = (S.data.kpi_inputs || {})[String(fy)] || {};
  return Object.fromEntries(KIN_ROWS.map(([r]) => [r, Array.from({length: 12}, (_, i) => (k[r] || [])[i] ?? null)]));
}
// the month the lookahead runs to: this month, when it falls inside the year on screen (and is not its last)
function lookCut() {
  const a = fyStart(S.fy), t = S.data.today_mi;
  return t >= a && t < a + 11 ? t : null;
}
function lookShell() {
  const cut = lookCut();
  return `<div class="hl-head"><h1>${cut != null ? `KPIs lookahead to <b>end ${monLabel(cut)}</b>` : `KPIs <b>${fyLabel(S.fy)}</b>`}</h1></div>
    <div class="kla-grid">${KL_IDS.map(k => `<div class="card kla" id="kl-${k}"></div>`).join('')}</div>
    ${cut != null ? bdShell() : ''}
    <div id="kinBox"></div>`;
}
const mEndIso = m => new Date(Date.UTC(Math.floor(m / 12), m % 12 + 1, 0)).toISOString().slice(0, 10);
const kAvg = xs => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null;
const kMed = xs => { if (!xs.length) return null; const s = [...xs].sort((p, q) => p - q), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const kSigned = v => `${v > 0 ? '+' : ''}${kmoney(v)}`;
const kDays = v => `${Math.round(v)} days`;
const kDaysSigned = v => `${v > 0 ? '+' : ''}${Math.round(v)} days`;
const kRow = (label, text, col) => `<div class="tr"><span>${col ? `<i style="background:${col}"></i>` : ''}${label}</span><span>${text}</span></div>`;

function refreshLook(keepForm = false) {
  const d = S.data, L = finSeries(), a = fyStart(S.fy), cut = lookCut();
  const kin = kinFor(S.fy), kinPrev = kinFor(S.fy - 1), bud = budgetsFor(S.fy);
  const live = d.packages.filter(p => !p.nullified);
  const months = Array.from({length: 13}, (_, i) => a - 1 + i);  // March before the year, then April to March
  const val = (pts, m) => { const p = pts.find(q => q[0] === m); return p ? p[1] : null; };
  const qb = (k, m) => { const v = bud[k][Math.floor((m - a) / 3)]; return v == null ? null : v / 3; };  // a quarter's budget, spread over its months
  const sumQb = (k, m) => { let s = 0; for (let x = a; x <= m; x++) { const v = qb(k, x); if (v == null) return null; s += v; } return s; };
  const cards = [];

  // 1 bank balance
  const bankF = months.map(m => [m, L.bankAt(m)]);
  const bankB = months.map(m => [m, m >= a ? kin.bank[m - a] : kinPrev.bank[11]]);
  cards.push({k: 'bank', name: 'Bank balance', axis: axisMoney, fmt: kmoney, fmtD: kSigned, unit: 1000,
    why: 'Month-end bank balance from the Financials page. The budget is typed in below the charts. Costs copied from V1 are quarter totals, so the months inside a quarter read high.',
    lines: [{name: 'Forecast', col: KL.fc, pts: bankF}, {name: 'Budget', col: KL.bud, pts: bankB}],
    num: m => val(bankF, m), budAt: m => val(bankB, m),
    rows: m => [['Forecast', val(bankF, m), KL.fc], ['Budget', val(bankB, m), KL.bud]].map(([l, v, c]) => v == null ? '' : kRow(l, money(v), c)).join(''),
    empty: 'Set a bank balance on the Financials page'});

  // 2 operating cash flow: cash in and costs out, added up from April
  const coll = months.map(m => [m, m < a ? 0 : sumIn(L.inflows, a, m)]);
  const cost = months.map(m => [m, m < a ? 0 : -sumIn(L.outflows, a, m)]);
  const ocf = m => val(coll, m) - val(cost, m);
  const ocfB = m => { const c = sumQb('collect', m), s = sumQb('spend', m); return c == null || s == null ? null : c - s; };
  cards.push({k: 'ocf', name: 'Operating cash flow', axis: axisMoney, fmt: kSigned, fmtD: kSigned, unit: 1000, zero: true,
    why: 'Cash in from customers less the costs of running the business, added up from April. Budget: the Collect budgets less the Spend budgets from Headlines, each quarter spread evenly over its months.',
    lines: [{name: 'Revenue collected', col: KL.fc, pts: coll}, {name: 'Costs out', col: KL.cost, pts: cost}],
    num: ocf, budAt: m => m < a ? null : ocfB(m),
    rows: m => kRow('Revenue collected', money(val(coll, m)), KL.fc) + kRow('Costs out', money(val(cost, m)), KL.cost) +
      `<div class="tr t"><span>Operating cash flow</span><span>${money(ocf(m))}</span></div>` + (m >= a && ocfB(m) != null ? kRow('Budget', money(ocfB(m))) : '')});

  // 3 time to value: running average of the packages finishing this year, at each end date
  const fyA = `${S.fy}-04-01`, fyZ = mEndIso(a + 11);
  const elig = live.filter(p => p.stage !== 'Pipeline' && !p.exclude_ttv && p.type !== 'Drawdown' && p.start && p.end);
  const days = p => p.duration + 1;  // both days counted, as V1 does
  const inFy = elig.filter(p => p.end >= fyA && p.end <= fyZ).sort((x, y) => x.end.localeCompare(y.end));
  const xOf = iso => { const [y, mo, dd] = iso.split('-').map(Number); return y * 12 + mo - 2 + dd / new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
  const runPts = f => inFy.flatMap((p, i) => i + 1 < inFy.length && inFy[i + 1].end === p.end ? [] : [[xOf(p.end), f(inFy.slice(0, i + 1).map(days))]]);
  const ttvAt = (m, f = kAvg) => f(inFy.filter(p => p.end <= mEndIso(m)).map(days));
  const roll = m => kAvg(elig.filter(p => p.end > mEndIso(m - 12) && p.end <= mEndIso(m)).map(days));
  cards.push({k: 'ttv', name: 'Time to value', axis: v => `${Math.round(v)} days`, fmt: kDays, fmtD: kDaysSigned, unit: 1, zero: true, low: true,
    why: 'Average days from start to end, both days counted, of the work packages finishing this year, updated at each end date. Leaves out pipeline, drawdowns and packages marked to leave out. Rolling 12m: packages finishing in the 12 months to each month end. Budget 90 days.',
    lines: [{name: 'Forecast', col: KL.fc, pts: runPts(kAvg)}, {name: 'Budget', col: KL.bud, pts: [[a - 1, 90], [a + 11, 90]], dots: false},
      {name: 'Median', col: KL.med, pts: runPts(kMed), w: 1.8}, {name: 'Rolling 12m', col: KL.roll, pts: months.slice(1).map(m => [m, roll(m)]), w: 1.8}],
    num: m => ttvAt(m), budAt: () => 90,
    rows: m => [['Forecast', ttvAt(m), KL.fc], ['Median', ttvAt(m, kMed), KL.med], ['Rolling 12m', m >= a ? roll(m) : null, KL.roll], ['Budget', 90, KL.bud]]
      .map(([l, v, c]) => v == null ? '' : kRow(l, kDays(v), c)).join('') +
      `<div class="tr sm"><span>${inFy.filter(p => p.end <= mEndIso(m)).length} packages finished this year by then</span></div>`});

  // 4 revenue per FTE: revenue earned so far, scaled to 12 months, over the average FTEs so far
  const ytdAvg = (arr, m) => { const xs = arr.slice(0, m - a + 1); return xs.length && xs.every(v => v != null && v > 0) ? kAvg(xs) : null; };
  const rpf = m => { const f = ytdAvg(kin.fte, m); return f ? sumIn(L.earned, a, m) * 12 / (m - a + 1) / f : null; };
  const rpfB = m => { const f = ytdAvg(kin.fte_budget, m), g = sumQb('generate', m); return f && g != null ? g * 12 / (m - a + 1) / f : null; };
  const fm = months.slice(1);
  cards.push({k: 'fte', name: 'Revenue per FTE', axis: axisMoney, fmt: kmoney, fmtD: kSigned, unit: 1000, zero: true,
    why: 'Revenue earned so far this year, scaled up to 12 months, divided by the average number of FTEs so far. Budget: the Generate budgets from Headlines over the budget FTEs. FTEs are typed in below the charts.',
    bars: {name: 'Forecast', col: KL.bar, stroke: KL.barLine, pts: fm.map(m => [m, rpf(m)])},
    lines: [{name: 'Budget', col: KL.bud, pts: fm.map(m => [m, rpfB(m)]), dots: false}],
    num: m => rpf(m), budAt: m => rpfB(m),
    rows: m => m < a ? '' : [['Forecast', rpf(m), KL.barLine], ['Budget', rpfB(m), KL.bud]].map(([l, v, c]) => v == null ? '' : kRow(l, money(v), c)).join('') +
      kRow('Revenue so far', money(sumIn(L.earned, a, m))) + (ytdAvg(kin.fte, m) ? kRow('Average FTEs', nf2.format(ytdAvg(kin.fte, m))) : ''),
    empty: 'Type the FTEs below the charts'});

  // 5 work won: this year's revenue, counted at each package's start date (earlier starts count in March)
  const won0 = live.map(p => [p.start ? Math.max(miOf(p.start), a - 1) : a - 1, sumIn(series(p, 'rev'), a, a + 11)]).filter(([, v]) => Math.round(v) !== 0);
  const wonAt = m => won0.reduce((s, [sm, v]) => s + (sm <= m ? v : 0), 0);
  const wonF = months.map(m => [m, wonAt(m)]), wonB = months.map(m => [m, m >= a ? kin.won[m - a] : null]);
  cards.push({k: 'won', name: `${fyLabel(S.fy)} work won`, axis: axisMoney, fmt: kmoney, fmtD: kSigned, unit: 1000, zero: true,
    why: `${fyLabel(S.fy)} revenue, counted on each work package's start date; packages that started before April count in March. Weighted by confidence. The budget is a running total, typed in below the charts.`,
    lines: [{name: 'Forecast', col: KL.fc, pts: wonF}, {name: 'Budget', col: KL.bud, pts: wonB}],
    num: m => val(wonF, m), budAt: m => val(wonB, m),
    rows: m => [['Forecast', val(wonF, m), KL.fc], ['Budget', val(wonB, m), KL.bud]].map(([l, v, c]) => v == null ? '' : kRow(l, money(v), c)).join('')});

  // 6 customer lifetime value: all-time revenue of packages started by each month end, per customer
  const clvPk = live.filter(p => !p.part_of_drawdown && p.start).map(p => [p.start, (p.gross ?? p.revenue) * p.confidence / 100, p.customer.trim().toLowerCase()]);
  const clv = m => { const e = mEndIso(m); let tot = 0; const cs = new Set(); for (const [s, v, c] of clvPk) if (s <= e) { tot += v; cs.add(c); } return [cs.size ? tot / cs.size : null, cs.size, tot]; };
  const clvF = months.map(m => [m, clv(m)[0]]);
  cards.push({k: 'clv', name: 'Customer lifetime value', axis: axisMoney, fmt: kmoney, fmtD: kSigned, unit: 1000, zero: true,
    why: 'All-time revenue of the work packages started by each month end, before the PEPCO fee and weighted by confidence, divided by the number of customers. Revenue counts on the start date, even where the end date is next year. Drawdowns count; packages that are part of a drawdown do not, so nothing counts twice. No budget.',
    lines: [{name: 'Forecast', col: KL.fc, pts: clvF}],
    num: m => val(clvF, m), budAt: () => null,
    rows: m => { const [v, n, tot] = clv(m); return v == null ? '' : kRow('Per customer', money(v), KL.fc) + kRow('All revenue', money(tot)) + kRow('Customers', nf.format(n)); }});

  for (const c of cards) {
    const el = $(`#kl-${c.k}`);
    if (!el) continue;
    const keys = [...(c.bars ? [c.bars] : []), ...c.lines].map(l => `<span><i style="background:${l.col}${l.stroke ? `;box-shadow:inset 0 0 0 1px ${l.stroke}` : ''}"></i>${l.name}</span>`).join('');
    const pair = (lbl, m) => {
      const v = c.num(m), b = c.budAt(m), diff = v != null && b != null ? v - b : null;
      const cls = diff == null || Math.round(diff / c.unit) === 0 ? '' : (diff > 0) !== !!c.low ? 'good' : 'bad';
      return `<div><span>${lbl}</span><b>${v == null ? '-' : c.fmt(v)}</b></div>` +
        `<div><span>Vs budget</span><b class="${cls}"${b == null ? ' data-tip="No budget"' : ''}>${diff == null ? '-' : c.fmtD(diff)}</b></div>`;
    };
    el.innerHTML = `<div class="card-head"><h2 data-tip="${esc(c.why)}">${c.name}</h2><div class="legend">${keys}</div></div>
      <div class="plot"></div>
      <div class="kla-nums ${cut == null ? 'two' : ''}">${cut != null ? pair(`End ${monLabel(cut)}`, cut) : ''}${pair('End of year', a + 11)}</div>`;
    klChart(el.querySelector('.plot'), c, a, cut);
  }
  if (!keepForm) kinForm();
  if (cut != null) refreshBurn();
}

function klChart(el, c, a, cut) {
  const W = Math.max(300, el.clientWidth), H = 220, pl = 58, pr = 14, pt = 26, pb = 24, ih = H - pt - pb;
  const x0 = a - 1, x1 = a + 11, band = (W - pl - pr) / (x1 - x0 + 1), x = v => pl + band * (v - x0 + 0.5);
  const ok = v => v != null && isFinite(v);
  const all = [...c.lines.flatMap(l => l.pts.map(p => p[1])), ...(c.bars ? c.bars.pts.map(p => p[1]) : [])].filter(ok);
  const real = [...c.lines.filter(l => l.name !== 'Budget').flatMap(l => l.pts.map(p => p[1])), ...(c.bars ? c.bars.pts.map(p => p[1]) : [])].filter(ok);
  if (!real.length) { el.innerHTML = `<div class="kla-empty">${c.empty || 'Nothing on file for this year'}</div>`; return; }
  let lo = Math.min(...all), hi = Math.max(...all);
  const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.1 || 1;
  const sc = niceScale(c.zero ? Math.min(0, lo) : lo - pad, hi + pad);
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  let svg = '';
  for (let v = sc.lo; v <= sc.hi + 1e-6; v += sc.step) {
    svg += `<line class="${Math.abs(v) < 1e-9 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${c.axis(v)}</text>`;
  }
  for (let m = x0; m <= x1; m += 3) svg += `<text x="${x(m)}" y="${H - 6}" text-anchor="middle">${monLabel(m)}</text>`;
  if (cut != null) svg += `<line class="kl-cut" x1="${x(cut)}" x2="${x(cut)}" y1="${pt - 6}" y2="${pt + ih}"/><text class="kl-cutl" x="${x(cut)}" y="${pt - 11}" text-anchor="middle">End ${monLabel(cut)}</text>`;
  if (c.bars) {
    const bw = band * 0.62;
    for (const [m, v] of c.bars.pts) if (ok(v)) svg += `<path d="${barPath(x(m) - bw / 2, y(Math.max(0, v)), bw, Math.abs(y(v) - y(0)), 3, 0)}" fill="${c.bars.col}" stroke="${c.bars.stroke}" stroke-width="1"/>`;
  }
  for (const l of c.lines) {
    let path = '', pen = false;
    for (const [px, v] of l.pts) { if (!ok(v)) { pen = false; continue; } path += `${pen ? 'L' : 'M'}${x(px).toFixed(1)},${y(v).toFixed(1)}`; pen = true; }
    if (path && l.line !== false) svg += `<path d="${path}" fill="none" stroke="${l.col}" stroke-width="${l.w || 2.2}" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (l.dots !== false) for (const [px, v] of l.pts) if (ok(v)) svg += `<circle cx="${x(px).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${l.line === false ? 4.5 : 2.8}" fill="${l.col}"${l.line === false ? ' stroke="#fff" stroke-width="1.5"' : ''}/>`;
  }
  for (let m = x0; m <= x1; m++) {
    const rows = c.rows(m);
    if (rows) svg += `<rect class="hit" x="${x(m) - band / 2}" y="${pt}" width="${band}" height="${ih}" data-tip="${esc(`<b>${m === cut ? 'End ' : ''}${monLabel(m)}</b>${rows}`)}"/>`;
  }
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.name)} by month">${svg}</svg>`;
}

function kinForm() {
  const a = fyStart(S.fy), kin = kinFor(S.fy);
  const head = Array.from({length: 12}, (_, i) => `<th>${monLabel(a + i)}</th>`).join('');
  $('#kinBox').innerHTML = `<details class="card kin" ${S.kinOpen ? 'open' : ''}><summary data-tip="Bank balance budget: each month end. Work won budget: the running total. Saves when you leave the box.">Budgets and FTEs, ${fyLabel(S.fy)}</summary>
    <div class="gridwrap"><table class="plain kin-t"><thead><tr><th class="l"></th>${head}</tr></thead><tbody>
    ${KIN_ROWS.map(([r, name]) => `<tr><td class="l">${name}</td>${kin[r].map((v, i) => `<td><input type="text" inputmode="decimal" data-kin="${r}" data-i="${i}" value="${moneyIn(v)}" placeholder="-"></td>`).join('')}</tr>`).join('')}
    </tbody></table></div></details>`;
  $('#kinBox details').addEventListener('toggle', e => { S.kinOpen = e.target.open; });
}
async function saveKin(inp) {
  const v = parseMoney(inp.value), row = inp.dataset.kin, i = Number(inp.dataset.i);
  const cur = kinFor(S.fy)[row][i];
  inp.value = moneyIn(v);
  if (v === cur) return;
  try {
    const j = await api('PUT', '/api/kpi_input', {fy: S.fy, row, i, amount: v});
    setData(j.data);
    refreshLook(true);
  } catch (e) { toast(e.message, true); }
}

/* ---------- sprint burndowns, as on V1's KPIs page (from /api/jira/burndown) */
const BD = {rem: '#1663C7', guide: 'rgba(11,42,74,.55)'};
const bdDate = iso => new Date(iso + 'T12:00:00Z');
const bdDay = iso => `${bdDate(iso).toLocaleDateString('en-GB', {weekday: 'short', timeZone: 'UTC'})} ${bdDate(iso).getUTCDate()}`;
const bdMon = iso => MON[bdDate(iso).getUTCMonth()];
// "Mon 14 to Fri 18 Dec", or "Mon 28 Sep to Fri 2 Oct" when the week crosses a month
const bdRange = mon => { const fri = new Date(bdDate(mon).getTime() + 4 * 864e5).toISOString().slice(0, 10);
  return `${bdDay(mon)}${bdMon(mon) === bdMon(fri) ? '' : ` ${bdMon(mon)}`} to ${bdDay(fri)} ${bdMon(fri)}`; };
const bdPct = (v, of) => of ? `${Math.round(v / of * 100)}%` : '-';
function bdShell() {
  return `<div class="bd-bar"><span class="jnote" id="bdNote"></span><button class="link" data-bdrefresh="1">Refresh</button></div>
    <div class="kla-grid bd-grid">${['last', 'this'].map(k => `<div class="card kla bd" id="bd-${k}"><div class="card-head"><h2>Burndown ${k} week</h2></div><div class="kla-empty">Reading Jira</div></div>`).join('')}</div>
    <div class="card kla vel" id="bd-vel"><div class="card-head"><h2>Points done each week</h2></div><div class="kla-empty">Reading Jira</div></div>`;
}
async function refreshBurn(force = false) {
  if (!$('#bd-last')) return;
  refreshVel(force);
  if (S.burn && !force && Date.now() - S.burnAt < 15 * 60e3) { drawBurn(); return; }
  if (S.burnBusy) return;
  S.burnBusy = true;
  const note = $('#bdNote');
  if (note) note.textContent = 'Reading Jira';
  try { S.burn = await api('GET', `/api/jira/burndown${force ? '?refresh=1' : ''}`); }
  catch (e) { S.burn = {error: e.message, weeks: {}}; }
  S.burnAt = Date.now();
  S.burnBusy = false;
  drawBurn();
}
function drawBurn() {
  const B = S.burn || {}, note = $('#bdNote');
  if (note) {
    const at = B.pulled_at ? new Date(B.pulled_at) : null;
    note.innerHTML = (at ? `<span data-tip="${esc(`Tickets labelled ${B.label || 'SCRUM'} in each week's sprints, rebuilt from each ticket's history. Kept for 15 minutes. Nothing here writes to Jira.`)}">Jira at ${at.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})}${at.toDateString() === new Date().toDateString() ? '' : `, ${at.toLocaleDateString('en-GB', {day: 'numeric', month: 'short'})}`}</span>` : '') +
      (B.error && at ? `<span class="bad" data-tip="${esc(B.error)}">Jira not reached</span>` : '');
  }
  for (const k of ['last', 'this']) {
    const el = $(`#bd-${k}`);
    if (!el) continue;
    const w = (B.weeks || {})[k];
    // the server shows the two weeks before when this week's sprints haven't started yet
    const ago = w && B.monday ? Math.round((bdDate(B.monday) - bdDate(w.monday)) / 7 / 864e5) : (k === 'last' ? 1 : 0);
    const title = `Burndown ${['this week', 'last week', 'the week before'][ago] || 'week'}`, past = ago > 0;
    if (!w) {
      el.innerHTML = `<div class="card-head"><h2>${title}</h2></div><div class="kla-empty">${esc(B.error || (k === 'this' ? 'No sprint has started this week yet' : 'No sprint last week'))}</div>`;
      continue;
    }
    const why = `Story points on tickets labelled ${B.label || 'SCRUM'} in ${w.sprints.join(', ')}. Remaining: of the points in the sprints ${past ? 'when they were completed' : 'now'}, those not yet Done at the end of each day.`;
    const T = w.total;
    const row = (r, cls = '') => `<tr class="${cls}"><td class="l">${esc(r.project)}</td><td>${nf2.format(r.start)}</td><td>${nf2.format(r.now)}</td>` +
      `<td>${nf2.format(r.done)}<small>${bdPct(r.done, r.now)}</small></td><td>${nf2.format(r.wip)}<small>${bdPct(r.wip, r.now)}</small></td></tr>`;
    const mv = (lbl, v, bad, tip) => `<div data-tip="${esc(tip)}"><span>${lbl}</span><b class="${Math.round(v * 100) ? (bad ? 'bad' : 'good') : ''}">${nf2.format(v)}</b></div>`;
    el.innerHTML = `<div class="card-head"><h2 data-tip="${esc(why)}">${title} <span class="bd-range">${bdRange(w.monday)}</span></h2>
        <div class="legend"><span><i style="background:${BD.rem}"></i>Remaining points</span></div></div>
      <div class="plot"></div>
      <div class="gridwrap"><table class="plain bd-t"><thead><tr><th class="l">Project</th>
        <th data-tip="Points in the sprints when they started">Start</th>
        <th data-tip="${past ? 'Points in the sprints when they were completed' : 'Points in the sprints now'}">Now</th>
        <th data-tip="Points in a Done status, and their share of Now">Done</th>
        <th data-tip="Points in an In Progress status, and their share of Now">WIP</th></tr></thead>
        <tbody>${w.rows.map(r => row(r)).join('')}${row({project: 'Total', ...T}, 't')}</tbody></table></div>
      <div class="kla-nums bd-mv">${mv('Removed', w.removed, 1, 'Points on tickets taken out of the sprints after they started')}${mv('Added', w.added, 0, 'Points on tickets put into the sprints after they started')}${mv('Reduced', w.reduced, 1, 'Points taken off tickets in the sprints after they started')}${mv('Increased', w.increased, 0, 'Points put on tickets in the sprints after they started')}</div>`;
    bdChart(el.querySelector('.plot'), w);
  }
}
function bdChart(el, w) {
  // weekdays only: nobody works Saturday or Sunday
  const days = w.days.filter(d => bdDate(d.day).getUTCDay() % 6 !== 0);
  const W = Math.max(300, el.clientWidth), H = 220, pl = 44, pr = 14, pt = 14, pb = 24, ih = H - pt - pb;
  const n = days.length, band = (W - pl - pr) / n, x = i => pl + band * (i + 0.5);
  const vals = days.map(d => d.remaining).filter(v => v != null);
  const sc = niceScale(0, Math.max(1, ...vals));
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  let svg = '';
  for (let v = sc.lo; v <= sc.hi + 1e-6; v += sc.step) svg += `<line class="${v === 0 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${nf.format(v)}</text>`;
  days.forEach((d, i) => { svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${bdDay(d.day)}</text>`; });
  const line = (key, col, dash) => {
    let p = '', pen = false;
    days.forEach((d, i) => { const v = d[key]; if (v == null) { pen = false; return; } p += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    return p ? `<path d="${p}" fill="none" stroke="${col}" stroke-width="${dash ? 1.8 : 2.4}"${dash ? ' stroke-dasharray="6 5"' : ''} stroke-linejoin="round" stroke-linecap="round"/>` : '';
  };
  svg += line('remaining', BD.rem, false);
  days.forEach((d, i) => { if (d.remaining != null) svg += `<circle cx="${x(i).toFixed(1)}" cy="${y(d.remaining).toFixed(1)}" r="3" fill="${BD.rem}"/>`; });
  days.forEach((d, i) => {
    const tip = `<b>${bdDay(d.day)} ${bdMon(d.day)}</b>${d.remaining != null ? kRow('Remaining', `${nf2.format(d.remaining)} pts`, BD.rem) : ''}`;
    svg += `<rect class="hit" x="${x(i) - band / 2}" y="${pt}" width="${band}" height="${ih}" data-tip="${esc(tip)}"/>`;
  });
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Remaining points by day">${svg}</svg>`;
}

/* ---------- points done each week (under the burndowns), from /api/jira/weekly */
async function refreshVel(force = false, tries = 0) {
  if (!$('#bd-vel')) return;
  if (S.vel && !force && !tries && Date.now() - S.velAt < 15 * 60e3) { drawVel(); return; }
  if (S.velBusy) return;
  S.velBusy = true;
  try { S.vel = await api('GET', '/api/jira/weekly'); }
  catch (e) { S.vel = {error: e.message}; }
  S.velAt = Date.now();
  S.velBusy = false;
  drawVel();
  if (S.vel.running && tries < 40) setTimeout(() => refreshVel(false, tries + 1), 4000);  // a sync is under way
}
function drawVel() {
  const el = $('#bd-vel');
  if (!el) return;
  const V = S.vel || {}, title = 'Points done each week';
  if (!V.weeks || !V.weeks.length) {
    el.innerHTML = `<div class="card-head"><h2>${title}</h2></div><div class="kla-empty">${esc(V.error || (V.running ? 'Reading Jira' : 'No Jira figures yet. Open the Jira tab to pull them.'))}</div>`;
    return;
  }
  const full = V.weeks.filter(w => !w.partial), cur = V.weeks.find(w => w.partial), last = full[full.length - 1];
  const avg = full.length ? full.reduce((s, w) => s + w.points, 0) / full.length : null;
  const why = `Story points on tickets labelled ${V.label || 'SCRUM'}, counted on the day each ticket was finished, Monday to Friday (we don't work weekends; anything finished on one counts in that week). ODM included, as in the burndowns. The dashed line is the average of the last ${full.length} full weeks.`;
  el.innerHTML = `<div class="card-head"><h2 data-tip="${esc(why)}">${title}</h2>
      <div class="legend"><span><i style="background:${KL.fc}"></i>Full week</span><span><i style="background:${KL.bar};box-shadow:inset 0 0 0 1px ${KL.barLine}"></i>This week so far</span><span><i class="dash"></i>Average</span></div></div>
    <div class="plot"></div>
    <div class="kla-nums three"><div><span>This week so far</span><b>${cur ? nf2.format(cur.points) : '-'}</b></div>
      <div><span>Last week</span><b>${last ? nf2.format(last.points) : '-'}</b></div>
      <div><span>${full.length}-week average</span><b>${avg == null ? '-' : nf.format(avg)}</b></div></div>`;
  velChart(el.querySelector('.plot'), V.weeks, avg);
}
function velChart(el, weeks, avg) {
  const W = Math.max(300, el.clientWidth), H = 200, pl = 44, pr = 14, pt = 14, pb = 24, ih = H - pt - pb;
  const n = weeks.length, band = (W - pl - pr) / n, x = i => pl + band * (i + 0.5);
  const sc = niceScale(0, Math.max(1, avg || 0, ...weeks.map(w => w.points)));
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  const every = band < 46 ? 2 : 1;
  let svg = '';
  for (let v = sc.lo; v <= sc.hi + 1e-6; v += sc.step) svg += `<line class="${v === 0 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${nf.format(v)}</text>`;
  const bw = band * 0.62;
  weeks.forEach((w, i) => {
    if (w.points > 0) svg += `<path d="${barPath(x(i) - bw / 2, y(w.points), bw, y(0) - y(w.points), 3, 0)}" fill="${w.partial ? KL.bar : KL.fc}"${w.partial ? ` stroke="${KL.barLine}" stroke-width="1"` : ''}/>`;
    if (i % every === (n - 1) % every) svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${bdDate(w.monday).getUTCDate()} ${bdMon(w.monday)}</text>`;
  });
  const lastFull = weeks.map(w => !w.partial).lastIndexOf(true);
  if (avg != null && lastFull >= 0) svg += `<line x1="${x(0) - band / 2}" x2="${x(lastFull) + band / 2}" y1="${y(avg)}" y2="${y(avg)}" stroke="${BD.guide}" stroke-width="1.8" stroke-dasharray="6 5"/>`;
  weeks.forEach((w, i) => {
    const tip = `<b>${bdRange(w.monday)}${w.partial ? ', so far' : ''}</b>${kRow('Points', nf2.format(w.points), w.partial ? KL.barLine : KL.fc)}${kRow('Tickets', nf.format(w.tickets))}` +
      w.top.map(([name, v]) => kRow(esc(name), nf2.format(v))).join('');
    svg += `<rect class="hit" x="${x(i) - band / 2}" y="${pt}" width="${band}" height="${ih}" data-tip="${esc(tip)}"/>`;
  });
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Points done each week">${svg}</svg>`;
}

/* ---------- forecast vs actual: each finished month now, against the forecasts saved earlier */
const mKey = m => `${Math.floor(m / 12)}-${String(m % 12 + 1).padStart(2, '0')}`;
const monLong = m => new Date(Date.UTC(Math.floor(m / 12), m % 12, 1)).toLocaleDateString('en-GB', {month: 'long', year: 'numeric', timeZone: 'UTC'});
function fvaShell() {
  return `<div class="hl-head"><h1>Forecast vs <b>actual</b></h1></div>
    <div class="kla-grid">${['cash', 'rev'].map(k => `<div class="card kla" id="fv-${k}"></div>`).join('')}</div>`;
}
function refreshFva() {
  const d = S.data, L = finSeries(), t = d.today_mi, F = d.forecasts || [];
  const snap = m => F.find(f => f.month === mKey(m));
  const firstSnap = F.length ? F.reduce((a, b) => (a.month <= b.month ? a : b)) : null;
  const months = Array.from({length: 13}, (_, i) => t - 12 + i);   // the last 12 finished months, then this month (empty)
  const cards = [
    {k: 'cash', name: 'Cash in', ser: L.inflows, what: 'Cash in'},
    {k: 'rev', name: 'Revenue', ser: L.earned, what: 'Revenue earned'},
  ];
  for (const c of cards) {
    const el = $(`#fv-${c.k}`);
    if (!el) continue;
    const fc = (m, back) => { const s = snap(m - back); return s ? (s[c.k][mKey(m)] ?? 0) : null; };
    const now = months.map(m => [m, m < t ? sumIn(c.ser, m, m) : null]);
    const same = months.map(m => [m, m < t ? fc(m, 0) : null]);
    const three = months.map(m => [m, m < t ? fc(m, 3) : null]);
    const why = `${c.what} each month as the packages say now (bars), against the forecast saved in that month and the one saved three months before (dots). Weighted by confidence, as on Financials. A forecast is saved the first time Inside Track is opened each month. "Now" is only as true as the updates made to the packages.`;
    const legend = `<div class="legend"><span><i style="background:${KL.bar};box-shadow:inset 0 0 0 1px ${KL.barLine}"></i>Now</span><span><i class="dot" style="background:${KL.fc}"></i>Forecast, same month</span><span><i class="dot" style="background:${KL.roll}"></i>Forecast, 3 months before</span></div>`;
    if (!same.concat(three).some(p => p[1] != null)) {
      const msg = firstSnap ? `The first forecast was saved on ${dmy(firstSnap.taken)}. The first comparison appears in ${monLong(miOf(firstSnap.month + '-01') + 1)}.` : 'No forecast saved yet.';
      el.innerHTML = `<div class="card-head"><h2 data-tip="${esc(why)}">${c.name}</h2>${legend}</div><div class="kla-empty">${esc(msg)}</div>`;
      continue;
    }
    const val = (pts, m) => { const p = pts.find(q => q[0] === m); return p ? p[1] : null; };
    const spec = {name: c.name, axis: axisMoney, zero: true,
      bars: {name: 'Now', col: KL.bar, stroke: KL.barLine, pts: now},
      lines: [{name: 'Forecast, same month', col: KL.fc, pts: same, line: false}, {name: 'Forecast, 3 months before', col: KL.roll, pts: three, line: false}],
      rows: m => {
        if (m >= t) return '';
        const s0 = snap(m), s3 = snap(m - 3), v = val(now, m), f0 = val(same, m), f3 = val(three, m);
        return kRow('Now', money(v), KL.barLine) +
          kRow(s0 ? `Forecast, saved ${dmy(s0.taken)}` : 'Forecast, same month', f0 == null ? 'Not saved' : money(f0), KL.fc) +
          kRow(s3 ? `Forecast, saved ${dmy(s3.taken)}` : 'Forecast, 3 months before', f3 == null ? 'Not saved' : money(f3), KL.roll) +
          (f0 ? kRow('Now vs forecast', `${Math.round(v / f0 * 100)}%`) : '');
      }};
    const lm = t - 1, v = val(now, lm), f0 = val(same, lm), f3 = val(three, lm);
    const pc = f0 ? Math.round(v / f0 * 100) : null;
    el.innerHTML = `<div class="card-head"><h2 data-tip="${esc(why)}">${c.name}</h2>${legend}</div>
      <div class="plot"></div>
      <div class="kla-nums"><div><span>${monLabel(lm)}, now</span><b>${kmoney(v)}</b></div>
        <div><span>Forecast that month</span><b>${f0 == null ? '-' : kmoney(f0)}</b></div>
        <div><span>Now vs forecast</span><b class="${pc == null || pc === 100 ? '' : pc > 100 ? 'good' : 'bad'}">${pc == null ? '-' : `${pc}%`}</b></div>
        <div><span>3 months before</span><b>${f3 == null ? '-' : kmoney(f3)}</b></div></div>`;
    klChart(el.querySelector('.plot'), spec, t - 11, null);
  }
}

/* ---------- changes */
const FIELD = {customer: 'Customer', name: 'Name', owner: 'Owner', partner: 'Partner', notes: 'Notes', impact: 'Impact', scope: 'Spend in scope',
  ott: 'On the table', fee: 'Fee', revenue_manual: 'Revenue (by hand)', gainshare_pct: 'Gainshare %', partner_pct: 'Partner fee %',
  confidence: 'Confidence %', weeks_to_pay: 'Weeks to first payment', payments_n: 'No. payments', part_of_drawdown: 'Part of drawdown',
  exclude_ttv: 'Leave out of TTV', nullified: 'Nullified', stage: 'Stage', type: 'Type', rag: 'RAG', pattern: 'Payments', offset: 'Offset',
  start: 'Start', end: 'End', custom_payments: 'Custom payments'};
const COST_NAME = {staff: 'Internal staff costs', consultants: 'External consultant costs', overheads: 'Overheads', nonop: 'Non-operating cash flow'};
function fieldName(k) {
  const m = /^(staff|consultants|overheads|nonop) (\d{4}-\d{2})$/.exec(k);
  if (m) return `${COST_NAME[m[1]]}, ${monLabel(miOf(m[2]))}`;
  return FIELD[k] || esc(k);
}
function changesBar() {
  return `<div class="bar-title">Changes</div>${seg('chgDays', [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['0', 'All']], String(S.chgDays))}
    <div class="bar-right"><div class="bar-row"><div class="search">${SEARCH_ICON}<input id="cq" type="search" placeholder="Search changes" value="${esc(S.chgQ)}" autocomplete="off"></div></div></div>`;
}
function changesShell() {
  return `<div class="card" id="cList"></div>`;
}
function refreshChanges() {
  const d = S.data;
  const since = S.chgDays ? new Date(Date.now() - S.chgDays * 864e5).toISOString().slice(0, 10) : '';
  const q = S.chgQ.toLowerCase();
  const show = v => v === true ? 'Yes' : v === false ? 'No' : (v === null || v === '' || v === undefined) ? 'blank' : typeof v === 'number' ? nf2.format(v) : esc(v);
  const rows = d.changes.filter(c => (!since || c.when >= since) &&
    (!q || `${c.customer} ${c.name} ${c.who} ${c.action} ${JSON.stringify(c.diff)}`.toLowerCase().includes(q)));
  const imp = d.imported_at ? `<p class="muted" style="font-size:12.5px;margin-top:12px" data-tip="${esc(esc(d.imported_from))}">${d.packages.filter(p => p.source === 'V1').length} packages imported from V1 on ${dmyhm(d.imported_at)}</p>` : '';
  $('#cList').innerHTML = (rows.length ? `<table class="plain chg"><thead><tr><th class="l">When</th><th class="l">What</th><th class="l">Package</th><th class="l">Change</th></tr></thead><tbody>
    ${rows.map(c => `<tr><td class="l">${dmyhm(c.when)}<div class="who">${esc(c.who)}</div></td><td class="l"><span class="act ${esc(c.action)}">${esc(c.action)}</span></td>
      <td class="l">${c.id ? `<b>${esc(c.customer)}</b><br>${esc(c.name)}` : '<span class="muted">Financials</span>'}</td>
      <td class="l d">${Object.entries(c.diff || {}).map(([k, [o, n]]) => `${fieldName(k)}: <s>${show(o)}</s> <b>${show(n)}</b>`).join('<br>')}${!c.note ? '' : Object.keys(c.diff || {}).length ? ` <span class="cnote" data-tip="${esc(esc(c.note))}">i</span>` : `<div class="muted">${esc(c.note)}</div>`}</td></tr>`).join('')}
    </tbody></table>` : `<div class="empty">No changes ${S.chgDays ? `in the last ${S.chgDays} days` : 'yet'}.</div>`) + imp;
}

/* ---------- Jira: story points done, and what a point costs.
   The server keeps a copy of every done ticket (jira_points.py) and sends points by month and
   project for the tickets that count; costs and revenue come from the Financials figures here. */
const AREAS = ['Customer', 'Process and Ops', 'Marketing'];
const AREA_COL = {'Customer': '#1663C7', 'Process and Ops': '#0E9C8E', 'Marketing': '#7B5CD6'};
const JC = {cost: '#1663C7', rev: '#0E9C8E'};
const PINK = '#E2589A';   // the customer card's whole-project bar
const npts = v => nf.format(Math.round(v || 0));
let jiraTimer = null;

async function fetchJira() {
  try { S.jira = await api('GET', '/api/jira'); }
  catch (e) { S.jira = {...(S.jira || {has_copy: false}), running: false, error: e.message}; }
}
// first visit: read the copy, and sync when it is over six hours old
async function openJira() {
  await fetchJira();
  const J = S.jira;
  const stale = !J.has_copy || !J.pulled_at || Date.now() - Date.parse(J.pulled_at) > 3600e3;   // over an hour old
  if (J.configured && !J.running && stale) return syncJira(false, true);
  if (S.view === 'jira') render();
  if (J.running) watchJira();
}
async function syncJira(full, quiet = false) {
  try { S.jira = await api('POST', '/api/jira/sync', {full}); }
  catch (e) { if (!quiet) toast(e.message, true); S.jira = {...(S.jira || {has_copy: false}), error: e.message}; }
  if (S.view === 'jira') render();
  if (S.jira.running) watchJira(!quiet);
}
function watchJira(say = true) {
  clearTimeout(jiraTimer);
  jiraTimer = setTimeout(async () => {
    await fetchJira();
    if (S.jira.running) { if (S.view === 'jira') jiraNote(); watchJira(say); return; }
    if (S.view === 'jira') render();
    if (S.jira.error) toast(S.jira.error, true); else if (say) toast('Synced with Jira');
  }, 1200);
}
function jiraNote() {
  const J = S.jira, el = $('#jSyncNote'), btn = $('#jSync');
  if (btn) {
    btn.disabled = !!(J && J.running);
    btn.dataset.tip = J && J.pulled_at ? `Synced ${dmyhm(J.pulled_at)}` : 'Sync with Jira';
  }
  const load = $('#jLoad');
  if (load && J) load.textContent = `${npts(J.fetched)} tickets read`;
  if (!el) return;
  el.innerHTML = !J ? '' : J.running ? `<span class="jspin sm"></span>${npts(J.fetched)} tickets` :
    J.error && J.has_copy ? '<span class="bad">Sync failed</span>' : '';
  if (J && J.error) el.dataset.tip = esc(J.error); else delete el.dataset.tip;
}

function jiraBar() {
  return `<div class="bar-right">
      <div class="bar-row"><span class="jnote" id="jSyncNote"></span><button class="btn btn-ghost btn-sm" id="jSync" data-jsync="0">Sync</button>${fySwitch()}</div>
    </div>`;
}
function jiraShell() {
  return `<div class="hl-head jhead"><h1><span class="jword">Jira</span> points <b>${fyLabel(S.fy)}</b></h1></div>
    <div id="jBody"></div>`;
}

// V1's cost figures are lump sums ("V1 Q1 2026/27 total") kept in one month: [{from, to, label}]
function lumps(lines) {
  const out = [];
  for (const [line, marks] of Object.entries(S.data.cost_marks || {})) {
    if (lines && !lines.includes(line)) continue;
    for (const [k, label] of Object.entries(marks || {})) {
      const q = /Q([1-4]) (\d{4})\//.exec(label), y = /(\d{4})\/\d{2} total/.exec(label);
      let a, b;
      if (q) { a = fyStart(Number(q[2])) + 3 * (Number(q[1]) - 1); b = a + 2; }
      else if (y) { a = fyStart(Number(y[1])); b = a + 11; }
      else { a = b = miOf(k); }
      out.push({from: a, to: b, label});
    }
  }
  return out;
}
// V1's spend by quarter for a year whose costs are one year figure ({amounts: [q1..q4], source}),
// from V1's Headline Numbers (seed_v1_2025_quarters.py). One total, not split by cost line.
function quarterSpend(fy) {
  const q = (S.data.quarter_spend || {})[String(fy)];
  return q && Array.isArray(q.amounts) ? q : null;
}
// The finished periods whose operating costs (staff, consultants, overheads) are whole: each quarter
// with every month's cost on file, or the year when its costs only come as a year total. A year total
// that V1's Headline Numbers split by quarter (2025/26) shows as those quarters instead.
function costPeriods() {
  const t = S.data.today_mi, lines = ['staff', 'consultants', 'overheads'];
  const C = S.data.costs || {}, L = lumps(lines);
  const covered = m => lines.some(k => (C[k] || {})[keyOf(m)] != null) || L.some(l => l.from <= m && m <= l.to);
  const crossing = (a, b) => L.some(l => l.from <= b && l.to >= a && !(l.from >= a && l.to <= b));
  const whole = (a, b) => { for (let m = a; m <= b; m++) if (!covered(m)) return false; return !crossing(a, b); };
  const months = lines.flatMap(k => Object.keys(C[k] || {})).map(miOf);
  if (!months.length) return [];
  const out = [];
  for (let fy = fyOf(Math.min(...months)); fy <= fyOf(t); fy++) {
    const a = fyStart(fy);
    const done = [0, 1, 2, 3].map(q => ({from: a + 3 * q, to: a + 3 * q + 2, fy, q: q + 1, label: `Q${q + 1}`, sub: fyLabel(fy), long: `Q${q + 1} ${fyLabel(fy)}`}))
      .filter(q => q.to < t);
    const good = done.filter(q => whole(q.from, q.to));
    const qs = quarterSpend(fy);
    if (good.length < done.length && qs && done.every(q => whole(q.from, q.to) || qs.amounts[q.q - 1] != null)) {
      out.push(...done.map(q => whole(q.from, q.to) ? q : {...q, cost: qs.amounts[q.q - 1], v1q: qs.source}));
    } else if (good.length < done.length && a + 11 < t && whole(a, a + 11)) {
      out.push({from: a, to: a + 11, fy, year: true, label: fyLabel(fy), sub: 'Full year', long: fyLabel(fy)});
    } else out.push(...good);
  }
  const res = out.map(p => ({...p, cost: p.cost ?? lines.reduce((s, k) => s + sumIn(costSeries(k), p.from, p.to), 0)}));
  // 21 Dec 2026 ("make the jira page up to the date with the to now figures"): the quarter under way
  // joins when its costs are on file, counted to today. Its cost is the quarter's figure times the
  // days gone over the days in the quarter, and its revenue (on the Jira page) counts this month by
  // the days gone, as the customer card does. Both shares are estimates; the hovers say so.
  const fy = fyOf(t), qi = Math.floor((t - fyStart(fy)) / 3), from = fyStart(fy) + 3 * qi, to = from + 2;
  if (whole(from, to)) {
    const iso = S.data.today, day = Number(iso.slice(8, 10));
    const utc = m => Date.UTC(Math.floor(m / 12), m % 12, 1);
    const gone = Math.round((Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, day) - utc(from)) / 864e5) + 1;
    const qdays = Math.round((utc(to + 1) - utc(from)) / 864e5), dim = Math.round((utc(t + 1) - utc(t)) / 864e5);
    const full = lines.reduce((s, k) => s + sumIn(costSeries(k), from, to), 0), till = `${day} ${MON[t % 12]}`;
    res.push({from, to, fy, q: qi + 1, now: true, upto: t, day, dim, gone, qdays, full, cost: full * gone / qdays,
      label: `Q${qi + 1}`, sub: `to ${till}`, short: `Q${qi + 1} to ${till}`, long: `Q${qi + 1} ${fyLabel(fy)} to ${till}`,
      till: `${till} ${Math.floor(t / 12)}`});
  }
  return res;
}
// Revenue earned over a cost period; the quarter under way counts this month by the days gone.
const perRev = (L, p) => p.now ? sumIn(L.earned, p.from, p.upto - 1) + p.day / p.dim * sumIn(L.earned, p.upto, p.upto) : sumIn(L.earned, p.from, p.to);
// The hover lines that say how the quarter under way was counted.
const nowLines = p => p.now ? tipLine('Costs counted', `${p.gone} of ${p.qdays} days of ${money(p.full)}`) + tipLine(`${MON[p.upto % 12]} revenue counted`, `${p.day}/${p.dim} of the month`) : '';
// points by month: {mi: {by: {area: pts}, total, n, proj: {code: pts}}}
function jiraMonthly() {
  const J = S.jira, M = {};
  for (const [mi, c, p, n] of J.rows || []) {
    const area = (J.projects[c] || {}).area || 'Customer';
    const r = M[mi] || (M[mi] = {by: {}, total: 0, n: 0, proj: {}});
    r.by[area] = (r.by[area] || 0) + p; r.total += p; r.n += n;
    r.proj[c] = (r.proj[c] || 0) + p;
  }
  return M;
}
const ptsIn = (M, a, b) => { let s = 0; for (let m = a; m <= b; m++) s += M[m] ? M[m].total : 0; return s; };
function tipLine(label, text, colour = '', cls = '') {
  return `<div class="tr ${cls}"><span>${colour ? `<i style="background:${colour}"></i>` : ''}${label}</span><span>${text}</span></div>`;
}

function refreshJira(anim = true) {
  const J = S.jira, body = $('#jBody');
  if (!body) return;
  jiraNote();
  if (!J) { body.innerHTML = '<div class="loading">Reading the Jira figures...</div>'; openJira(); return; }
  if (!J.has_copy) {
    body.innerHTML = J.running ?
      `<div class="card jempty"><span class="jspin"></span><h2>Pulling every done ticket from Jira</h2><p id="jLoad"></p></div>` :
      !J.configured ?
      `<div class="card jempty"><h2>Jira is not set up on this PC</h2><p>${J.error ? `${esc(J.error)} ` : ''}Inside Track reads the Jira token Abacus and the Sprint Retro already use
        (JIRA_API_TOKEN), from 03 Live\\.env or the live process dashboard's .env. See README.md.</p></div>` :
      `<div class="card jempty"><h2>No Jira figures yet</h2>${J.error ? `<p class="bad">${esc(J.error)}</p>` : ''}<button class="btn btn-primary" data-jsync="1">Pull from Jira</button></div>`;
    jiraNote();
    return;
  }
  const t = S.data.today_mi, a = fyStart(S.fy), z = a + 11, M = jiraMonthly(), L = finSeries();
  const per = costPeriods().map(p => {
    const n = ptsIn(M, p.from, p.to), rev = perRev(L, p);
    return {...p, pts: n, rev, cpp: n ? p.cost / n : null, rpp: n ? rev / n : null};
  });
  const shown = per.filter(p => p.to <= z), cur = shown[shown.length - 1], prev = shown[shown.length - 2];
  const when = p => p.fy === S.fy ? (p.short || p.label) : p.long;

  // Three numbers, label and number only; the working is in each tile's hover.
  // Cost and revenue per point: the latest cost period, the quarter under way to today when its
  // costs are on file (21 Dec 2026). For a year before the costs on
  // file, revenue per point is the year's finished months on their own.
  const lastFin = Math.min(z, t - 1), nFin = lastFin - a + 1;
  const finNow = nFin > 0 ? ptsIn(M, a, lastFin) : 0, finThen = nFin > 0 ? ptsIn(M, a - 12, lastFin - 12) : 0;
  let cTile = {lbl: 'Cost per point', v: null, tip: per[0] ? `No costs on file before ${per[0].long}` : 'No costs on file'};
  let rTile = {lbl: 'Revenue per point', v: null, tip: ''};
  if (cur) {
    const d = prev && cur.cpp != null && prev.cpp != null ? cur.cpp - prev.cpp : null;
    const mg = cur.cpp != null && cur.rpp != null ? cur.rpp - cur.cpp : null;
    cTile = {lbl: `Cost per point, ${when(cur)}`, v: cur.cpp,
      tip: `<b>${cur.long}</b>${tipLine('Operating costs', money(cur.cost))}${tipLine('Points', npts(cur.pts))}` +
        (d != null ? tipLine(`Against ${prev.long}`, `${d < 0 ? '-' : '+'}${money(Math.abs(d))}`) : '') +
        (cur.now ? tipLine('Costs counted', `${cur.gone} of ${cur.qdays} days of ${money(cur.full)}`) : '')};
    rTile = {lbl: `Revenue per point, ${when(cur)}`, v: cur.rpp,
      tip: `<b>${cur.long}</b>${tipLine('Revenue earned', money(cur.rev))}${tipLine('Points', npts(cur.pts))}` +
        (mg != null ? tipLine(mg < 0 ? 'Below cost, per point' : 'Above cost, per point', money(Math.abs(mg))) : '') +
        (cur.now ? tipLine(`${MON[cur.upto % 12]} revenue counted`, `${cur.day}/${cur.dim} of the month`) : '')};
  } else if (finNow) {
    const rev = sumIn(L.earned, a, lastFin);
    rTile = {lbl: `Revenue per point, ${fyLabel(S.fy)}`, v: rev / finNow,
      tip: `<b>${fyLabel(S.fy)}</b>${tipLine('Revenue earned', money(rev))}${tipLine('Points', npts(finNow))}`};
  }
  const soFar = ptsIn(M, a, Math.min(z, t));
  // 21 Dec 2026 ("make it upto today"): the current year's tile names today, and its hover sets it
  // against the same days a year earlier (the server counts those by day, J.to_date).
  const TD = J.to_date, isNow = a <= t && t <= z && TD && TD.fy === S.fy;
  const dayName = iso => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]}`;
  const pa = J.pulled_at ? new Date(J.pulled_at) : null;
  const synced = pa ? `${pa.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'})}${pa.toDateString() === new Date().toDateString() ? ' today' : `, ${pa.toLocaleDateString('en-GB', {day: 'numeric', month: 'short'})}`}` : '';
  const pTile = isNow ?
    {lbl: `Points to ${dayName(TD.day)}`, v: soFar,
      tip: `<b>1 Apr to ${dayName(TD.day)}</b>${tipLine(fyLabel(S.fy), npts(TD.this))}${tipLine(`${fyLabel(S.fy - 1)}, to ${dayName(TD.last_day)} ${TD.last_day.slice(0, 4)}`, npts(TD.last))}` +
        (synced ? tipLine('Jira synced', synced) : '')} :
    {lbl: a <= t && t <= z ? 'Points so far' : 'Points', v: soFar,
      tip: finThen ? `<b>${nFin >= 12 ? 'Whole year' : `${MON[a % 12]} to ${MON[lastFin % 12]}`}</b>${tipLine(fyLabel(S.fy), npts(finNow))}${tipLine(fyLabel(S.fy - 1), npts(finThen))}` : ''};

  const tile = (cls, x, f) => `<div class="tile ${cls}"${x.tip ? ` data-tip="${esc(x.tip)}"` : ''}><div class="lbl">${x.lbl}</div>
    <div class="val" data-to="${x.v ?? ''}" data-f="${f}">${x.v == null ? '-' : f === 'm' ? money(x.v) : npts(x.v)}</div></div>`;
  body.innerHTML = `
    <div class="tiles jtiles">${tile('total', cTile, 'm')}${tile('teal', rTile, 'm')}${tile('', pTile, 'p')}</div>
    <div class="jrow">
      <div class="card chartcard${S.fs === 'cost' ? ' fs-on' : ''}" data-fsid="cost"><div class="card-head"><h2><span style="color:${JC.cost}">Cost</span> and <span style="color:${JC.rev}">revenue</span> per point</h2>
        ${seg('jp', [['q', 'Quarters'], ['y', 'Years']], S.jp, 'sm push')}${fsBtn('cost', false)}</div>
        <div class="plot" id="jCost"></div></div>
      <div class="card${S.fs === 'cust' ? ' fs-on' : ''}" data-fsid="cust"><div class="card-head"><h2>Revenue per point by customer, ${fyLabel(S.fy)}</h2><div class="legend" id="jCustLeg"></div>${fsBtn('cust')}</div>
        <div id="jCust"></div></div>
    </div>
    <div class="card chartcard${S.fs === 'mon' ? ' fs-on' : ''}" data-fsid="mon"><div class="card-head"><h2>Points each month</h2><div class="legend">
      ${AREAS.map(x => `<span><i style="background:${AREA_COL[x]}"></i>${x}</span>`).join('')}</div>${fsBtn('mon')}</div>
      <div class="plot" id="jMon"></div></div>
    <div class="jfoot" id="jFoot"></div>`;
  body.classList.toggle('anim', anim && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  cppChart(S.jp === 'y' ? yearSlots(M, per, L) : quarterSlots(per, z));
  monthChart(M);
  jiraFoot(custChart(M, per));
  if (body.classList.contains('anim')) countUp(body);
}
function countUp(root) {
  for (const el of $$('.val[data-to]', root)) {
    const to = Number(el.dataset.to), f = el.dataset.f === 'm' ? money : npts;
    if (!el.dataset.to || !isFinite(to)) continue;
    const t0 = performance.now(), dur = 800;
    const step = now => {
      const k = Math.min(1, Math.max(0, (now - t0) / dur)), e = 1 - (1 - k) ** 3;  // a frame can be stamped before t0
      el.textContent = f(to * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

// The cost and revenue chart's columns, by quarter: each finished cost period up to the year on screen,
// with the year written once, under its first column.
function quarterSlots(per, z) {
  return per.filter(p => p.to <= z).map((p, i, all) => ({...p, sub: p.now ? p.sub : p.year || (i && all[i - 1].fy === p.fy) ? '' : fyLabel(p.fy)}));
}
// By year: each whole financial year from the first with points in every month (Jira points start part
// way through 2020/21) to the year on screen. Revenue per point shows for every finished year; cost per
// point only where all twelve months are in the finished cost periods. The year under way is an empty slot.
function yearSlots(M, per, L) {
  const t = S.data.today_mi, seen = new Set((S.jira.rows || []).map(r => r[0]));
  if (!seen.size) return [];
  let first = null;
  for (let fy = fyOf(Math.min(...seen)); fy <= S.fy && first == null; fy++) {
    let every = true;
    for (let m = fyStart(fy); m < fyStart(fy) + 12; m++) if (!seen.has(m)) { every = false; break; }
    if (every) first = fy;
  }
  const out = [];
  for (let fy = first ?? S.fy + 1; fy <= S.fy; fy++) {
    const a = fyStart(fy), b = a + 11;
    if (a > t) break;
    if (b >= t) {
      // the year under way, to today (21 Dec 2026): its cost periods must cover April to this month
      const inYear = per.filter(p => p.from >= a && p.to <= b), nowP = inYear.find(p => p.now);
      const span = inYear.reduce((s, p) => s + Math.min(p.to, t) - p.from + 1, 0);
      const cost = nowP && span === t - a + 1 ? inYear.reduce((s, p) => s + p.cost, 0) : null;
      const pts = ptsIn(M, a, t), till = nowP ? nowP.till : null;
      if (!till) break;
      const rev = perRev(L, {now: true, from: a, upto: t, day: nowP.day, dim: nowP.dim});
      out.push({from: a, to: b, fy, label: fyLabel(fy), sub: `to ${nowP.sub.slice(3)}`, long: `${fyLabel(fy)} to ${nowP.sub.slice(3)}`, cost, pts, rev,
        now: true, upto: t, day: nowP.day, dim: nowP.dim, gone: nowP.gone, qdays: nowP.qdays, full: nowP.full, nowQ: nowP.label,
        cpp: cost != null && pts ? cost / pts : null, rpp: pts ? rev / pts : null});
      break;
    }
    const inYear = per.filter(p => p.from >= a && p.to <= b);
    const cost = inYear.reduce((s, p) => s + p.to - p.from + 1, 0) === 12 ? inYear.reduce((s, p) => s + p.cost, 0) : null;
    const pts = ptsIn(M, a, b), rev = sumIn(L.earned, a, b);
    out.push({from: a, to: b, fy, label: fyLabel(fy), sub: '', long: fyLabel(fy), cost, pts, rev,
      cpp: cost != null && pts ? cost / pts : null, rpp: pts ? rev / pts : null, v1q: (inYear.find(p => p.v1q) || {}).v1q});
  }
  return out;
}
// Cost and revenue per point for each column, side by side; a column with no costs on file shows
// revenue per point alone.
function cppChart(slots) {
  const el = $('#jCost');
  el.innerHTML = '';
  const real = slots;
  if (!real.length) {
    el.innerHTML = `<div class="jnone">${S.jp === 'y' ? 'No whole year yet' : 'No costs on file. Try Years.'}</div>`;
    return;
  }
  const W = Math.max(320, el.clientWidth), H = fsH(el, 300), pl = 50, pr = 8, pt = 26, pb = 44, ih = H - pt - pb;
  const sc = niceScale(0, Math.max(...real.flatMap(p => [p.cpp || 0, p.rpp || 0])) * 1.15);
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  // a wide gap inside each pair so the two value labels never touch
  const band = (W - pl - pr) / slots.length, bw = Math.min(24, band * 0.22), gap = Math.min(18, band * 0.2);
  let svg = '';
  for (let v = sc.lo; v <= sc.hi + 1e-6; v += sc.step) {
    svg += `<line class="${v === 0 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${axisMoney(v)}</text>`;
  }
  slots.forEach((p, i) => {
    const cx = pl + band * i + band / 2;
    svg += `<text class="xl" x="${cx}" y="${H - 24}" text-anchor="middle">${p.label}</text><text x="${cx}" y="${H - 8}" text-anchor="middle">${p.sub}</text>`;
    const bars = p.cpp != null && p.cpp > 0 ? [['cpp', JC.cost, cx - bw - gap / 2], ['rpp', JC.rev, cx + gap / 2]] : [['rpp', JC.rev, cx - bw / 2]];
    bars.forEach(([k, col, x], j) => {
      const v = p[k];
      if (v == null || v <= 0) return;
      svg += `<path class="jg${p.now ? ' part' : ''}" style="animation-delay:${i * 90 + j * 60}ms" d="${barPath(x, y(v), bw, y(0) - y(v), 4, 0)}" fill="${col}"/>` +
        `<text class="tot" x="${x + bw / 2}" y="${y(v) - 7}" text-anchor="middle">${money(v)}</text>`;
    });
    const mg = p.cpp != null && p.rpp != null ? p.rpp - p.cpp : null;
    const tip = `<b>${p.long}${p.year ? ' (V1 has the year as one figure)' : ''}</b>` +
      tipLine('Operating costs', p.cost != null ? money(p.cost) : 'Not on file') +
      (p.v1q ? `<div class="tr sm"><span>${esc(p.v1q)}</span></div>` : '') + tipLine('Revenue earned', money(p.rev)) +
      tipLine('Points done', npts(p.pts)) + (p.now ? (p.nowQ ? tipLine(`${p.nowQ} costs counted`, `${p.gone} of ${p.qdays} days of ${money(p.full)}`) +
        tipLine(`${MON[p.upto % 12]} revenue counted`, `${p.day}/${p.dim} of the month`) : nowLines(p)) : '') +
      tipLine('Cost per point', p.cpp != null ? money(p.cpp) : '-', JC.cost, 't') + tipLine('Revenue per point', p.rpp != null ? money(p.rpp) : '-', JC.rev) +
      (mg != null ? tipLine(mg < 0 ? 'Short of cost, per point' : 'Margin per point', money(Math.abs(mg))) : '');
    svg += `<rect class="hit" x="${pl + band * i + 2}" y="${pt - 14}" width="${band - 4}" height="${ih + 14}" rx="6" data-tip="${esc(tip)}"/>`;
  });
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cost and revenue per story point by period">${svg}</svg>`;
}

// Points done each month of the year on screen, stacked by area, with the average over its finished
// months as a dashed line.
function monthChart(M) {
  const el = $('#jMon');
  el.innerHTML = '';
  const t = S.data.today_mi, start = fyStart(S.fy), months = [];
  if (start > t) { el.innerHTML = '<div class="jnone">The year has not started.</div>'; return; }
  for (let m = start; m <= start + 11; m++) months.push(m);
  const W = Math.max(500, el.clientWidth), H = fsH(el, 260), pl = 50, pr = 6, pt = 18, pb = 28, ih = H - pt - pb;
  const sc = niceScale(0, Math.max(1, ...months.filter(m => m <= t).map(m => M[m] ? M[m].total : 0)) * 1.12);
  const y = v => pt + ih * (sc.hi - v) / (sc.hi - sc.lo);
  const band = (W - pl - pr) / 12, bw = Math.min(34, band * 0.6);
  let svg = '';
  for (let v = sc.lo; v <= sc.hi + 1e-6; v += sc.step) {
    svg += `<line class="${v === 0 ? 'zero' : 'grid-l'}" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text x="${pl - 8}" y="${y(v) + 4}" text-anchor="end">${npts(v)}</text>`;
  }
  months.forEach((m, i) => {
    const x0 = pl + band * i, x = x0 + (band - bw) / 2, r = M[m];
    svg += `<text class="xl" x="${x0 + band / 2}" y="${H - 8}" text-anchor="middle">${MON[m % 12]}</text>`;
    if (m > t || !r) return;
    const segs = AREAS.map(a => [a, r.by[a] || 0]).filter(([, v]) => v > 0);
    let acc = 0;
    segs.forEach(([a, v], k) => {
      const top = y(acc + v), bot = y(acc), last = k === segs.length - 1;
      svg += `<path class="jg${m === t ? ' part' : ''}" style="animation-delay:${i * 40}ms" d="${barPath(x, top, bw, Math.max(0, bot - top - (k ? 2 : 0)), last ? 4 : 0, 0)}" fill="${AREA_COL[a]}"/>`;
      acc += v;
    });
    if (bw >= 18) svg += `<text class="tot" x="${x + bw / 2}" y="${y(r.total) - 6}" text-anchor="middle">${npts(r.total)}</text>`;
    const tip = `<b>${MON[m % 12]} ${Math.floor(m / 12)}${m === t ? ' so far' : ''}</b>${segs.slice().reverse().map(([a, v]) => tipLine(a, npts(v), AREA_COL[a])).join('')}` +
      tipLine('Points', npts(r.total), '', 't') + `<div class="tr sm"><span>Tickets</span><span>${npts(r.n)}</span></div>`;
    svg += `<rect class="hit" x="${x0 + 1}" y="${pt}" width="${band - 2}" height="${ih}" rx="4" data-tip="${esc(tip)}"/>`;
  });
  const b = Math.min(start + 11, t - 1);
  if (b >= start) {
    const avg = ptsIn(M, start, b) / (b - start + 1);
    svg += `<line class="avg" x1="${pl + 2}" x2="${W - pr - 2}" y1="${y(avg)}" y2="${y(avg)}"/>` +
      `<text class="avgl" x="${W - pr - 6}" y="${y(avg) - 6}" text-anchor="end">avg ${npts(avg)}</text>`;
  }
  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Story points done each month by area">${svg}</svg>`;
}

// Every customer with points in the year on screen (21 Dec 2026: "it should be all the projects in
// this financial year"): revenue earned from its packages in the year's finished months over the
// points done on its Jira projects in those months. Gain share is often paid after the work, so a
// customer still in delivery can read low. The dashed line is what a point cost over the year's
// finished cost periods; a grey bar earned less than that.
// 21 Dec 2026 ("Pro-rate to today"): in the current year it runs to today. This month's points
// count as done so far, and this month's revenue (booked a whole month at a time) counts in
// proportion to the days gone, e.g. 21/31 of December's on 21 Dec. That share is an estimate.
// Returns the points on customer projects with no packages on file, for the notes.
function custChart(M, per) {
  const J = S.jira, el = $('#jCust');
  const t = S.data.today_mi, day = Number(S.data.today.slice(8, 10)), dim = new Date(Date.UTC(Math.floor(t / 12), t % 12 + 1, 0)).getUTCDate();
  const a = fyStart(S.fy), b = Math.min(a + 11, t), ym = m => `${MON[m % 12]} ${Math.floor(m / 12)}`;
  const part = b === t ? day / dim : 1;   // share of the last month's revenue that counts
  const span = b < a ? '' : b === t ? `${a === b ? '' : `${ym(a)} to `}${day} ${ym(b)}` : a === b ? ym(a) : `${ym(a)} to ${ym(b)}`;
  const revIn = (p, lo, hi) => sumIn(p.rev, lo, hi) + sumIn(p.ye, lo, hi);
  const today = S.data.today, monthEnd = m => new Date(Date.UTC(Math.floor(m / 12), m % 12 + 1, 0)).toISOString().slice(0, 10);
  const groups = J.customer_groups || {}, pkgOf = J.package_groups || {}, by = {}, loose = {};
  const months = Object.keys(M).map(Number).filter(m => m >= a && m <= b).sort((x, y) => x - y);
  for (const m of months) for (const [c, p] of Object.entries(M[m].proj || {})) {
    const pr = J.projects[c] || {};
    if (pr.area !== 'Customer') continue;
    if (!pr.customer) { loose[c] = (loose[c] || 0) + p; continue; }
    const r = by[pr.customer] || (by[pr.customer] = {pts: 0, codes: new Set(), first: m});
    r.pts += p; r.codes.add(c);
  }
  const live = S.data.packages.filter(p => !p.nullified);
  const rows = Object.entries(by).filter(([, r]) => r.pts > 0).map(([g, r]) => {
    const names = groups[g] || [g];
    // a package given to a group by id (Wellma's 'Wiking') counts there and not under its customer
    // (and a group named on packages, like Wellma, gets only those)
    const only = Object.values(pkgOf).includes(g);
    const mine = p => pkgOf[p.id] ? pkgOf[p.id] === g : !only && names.includes(p.customer);
    const rev = live.filter(mine).reduce((s, p) => s + revIn(p, a, b - 1) + part * revIn(p, b, b), 0);
    const pk = live.filter(p => pkgOf[p.id] === g).map(p => p.name);
    const o = {g, pts: r.pts, codes: [...r.codes].sort(), names: pk.length ? pk.map(n => `${names.join(', ')} (${n})`) : names, rev, rpp: rev / r.pts};
    // Pink, the whole project (21 Dec 2026: "add a pink bar ... theres still money coming in", then
    // "the points estimated til the end of the payments need to be estimated also"). In the year
    // under way: the revenue still to come on the customer's packages under way (started by today,
    // weighted by confidence), and the points still to come at the customer's pace over the last
    // three finished months, until its last payment (the later of a package's end date and the last
    // day of its last month with revenue). Both are estimates; the hover says so.
    if (b === t) {
      const going = live.filter(mine).filter(p => p.start && p.start <= today);
      const ahead = going.reduce((s, p) => s + (1 - part) * revIn(p, t, t) + revIn(p, t + 1, 1e9), 0);
      const until = going.map(p => {
        const ms = [...p.rev, ...p.ye].filter(([, v]) => v).map(([m]) => m);
        return [p.end || '', ms.length ? monthEnd(Math.max(...ms)) : ''].sort().pop();
      }).filter(e => e > today).sort().pop() || null;
      const codes = Object.entries(J.projects).filter(([, pr]) => pr.customer === g && pr.area === 'Customer').map(([c]) => c);
      const pace = [t - 3, t - 2, t - 1].reduce((s, m) => s + codes.reduce((x, c) => x + ((M[m] || {}).proj || {})[c] || 0, 0), 0) / 3;
      const days = until ? Math.round((Date.parse(until) - Date.parse(today)) / 864e5) : 0;
      const ptsAhead = pace * days / (365.25 / 12);
      if (ahead >= 1 || ptsAhead >= 0.5) Object.assign(o, {ahead, until, pace, ptsAhead, rppAll: (rev + ahead) / (r.pts + ptsAhead)});
    }
    return o;
  }).sort((x, y) => y.rpp - x.rpp || y.pts - x.pts);
  const costed = per.filter(p => p.fy === S.fy && p.pts);
  const cpts = costed.reduce((s, p) => s + p.pts, 0);
  const cpp = cpts ? costed.reduce((s, p) => s + p.cost, 0) / cpts : null;
  const lastC = costed[costed.length - 1];
  const costWhen = !costed.length ? '' : costed.length === 1 ? lastC.long : `${costed[0].long} to ${lastC.now ? lastC.till : lastC.long}`;
  const lost = Object.entries(loose).sort((x, y) => y[1] - x[1]);
  const out = {pts: lost.reduce((s, [, p]) => s + p, 0), names: lost.slice(0, 5).map(([c]) => (J.projects[c] || {}).name || c), more: lost.length > 5};
  const leg = $('#jCustLeg'), anyPink = rows.some(r => r.rppAll != null);
  if (leg) leg.innerHTML = anyPink ? `<span><i style="background:${JC.rev}"></i>To today</span><span data-tip="Revenue still to come on packages under way, over the points done plus the points still to come until the last payment. An estimate. A striped pink end is what the whole project takes off."><i style="background:${PINK}"></i>Whole project, estimated</span>` : '';
  if (!rows.length) { el.innerHTML = `<div class="jnone">No customer points in ${fyLabel(S.fy)}${b < a ? ' yet' : ''}</div>`; return out; }
  const max = Math.max(...rows.map(r => Math.max(r.rpp, r.rppAll || 0)), cpp || 0) * 1.05 || 1;
  const cx = cpp != null ? `--c:${(cpp / max * 100).toFixed(2)}%` : '';
  const pct = v => Math.max(0, v) / max * 100;
  const row = (r, i) => {
    const below = cpp != null && r.rpp < cpp;
    // one bar: green to today, then a pink tip out to the whole project; where the whole project
    // reads lower, green runs to it and the end it loses is striped pink
    const lo = r.rppAll != null ? Math.min(r.rpp, r.rppAll) : r.rpp, hi = r.rppAll != null ? Math.max(r.rpp, r.rppAll) : r.rpp;
    const end = r.rppAll != null && pct(hi) - pct(lo) >= 0.3;
    const tip = `<b>${esc(r.g)}</b>${tipLine('Months', span)}${tipLine('Revenue earned', money(r.rev))}${part < 1 ? tipLine(`${MON[b % 12]} revenue counted`, `${day}/${dim} of the month`) : ''}${tipLine('Points done', npts(r.pts))}` +
      tipLine('Revenue per point', money(r.rpp), JC.rev, 't') + (cpp != null ? tipLine(`A point cost, ${costWhen}`, money(cpp), JC.cost) : '') +
      (r.rppAll != null ? tipLine('Still to come, packages under way', money(r.ahead), '', 't') +
        tipLine('Points still to come (estimate)', `${npts(r.ptsAhead)}${r.until ? `, to ${dmy(r.until)}` : ''}`) +
        tipLine('At the pace of', `${npts(r.pace)} a month, ${MON[(t - 3) % 12]} to ${MON[(t - 1) % 12]}`) +
        tipLine('Whole project, per point', money(r.rppAll), PINK) : '') +
      `<div class="tr sm"><span>Jira ${esc(r.codes.join(', '))}; packages for ${esc(r.names.join(', '))}</span></div>`;
    return `<div class="jp-row" data-tip="${esc(tip)}">
      <span class="jp-name">${esc(r.g)}</span>
      <span class="jp-bar jc-bar${cpp != null ? ' has-line' : ''}" style="${cx}"><i class="${end ? 'cut' : ''}" style="width:${Math.max(0.5, pct(lo))}%;background:${below ? '#9DB1C4' : JC.rev};animation-delay:${i * 50}ms"></i>${end ? `<i class="jc-tip${r.rppAll < r.rpp ? ' drop' : ''}" style="left:${pct(lo).toFixed(2)}%;width:${(pct(hi) - pct(lo)).toFixed(2)}%;animation-delay:${i * 50 + 300}ms"></i>` : ''}</span>
      <span class="jp-v">${money(r.rpp)}${r.rppAll != null ? `<small class="ahead">${money(r.rppAll)}</small>` : ''}</span></div>`;
  };
  // the dashed line's name sits on the line itself, above the first bar
  const lbl = cpp != null ? `<div class="jp-row jc-lbl"><span></span><span class="jp-bar jc-bar has-line" style="${cx}"><em data-tip="${esc(`Breakeven: what a point cost, ${costWhen}. A customer to the right of the line covered its costs; a grey bar earned less.`)}">Breakeven ${money(cpp)} a point</em></span><span></span></div>` : '';
  el.innerHTML = `<div class="jp jc${anyPink ? ' has-ahead' : ''}">${lbl}${rows.map(row).join('')}</div>`;
  return out;
}
// The working, folded away, in a few short lines.
function jiraFoot(lost) {
  const J = S.jira;
  $('#jFoot').innerHTML = `<details class="jhow"><summary>How it's worked out</summary><ul>
    <li><b>Points:</b> done tickets with story points and the SCRUM label, by month finished. ODM left out.</li>
    <li><b>Cost:</b> staff, consultants and overheads, from Financials. 2025/26 quarters from V1's Headline Numbers. The quarter under way counts to today: its cost by the days gone, and this month's revenue by the days gone (estimates).</li>
    <li><b>Revenue:</b> earned revenue, from Financials.</li>
    <li><b>By customer:</b> every customer with points in the year so far. This month's revenue counts in proportion to the days gone (an estimate); gain share is often paid after the work, so one still in delivery can read low. Pink is the whole project, estimated: it adds the revenue still to come on packages under way (weighted by confidence) and the points still to come, at the customer's pace over the last three finished months, until its last payment.${lost && lost.pts >= 1 ? ` ${npts(lost.pts)} points on projects with no packages are left out.` : ''}</li>
    <li>${npts(J.tickets)} tickets, synced ${dmyhm(J.pulled_at)}. <button class="link" data-jsync="1">Pull every ticket again</button></li>
    </ul></details>`;
}

/* ------------------------------------------------------------------ full screen for one card
   The card is pinned over the whole window (class fs-on) and the browser goes full screen. Not the
   Fullscreen API on the card itself: a resize redraws the page, which would replace the card. */
const FS_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FS_OFF = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// a chart in a full-screen card fills the window's height
const fsH = (el, h) => el.closest('.fs-on') ? Math.max(h, innerHeight - 150) : h;
const fsBtn = (id, push = true) => `<button class="fsbtn${push ? ' push' : ''}" data-fs="${id}" data-tip="${S.fs === id ? 'Leave full screen (Esc)' : 'Full screen'}" aria-label="Full screen">${S.fs === id ? FS_OFF : FS_ICON}</button>`;
function setFs(id) {
  S.fs = id;
  document.body.classList.toggle('fsmode', !!id);
  document.querySelectorAll('[data-fsid]').forEach(c => c.classList.toggle('fs-on', c.dataset.fsid === id));
  document.querySelectorAll('[data-fs]').forEach(b => {
    const on = b.dataset.fs === id;
    b.innerHTML = on ? FS_OFF : FS_ICON; b.dataset.tip = on ? 'Leave full screen (Esc)' : 'Full screen';
  });
  $('#tip')?.classList.remove('on');
  if (S.view === 'jira') refreshJira(false);   // redraw the charts at their new size
  const el = document.documentElement;
  // leave browser full screen only if opening the card started it (not the top bar's Full screen)
  if (id && !document.fullscreenElement && el.requestFullscreen) { S.fsOwn = true; el.requestFullscreen().catch(() => { S.fsOwn = false; }); }
  if (!id && S.fsOwn && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (!id) S.fsOwn = false;
}
// the top bar's Full screen: the whole page
function pageFsLabel() { const b = $('#pageFs'); if (b) b.textContent = document.fullscreenElement ? 'Leave full screen' : 'Full screen'; }
document.addEventListener('fullscreenchange', pageFsLabel);
document.addEventListener('click', e => {
  if (!e.target.closest('#pageFs')) return;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen?.().catch(() => {});
});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && S.fs) setFs(null); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.fs) setFs(null); });

/* ------------------------------------------------------------------ editor drawer */
let E = null, E0 = '', previewTimer = null;
const blank = () => {
  const st = S.data.settings || {}, me = (S.data.user || '').toLowerCase();
  const mine = (st.people || []).find(p => p.active && p.name.toLowerCase() === me);
  return {id: null, customer: '', name: '', stage: 'Pipeline', owner: mine ? mine.name : '', rag: 'G', type: 'Gainshare',
    impact: null, scope: null, ott: null, gainshare_pct: 30, fee: null, partner: 'PEPCO', partner_pct: st.default_partner_pct ?? 30,
    revenue_manual: null, confidence: 100, start: S.data.today, end: null, pattern: 'Single', payments_n: 1,
    weeks_to_pay: st.default_weeks_to_pay ?? 7, custom_payments: [], part_of_drawdown: false, offset: 'early',
    exclude_ttv: false, nullified: false, notes: ''};
};
const EDIT_KEYS = Object.keys({id: 0, customer: 0, name: 0, stage: 0, owner: 0, rag: 0, type: 0, impact: 0, scope: 0, ott: 0, gainshare_pct: 0,
  fee: 0, partner: 0, partner_pct: 0, revenue_manual: 0, confidence: 0, start: 0, end: 0, pattern: 0, payments_n: 0, weeks_to_pay: 0,
  custom_payments: 0, part_of_drawdown: 0, offset: 0, exclude_ttv: 0, nullified: 0, notes: 0});

function openEditor(p, dup = false) {
  E = p ? Object.fromEntries(EDIT_KEYS.map(k => [k, structuredClone(p[k])])) : blank();
  E.v1rev = p && !dup ? !!p.v1_revenue_months : false;
  if (dup) { E.id = null; E.name = `${E.name} (copy)`; E.nullified = false; }
  E0 = JSON.stringify(E);
  $('#dTitle').textContent = E.id ? 'Edit work package' : dup ? 'New package (copy)' : 'New work package';
  $('#dDelete').classList.toggle('hide', !E.id);
  $('#dNullify').classList.toggle('hide', !E.id);
  $('#dNullify').textContent = E.nullified ? 'Restore' : 'Nullify';
  renderEditor();
  $('#drawer').classList.add('on'); $('#scrim').classList.add('on');
  $('#drawer').setAttribute('aria-hidden', 'false');
  setTimeout(() => { const el = $('#e_customer'); if (el && !E.id) el.focus(); }, 260);
}
function closeEditor(force) {
  if (!force && E && JSON.stringify(E) !== E0 && !confirm('Discard the changes to this package?')) return;
  E = null;
  $('#drawer').classList.remove('on'); $('#scrim').classList.remove('on');
  $('#drawer').setAttribute('aria-hidden', 'true');
}

function fld(label, inner, help = '', cls = '') {
  return `<div class="field ${cls}"><label>${label}</label>${inner}${help ? `<div class="help">${help}</div>` : ''}</div>`;
}
const moneyField = (key, ph = '') => `<div class="with"><i>£</i><input type="text" inputmode="decimal" data-k="${key}" data-money="1" value="${moneyIn(E[key])}" placeholder="${ph}"></div>`;
const pctField = key => `<div class="with pct"><input type="number" step="any" min="0" max="100" data-k="${key}" data-num="1" value="${E[key] ?? ''}"><i>%</i></div>`;

function renderEditor() {
  const d = S.data, people = (d.settings.people || []);
  const owners = people.filter(p => p.active || p.name === E.owner);
  const customers = [...new Set(d.packages.map(p => p.customer).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const segf = (key, opts) => `<div class="segf" data-segk="${key}">${opts.map(([v, l]) => `<button type="button" data-v="${esc(v)}" class="${E[key] === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const confs = [10, 25, 50, 60, 70, 75, 80, 90, 100];
  const isDD = E.type === 'Drawdown', isGS = E.type === 'Gainshare';
  const pat = E.pattern;
  const html = `
  <div class="summary" id="eSum"><div class="top"><div><div class="k">Revenue (net)</div><div class="v">-</div></div></div></div>

  <div class="fsec"><h4>The package</h4>
    <div class="frow">${fld('Customer', `<input id="e_customer" type="text" data-k="customer" list="custList" value="${esc(E.customer)}" placeholder="Customer name"><datalist id="custList">${customers.map(c => `<option value="${esc(c)}">`).join('')}</datalist>`)}
      ${fld('Package name', `<input type="text" data-k="name" value="${esc(E.name)}" placeholder="e.g. WAN, Phase 2">`)}</div>
    <div class="frow">${fld('Stage', segf('stage', d.stages.map(s => [s, s])), '', 'wide')}</div>
    <div class="frow">
      ${fld('Owner', `<select data-k="owner"><option value="">Nobody yet</option>${owners.map(p => `<option value="${esc(p.name)}" ${p.name === E.owner ? 'selected' : ''}>${esc(p.name)} (${esc(p.code)})</option>`).join('')}<option value="__add">Add a person...</option></select>`)}
    </div>
  </div>

  <div class="fsec"><h4>Money</h4>
    <div class="frow">${fld('Type', segf('type', [['Gainshare', 'Gainshare'], ['Fixed Fee', 'Fixed fee'], ['Drawdown', 'Drawdown']]), '', 'wide')}</div>
    ${isGS ? `<div class="frow">${fld('Impact (savings)', moneyField('impact', '0'))}${fld('Gainshare', pctField('gainshare_pct'), 'Our share of the impact')}</div>` :
      `<div class="frow">${fld(isDD ? 'Drawdown amount' : 'Fee', moneyField('fee', '0'), isDD ? 'Paid up front, then netted off later' : 'Before the PEPCO fee')}
        ${isDD ? fld('Net it off against', `<select data-k="offset"><option value="early" ${E.offset === 'early' ? 'selected' : ''}>Earliest payments first</option><option value="late" ${E.offset === 'late' ? 'selected' : ''}>Latest payments first</option><option value="none" ${E.offset === 'none' ? 'selected' : ''}>Fixed months (custom)</option></select>`, `${esc(E.customer || 'This customer')}'s packages marked part of a drawdown`) : fld('Impact (savings)', moneyField('impact', '0'), 'Optional for a fixed fee')}</div>`}
    <div class="frow">
      <div class="field"><label class="toggle"><input type="checkbox" id="e_partner" ${E.partner ? 'checked' : ''}><span class="sw"></span> PEPCO fee</label>
        <div class="help">Comes off the top before our revenue</div></div>
      ${E.partner ? fld('Fee', pctField('partner_pct')) + fld('Paid to', `<input type="text" data-k="partner" value="${esc(E.partner)}">`) : '<div></div>'}
    </div>
    <div class="frow">${fld('Confidence', `<div class="confpick">${confs.map(c => `<button type="button" data-conf="${c}" class="${Number(E.confidence) === c ? 'on' : ''}">${c}%</button>`).join('')}
      <div class="with pct" style="width:86px"><input type="number" min="0" max="100" step="any" data-k="confidence" data-num="1" value="${E.confidence ?? ''}"><i>%</i></div></div>`, 'Weights the cash and revenue on every screen', 'wide')}</div>
    <div class="frow">${fld('On the table', moneyField('ott'), 'Optional')}${fld('Spend in scope', moneyField('scope'), 'Optional')}</div>
    <div class="frow"><div class="field wide"><label class="toggle"><input type="checkbox" id="e_manual" ${E.revenue_manual != null ? 'checked' : ''}><span class="sw"></span> Set the revenue by hand</label>
      ${E.revenue_manual != null ? `<div style="max-width:220px;margin-top:6px">${moneyField('revenue_manual')}</div><div class="help">Net revenue at 100%. Overrides the sum above.</div>` : ''}</div></div>
  </div>

  <div class="fsec"><h4>Dates and payments</h4>
    <div class="frow">${fld('Start date', `<input type="date" data-k="start" value="${E.start || ''}">`)}${fld('End date', `<input type="date" data-k="end" value="${E.end || ''}">`, 'Gainshare revenue lands in this month')}</div>
    <div class="frow">${fld('Payments', `<select data-k="pattern">${d.patterns.map(p => `<option ${p === pat ? 'selected' : ''}>${p}</option>`).join('')}</select>`)}
      ${pat === 'Monthly' || pat === 'Quarterly' ? fld('Number of payments', `<input type="number" min="1" step="1" data-k="payments_n" data-num="1" value="${E.payments_n || 1}">`) : ''}
      ${pat !== 'Custom' ? fld('First payment', `<input type="number" step="1" data-k="weeks_to_pay" data-num="1" value="${E.weeks_to_pay ?? 0}">`, '<span id="eFirst">Weeks after the end date (minus = before)</span>') : ''}</div>
    ${pat === 'Custom' ? customEditor() : ''}
    ${E.v1rev ? '<div class="info">This package\'s revenue months came over from Inside Track V1. Changing its money or dates switches it to the standard rule.</div>' : ''}
  </div>

  <div class="fsec"><h4>Other</h4>
    ${!isDD ? `<div class="frow"><div class="field wide"><label class="toggle"><input type="checkbox" data-flag="part_of_drawdown" ${E.part_of_drawdown ? 'checked' : ''}><span class="sw"></span> Part of a drawdown</label><div class="help">Its payments net off ${esc(E.customer || 'the customer')}'s drawdown</div></div></div>` : ''}
    <div class="frow"><div class="field wide"><label class="toggle"><input type="checkbox" data-flag="exclude_ttv" ${E.exclude_ttv ? 'checked' : ''}><span class="sw"></span> Leave out of time to value</label></div></div>
    <div class="frow">${fld('Notes', `<textarea data-k="notes" rows="3" placeholder="Anything worth knowing">${esc(E.notes || '')}</textarea>`, '', 'wide')}</div>
  </div>`;
  $('#dBody').innerHTML = html;
  queuePreview(0);
}
function customEditor() {
  const rows = E.custom_payments || [];
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  return `<div class="custom"><table><tbody>${rows.map((r, i) => `<tr>
      <td style="width:46%"><input type="month" data-cp="${i}" data-cpk="month" value="${esc(r.month)}"></td>
      <td><div class="field"><div class="with"><i>£</i><input type="text" inputmode="decimal" data-cp="${i}" data-cpk="amount" value="${moneyIn(r.amount)}"></div></div></td>
      <td style="width:30px"><button type="button" class="rm" data-cprm="${i}" title="Remove">&times;</button></td></tr>`).join('')}</tbody></table>
    <div class="foot"><button type="button" class="link" id="cpAdd">+ Add a payment</button><span id="cpTotal">Total ${money(total)}</span></div>
    <div class="help" style="margin-top:4px">Amounts at 100%; confidence is applied on top. Negative amounts are allowed.</div>
    <div id="cpWarn"></div></div>`;
}
function queuePreview(ms = 250) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(runPreview, ms);
}
async function runPreview() {
  if (!E) return;
  let r;
  try { r = await api('POST', '/api/preview', E); } catch (e) { return; }
  if (!E) return;
  const conf = r.confidence;
  let how = '';
  if (E.revenue_manual != null) how = 'Revenue set by hand.';
  else if (E.type === 'Gainshare') how = `${money(E.impact || 0)} impact &times; ${nf2.format(E.gainshare_pct || 0)}% gainshare = ${money(r.gross)}`;
  else how = `${E.type === 'Drawdown' ? 'Drawdown' : 'Fee'} ${money(r.gross)}`;
  if (E.revenue_manual == null && E.partner && r.partner_cut) how += `, less ${esc(E.partner)} ${nf2.format(E.partner_pct || 0)}% (${money(r.partner_cut)})`;
  if (E.revenue_manual == null) how += ` = ${money(r.revenue)} net.`;
  const pays = r.cash.map(c => `<span class="${c.amount < 0 ? 'neg' : ''}">${monLabel(miOf(c.month))} · ${money(c.amount)}</span>`).join('');
  $('#eSum').innerHTML = `<div class="top">
      <div><div class="k">Revenue (net)</div><div class="v">${money(r.revenue)}</div></div>
      <div><div class="k">Weighted at ${nf2.format(conf)}%</div><div class="v">${money(r.weighted)}</div></div>
      <div><div class="k">First payment</div><div class="v sm">${E.pattern === 'Custom' ? (r.cash[0] ? monLabel(miOf(r.cash[0].month)) : '-') : dmy(r.first_payment)}</div></div>
      <div><div class="k">Duration</div><div class="v sm">${r.duration != null ? `${r.duration} days` : '-'}</div></div></div>
    <div class="how">${how}</div>
    ${pays ? `<div class="paylist" style="margin-top:8px">${pays}</div>` : '<div class="how">No cash yet: add an end date and an amount.</div>'}`;
  const ef = $('#eFirst');
  if (ef) ef.textContent = r.first_payment ? `Weeks after the end date: ${dmy(r.first_payment)}` : 'Weeks after the end date (minus = before)';
  const w = $('#cpWarn');
  if (w) {
    const total = (E.custom_payments || []).reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const target = E.type === 'Drawdown' ? r.revenue : r.revenue;
    w.innerHTML = Math.abs(total - target) > 1 && E.type !== 'Drawdown' ? `<div class="warn">The payments add up to ${money(total)}; the revenue is ${money(target)}.</div>` : '';
  }
}

function editorInput(ev) {
  const el = ev.target;
  if (!E) return;
  if (el.dataset.cp !== undefined) {
    const row = E.custom_payments[Number(el.dataset.cp)];
    if (el.dataset.cpk === 'amount') row.amount = parseMoney(el.value) ?? 0; else row.month = el.value;
    const tot = $('#cpTotal');
    if (tot) tot.textContent = `Total ${money(E.custom_payments.reduce((s, r) => s + (Number(r.amount) || 0), 0))}`;
    queuePreview(); return;
  }
  const k = el.dataset.k;
  if (!k || el.value === '__add') return;
  if (el.dataset.money) E[k] = parseMoney(el.value);
  else if (el.dataset.num) E[k] = el.value === '' ? null : Number(el.value);
  else E[k] = el.value || (k === 'start' || k === 'end' ? null : '');
  if (k === 'confidence') $$('[data-conf]').forEach(b => b.classList.toggle('on', Number(b.dataset.conf) === Number(E.confidence)));
  queuePreview();
}
function editorChange(ev) {
  const el = ev.target;
  if (!E) return;
  if (el.dataset.k === 'owner' && el.value === '__add') {
    const name = prompt('Their full name:');
    if (!name) { el.value = E.owner || ''; return; }
    api('POST', '/api/people', {name}).then(j => { setData(j.data); E.owner = j.person.name; renderEditor(); toast(`${j.person.name} added as ${j.person.code}`); })
      .catch(e => toast(e.message, true));
    return;
  }
  if (el.dataset.k === 'pattern') {
    E.pattern = el.value;
    if (E.pattern === 'Custom' && !(E.custom_payments || []).length) {
      const m = E.end ? miOf(E.end) : S.data.today_mi;
      E.custom_payments = [{month: keyOf(m), amount: 0}];
    }
    renderEditor(); return;
  }
  if (el.id === 'e_partner') {
    E.partner = el.checked ? 'PEPCO' : '';
    if (el.checked && !E.partner_pct) E.partner_pct = S.data.settings.default_partner_pct ?? 30;
    renderEditor(); return;
  }
  if (el.id === 'e_manual') { E.revenue_manual = el.checked ? (E.revenue_manual ?? 0) : null; renderEditor(); return; }
  if (el.dataset.flag) { E[el.dataset.flag] = el.checked; queuePreview(); return; }
  if (el.dataset.money) { el.value = moneyIn(parseMoney(el.value)); }
  if (el.dataset.cpk === 'amount') { el.value = moneyIn(parseMoney(el.value)); }
  editorInput(ev);
}
function editorClick(ev) {
  const t = ev.target.closest('button');
  if (!t || !E) return;
  const sg = t.closest('[data-segk]');
  if (sg) {
    const k = sg.dataset.segk;
    E[k] = t.dataset.v;
    renderEditor(); return;
  }
  if (t.dataset.conf) { E.confidence = Number(t.dataset.conf); const i = $('[data-k="confidence"]'); if (i) i.value = E.confidence; $$('[data-conf]').forEach(b => b.classList.toggle('on', b === t)); queuePreview(0); return; }
  if (t.id === 'cpAdd') {
    const rows = E.custom_payments || (E.custom_payments = []);
    const last = rows.length ? miOf(rows[rows.length - 1].month) + 1 : (E.end ? miOf(E.end) : S.data.today_mi);
    rows.push({month: keyOf(last), amount: 0});
    renderEditor(); return;
  }
  if (t.dataset.cprm !== undefined) { E.custom_payments.splice(Number(t.dataset.cprm), 1); renderEditor(); return; }
}

async function saveEditor() {
  if (!E) return;
  const problems = [];
  if (!E.customer.trim()) problems.push('a customer');
  if (!E.name.trim()) problems.push('a package name');
  if (E.pattern !== 'Custom' && !E.end) problems.push('an end date');
  if (E.start && E.end && E.end < E.start) problems.push('an end date after the start date');
  if (problems.length) { toast(`Needs ${problems.join(', ')}.`, true); return; }
  const btn = $('#dSave'); btn.disabled = true;
  const isNew = !E.id;
  try {
    const body = {...E}; delete body.v1rev;
    const j = E.id ? await api('PUT', `/api/packages/${E.id}`, body) : await api('POST', '/api/packages', body);
    setData(j.data);
    const id = j.id, p = S.pk[id];
    closeEditor(true);
    toast(isNew ? 'Package added' : 'Saved');
    reveal(p);
  } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
}
function reveal(p) {
  if (!p) { render(); return; }
  S.view = 'packages';
  S.f.stages.add(p.stage); S.f.types.add(p.type); S.f.pepco.add(isPepco(p) ? 'Yes' : 'No');
  S.f.nul.add(p.nullified ? 'Yes' : 'No');
  if (S.f.owner && S.f.owner !== p.owner) S.f.owner = '';
  if (S.f.customer && S.f.customer !== p.customer) S.f.customer = '';
  S.shut.delete(p.stage);
  if (!inWindow(p)) {
    const m = p.cash.length ? p.cash[0][0] : p.end ? miOf(p.end) : S.data.today_mi;
    S.fy = fyOf(m);
  }
  S.open = p.id;
  render();
  const row = $(`tr.pkg[data-id="${p.id}"]`);
  if (row) row.scrollIntoView({block: 'center', behavior: 'smooth'});
}
async function setNullified(id, val) {
  try {
    const j = await api('PUT', `/api/packages/${id}`, {nullified: val});
    setData(j.data); toast(val ? 'Nullified: kept, but out of every total' : 'Restored');
    render();
  } catch (e) { toast(e.message, true); }
}

/* ------------------------------------------------------------------ misc */
let toastTimer = null;
function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('err', err); t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), err ? 4200 : 2400);
}

function wire() {
  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-view]'); if (!b) return;
    S.view = b.dataset.view; savePrefs(); render(); window.scrollTo(0, 0);
  });
  $('#newBtn').addEventListener('click', () => openEditor(null));
  $('#dClose').addEventListener('click', () => closeEditor());
  $('#dCancel').addEventListener('click', () => closeEditor());
  $('#scrim').addEventListener('click', () => closeEditor());
  $('#dSave').addEventListener('click', saveEditor);
  $('#dNullify').addEventListener('click', () => { if (!E || !E.id) return; const id = E.id, v = !E.nullified; closeEditor(true); setNullified(id, v); });
  $('#dDelete').addEventListener('click', async () => {
    if (!E || !E.id) return;
    if (!confirm(`Delete "${E.customer} / ${E.name}" for good?\n\nNullify instead keeps it on file but takes it out of every total. A copy of today's data stays in data\\backups either way.`)) return;
    try { const j = await api('DELETE', `/api/packages/${E.id}`); setData(j.data); closeEditor(true); toast('Deleted'); render(); }
    catch (e) { toast(e.message, true); }
  });
  const body = $('#dBody');
  body.addEventListener('input', editorInput);
  body.addEventListener('change', editorChange);
  body.addEventListener('click', editorClick);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && E) closeEditor();
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && E) { e.preventDefault(); saveEditor(); }
  });

  // the page and the header's second row share one set of handlers
  const onClick = e => {
    const fyb = e.target.closest('[data-fy]');
    if (fyb) { S.fy += Number(fyb.dataset.fy); render(); return; }
    const sb = e.target.closest('[data-seg] button');
    if (sb) {
      const k = sb.parentElement.dataset.seg;
      if (k === 'chgDays' || k === 'hq') S[k] = Number(sb.dataset.v); else S[k] = sb.dataset.v;
      savePrefs();
      if (k === 'jp') refreshJira(false); else render();  // the switch inside a Jira card redraws only the page body
      return;
    }
    const all = e.target.closest('[data-tgall]');
    if (all) {
      const g = all.dataset.tgall, d = S.data;
      S.f[g] = new Set({stages: d.stages, types: d.types, pepco: ['Yes', 'No']}[g]);
      render(); return;
    }
    const js = e.target.closest('[data-jsync]');
    if (js) { if (!js.disabled) syncJira(js.dataset.jsync === '1'); return; }
    if (e.target.closest('[data-bdrefresh]')) { refreshBurn(true); return; }
    const fs = e.target.closest('[data-fs]');
    if (fs) { setFs(S.fs === fs.dataset.fs ? null : fs.dataset.fs); return; }
    if (e.target.closest('[data-chk]')) { S.f.chk = !S.f.chk; render(); return; }
    const act = e.target.closest('[data-act]');
    if (act) {
      const p = S.pk[Number(act.dataset.id)];
      if (act.dataset.act === 'edit') openEditor(p);
      if (act.dataset.act === 'dup') openEditor(p, true);
      if (act.dataset.act === 'null') setNullified(p.id, !p.nullified);
      return;
    }
    const st = e.target.closest('tr.stage');
    if (st) { const s = st.dataset.stage; if (S.shut.has(s)) S.shut.delete(s); else S.shut.add(s); refreshPackages(); return; }
    const row = e.target.closest('tr.pkg');
    if (row) { const id = Number(row.dataset.id); S.open = S.open === id ? null : id; refreshPackages(); return; }
    const dr = e.target.closest('tr.ln.drill');
    if (dr && !e.target.closest('td.edit')) { const k = dr.dataset.key; if (S.finOpen.has(k)) S.finOpen.delete(k); else S.finOpen.add(k); refreshFinancials(); return; }
    const ed = e.target.closest('td.edit');
    if (ed && !ed.querySelector('input')) { editCost(ed); return; }
    if (e.target.closest('#fFold')) {
      S.fold = !S.fold; savePrefs();
      const bar = {packages: packagesBar, financials: financialsBar}[S.view];
      if (bar) { $('#bar').innerHTML = `<div class="bar-inner">${bar()}</div>`; measureTop(); }
      return;
    }
    if (e.target.id === 'fClear') {
      S.f = freshFilters();
      S.f.stages = new Set(S.data.stages); S.f.types = new Set(S.data.types);
      render(); return;
    }
    if (e.target.id === 'bankSave') { saveBank(); return; }
    const kb = e.target.closest('[data-kpi]');
    if (kb) { const n = Number(kb.dataset.kpi); if (S.kpiOpen.has(n)) S.kpiOpen.delete(n); else S.kpiOpen.add(n); render(); }
  };
  const onInput = e => {
    if (e.target.id === 'q') { S.f.q = e.target.value; refreshPackages(); }
    if (e.target.id === 'cq') { S.chgQ = e.target.value; refreshChanges(); }
  };
  const onChange = e => {
    const t = e.target, id = t.id;
    if (t.dataset.tick) {
      const set = S.f[t.dataset.tick];
      if (t.checked) set.add(t.value); else set.delete(t.value);
      refreshPackages(); return;
    }
    if (t.dataset.colsr) { S.cols = t.value; savePrefs(); render(); return; }
    if (t.dataset.bud) { saveBudget(t); return; }
    if (t.dataset.kin) { saveKin(t); return; }
    if (id === 'fOwner') { S.f.owner = t.value; refreshPackages(); }
    if (id === 'fCust') { S.f.customer = t.value; refreshPackages(); }
    if (id === 'fSort') { S.sort = t.value; savePrefs(); refreshPackages(); }
    if (id === 'fAll') { S.f.all = t.checked; refreshPackages(); }
  };
  for (const el of [$('#main'), $('#bar')]) {
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
  }
  $('#main').addEventListener('dblclick', e => {
    const row = e.target.closest('tr.pkg');
    if (row) openEditor(S.pk[Number(row.dataset.id)]);
  });
  $('#main').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.dataset.bud || e.target.dataset.kin)) e.target.blur(); });
  $('#bar').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.target.id === 'bankV' || e.target.id === 'bankM')) saveBank(); });

  // chart tooltips: any element with data-tip
  const tip = $('#tip');
  document.addEventListener('mouseover', e => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t) { tip.classList.remove('on'); return; }
    tip.innerHTML = t.dataset.tip; tip.classList.add('on');
  });
  document.addEventListener('mousemove', e => {
    if (!tip.classList.contains('on')) return;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let x = e.clientX + 16, y = e.clientY + 16;
    if (x + w > innerWidth - 8) x = e.clientX - w - 16;
    if (y + h > innerHeight - 8) y = e.clientY - h - 16;
    tip.style.left = `${Math.max(8, x)}px`; tip.style.top = `${Math.max(8, y)}px`;
  });
  let rz = null;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => {
      if (!S.data) return;
      measureTop();
      if (S.view === 'packages') refreshPackages();
      if (S.view === 'headlines') refreshHeadlines(true);
      if (S.view === 'jira') refreshJira(false);
      if (S.view === 'kpis' && S.kv === 'look') refreshLook(true);
      if (S.view === 'kpis' && S.kv === 'fva') refreshFva();
    }, 150);
  });
}

function editCost(td) {
  const line = td.dataset.line, month = td.dataset.month;
  const cur = ((S.data.costs || {})[line] || {})[month];
  td.innerHTML = `<input type="text" inputmode="decimal" value="${cur != null ? moneyIn(cur) : ''}">`;
  const inp = td.querySelector('input');
  inp.focus(); inp.select();
  let done = false;
  const finish = async save => {
    if (done) return; done = true;
    if (!save) { refreshFinancials(); return; }
    const v = parseMoney(inp.value);
    if (v === (cur ?? null)) { refreshFinancials(); return; }
    try { const j = await api('PUT', '/api/costs', {line, month, amount: v}); setData(j.data); refreshFinancials(); }
    catch (e) { toast(e.message, true); refreshFinancials(); }
  };
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
  });
  inp.addEventListener('blur', () => finish(true));
}
async function saveBank() {
  const month = $('#bankM').value, balance = parseMoney($('#bankV').value);
  try { const j = await api('PUT', '/api/bank', {month: month || null, balance}); setData(j.data); toast('Bank balance set'); render(); }
  catch (e) { toast(e.message, true); }
}

async function boot() {
  loadPrefs();
  wire();
  try {
    setData(await api('GET', '/api/data'));
    render();
    openFromHash();
    loadAbacus();
  } catch (e) {
    $('#main').innerHTML = `<div class="loading">Could not load Inside Track: ${esc(e.message)}</div>`;
  }
}
boot();

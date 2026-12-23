/* Abacus 3.0: every work package through the same six steps. */
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dmy = iso => iso ? `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '';
const dmyhm = iso => `${dmy(iso)} ${iso.slice(11, 16)}`;
const S = {data: null, view: 'current', q: '', open: null, edit: null, shut: new Set(['Collected']), draft: {}};
// packages grouped by their Inside Track 2.0 stage, as on Inside Track's Packages tab
const STAGES = [['Pipeline', '#86B2EA'], ['Assessment', '#4C8FE0'], ['Execution', '#1663C7'], ['Collecting', '#12488C'], ['Collected', '#0B2A4A']];
const NOLINK = 'Not in Inside Track';
const TIMED = ['Assessment', 'Execution'];
// money: a year's pounds on each savings area, found (SG1), agreed (SG2), delivered (SG3)
const MF = [['found', 'Found', 'SG1'], ['agreed', 'Agreed', 'SG2'], ['delivered', 'Delivered', 'SG3']];
const SGF = {SG1: 'found', SG2: 'agreed', SG3: 'delivered'};
function gbp(n) {
  if (n == null) return '';
  const a = Math.abs(n);
  if (a >= 1e6) return `£${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '')}m`;
  if (a >= 1e3) return `£${Math.round(n / 1e3)}k`;
  return `£${Math.round(n)}`;
}
// totals over packages; null when nothing is entered, so blanks never read as £0
function money(ps) {
  const t = {baseline: null, found: null, agreed: null, delivered: null, share: null};
  for (const p of ps) for (const sb of (p.subs || [])) {
    for (const k of ['baseline', 'found', 'agreed', 'delivered']) if (sb[k] != null) t[k] = (t[k] || 0) + sb[k];
    if (sb.delivered != null && p.share != null) t.share = (t.share || 0) + sb.delivered * p.share / 100;
  }
  return t;
}
const moneyLine = t => MF.filter(([k]) => t[k] != null).map(([k, l]) => `<span class="m-${k}">${gbp(t[k])} ${l.toLowerCase()}</span>`).join(' · ');   // the Now column shows time left for these
// start and end as Inside Track has them now (Abacus's own copy otherwise)
const datesOf = p => { const it = p.inside_track_id != null && S.data.it[String(p.inside_track_id)]; return {start: (it && it.start) || p.start, end: (it && it.end) || p.end}; };
const DAY = 86400000;
function timeLeft(p) {
  const {start, end} = datesOf(p);
  if (!end) return '<span class="tl-none">No end date</span>';
  const now = new Date(S.data.today + 'T00:00:00'), e = new Date(end + 'T00:00:00'), s = start ? new Date(start + 'T00:00:00') : null;
  const left = Math.round((e - now) / DAY);
  const frac = s && e > s ? Math.min(1, Math.max(0, (now - s) / (e - s))) : (left < 0 ? 1 : 0);
  const label = left < 0 ? `Overdue ${fmtSpan(-left)}` : left === 0 ? 'Ends today' : `${fmtSpan(left)} left`;
  const cls = left < 0 ? 'over' : frac >= 0.8 ? 'near' : '';
  return `<div class="tl ${cls}" title="${start ? `${dmy(start)} to ` : 'Ends '}${dmy(end)}: ${Math.round(frac * 100)}% of the time used">
    <div class="tl-bar"><span style="width:${Math.round(frac * 100)}%"></span></div><div class="tl-lab">${label}</div></div>`;
}
// a customer row shows the package that ends first
const soonest = ps => [...ps].sort((a, b) => (datesOf(a).end || '9999').localeCompare(datesOf(b).end || '9999'))[0];
function fmtSpan(days) {
  if (days >= 60) return `${Math.round(days / 30.4)} months`;
  if (days >= 14) return `${Math.round(days / 7)} weeks`;
  return `${days} day${days === 1 ? '' : 's'}`;
}
const WON = ['Assessment', 'Execution', 'Collecting', 'Collected'];
const LOCK = '<span class="pill locked" title="Locked in Pipeline: opens when the package moves to Assessment or Execution"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2h.5A1 1 0 0 1 13 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h.5Zm1.5 0h4V5a2 2 0 0 0-4 0v2Z"/></svg></span>';
const isLocked = (p, i) => i > 0 && stageOf(p) === 'Pipeline' && !(p.opened || {})[S.data.steps[i].key];
const OPENABLE = ['discover'];   // Pipeline work found during discovery can open Discover
const stageOf = p => { const it = p.inside_track_id != null && S.data.it[String(p.inside_track_id)]; return (it && it.stage) || NOLINK; };

async function api(method, url, body) {
  const r = await fetch(url, {method, headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Something went wrong (${r.status})`);
  return j;
}

function state(p) {
  const done = p.progress || {}, skip = p.skip || {};
  const won = WON.includes(stageOf(p));   // Assessment on: Kick-off is done and no longer required
  const collected = stageOf(p) === 'Collected';   // all paid: every step counts as done (Finished)
  const steps = S.data.steps.map((s, i) => collected || (won && i === 0) ? {n: s.ticks.length, of: s.ticks.length, skip: false, auto: true}
    : {n: s.ticks.filter(t => done[`${s.key}.${t[0]}`]).length, of: s.ticks.length, skip: !!skip[s.key]});
  let cur = steps.findIndex(s => !s.skip && s.n < s.of);
  if (cur < 0) cur = steps.length;
  return {steps, cur};
}
function list() {
  const q = S.q.toLowerCase();
  return S.data.packages.filter(p => (S.view === 'all' || !p.closed) &&
    (!q || `${p.customer} ${p.name} ${p.owner || ''}`.toLowerCase().includes(q)))
    .sort((a, b) => a.customer.localeCompare(b.customer) || a.name.localeCompare(b.name));
}

function render() {
  document.querySelectorAll('#view button').forEach(b => b.classList.toggle('on', b.dataset.v === S.view));
  if (S.view === 'changes') return renderChanges();
  if (S.view === 'monday') return renderMonday();
  const steps = S.data.steps, rows = list();
  const at = new Array(steps.length + 1).fill(0);
  let pipe = 0;
  const st = new Map(rows.map(p => { const s = state(p); if (stageOf(p) === 'Pipeline') pipe++; else at[s.cur]++; return [p.id, s]; }));
  $('#steps').hidden = false;
  $('#steps').innerHTML = `<div class="step pipe" data-tip="Possible work. The steps start once it moves to Assessment or Execution in Inside Track."><span class="n">&#9679;</span><b>Pipeline</b><span class="c">${pipe}</span></div>` + steps.map((s, i) => `<div class="step" data-tip="${esc(s.ticks.map(t => esc(t[1])).join('<br>'))}">
      <span class="n">${i + 1}</span><b>${esc(s.title)}</b><span class="c">${at[i]}</span></div>`).join('') +
    `<div class="step fin"><span class="n">&#10003;</span><b>Finished</b><span class="c">${at[steps.length]}</span></div>`;
  if (!rows.length) {
    $('#list').innerHTML = `<div class="empty">${S.q ? 'No packages match.' : 'No packages yet. <b>+ New package</b> adds one.'}</div>`;
    return;
  }
  // Pipeline is possible work: its Now cell shows Inside Track's confidence of winning it
  const conf = p => { const it = stageOf(p) === 'Pipeline' && S.data.it[String(p.inside_track_id)]; return it && it.confidence != null ? Number(it.confidence) : null; };
  const winPill = c => `<div class="tl conf" title="Inside Track confidence of winning it"><div class="tl-bar"><span style="width:${Math.max(0, Math.min(100, Math.round(c)))}%"></span></div><div class="tl-lab">${Math.round(c)}% likely</div></div>`;
  const dot = (s, i, cur) => s.skip ? `<span class="pill na ${i === cur ? 'cur' : ''}" title="Not needed on this package">&times;</span>`
    : `<span class="pill ${s.n === s.of ? 'full' : s.n ? 'part' : ''} ${i === cur ? 'cur' : ''}" style="--p:${Math.round(100 * s.n / s.of)}%" title="${s.n} of ${s.of} done">${s.n === s.of ? '&#10003; ' : ''}${Math.round(100 * s.n / s.of)}%</span>`;
  const itLink = p => {
    const it = p.inside_track_id != null && S.data.it[String(p.inside_track_id)];
    if (!it) return '';
    return S.data.it_url ? ` · <a class="itl" href="${S.data.it_url}#pkg=${p.inside_track_id}" title="Open in Inside Track 2.0">Inside Track</a>`
      : ` · <span class="itl" title="Inside Track 2.0 package #${p.inside_track_id}">Inside Track</span>`;
  };
  const pkRow = (p, under) => {
    const s = st.get(p.id), open = S.open === p.id, fin = s.cur === steps.length;
    const extra = `${stageOf(p) === 'Pipeline' && (p.opened || {}).discover ? ' · <span class="found-tag">Found in Discover</span>' : ''}${(p.subs || []).length ? ` · ${moneyLine(money([p])) || `${p.subs.length} savings area${p.subs.length === 1 ? '' : 's'}`}` : ''}${itLink(p)}`;
    let h = `<tr class="pk ${under ? 'under' : ''} ${open ? 'open' : ''} ${p.closed ? 'closed' : ''}" data-id="${p.id}">
      <td class="l">${under ? `<b>${esc(p.name)}</b><div class="sub">${esc(p.owner || '')}${p.owner ? extra : extra.replace(/^ · /, '')}`
        : `<b>${esc(p.customer)}</b><div class="sub">${esc(p.name)}${p.owner ? ` · ${esc(p.owner)}` : ''}${extra}`}</div>${nextLine(p)}</td>
      ${s.steps.map((x, i) => `<td>${isLocked(p, i) ? LOCK : dot(x, i, s.cur)}</td>`).join('')}
      <td class="l now ${fin ? 'fin' : ''}">${p.closed ? 'Closed' : conf(p) != null ? winPill(conf(p)) : TIMED.includes(stageOf(p)) ? timeLeft(p) : fin ? 'Finished' : esc(steps[s.cur].title)}</td></tr>`;
    if (open) h += detail(p, s);
    return h;
  };
  const groups = [...STAGES];
  if (rows.some(p => stageOf(p) === NOLINK)) groups.push([NOLINK, '#B8C4D3']);
  $('#list').innerHTML = `<table><thead><tr><th class="l">${rows.length} package${rows.length === 1 ? '' : 's'}</th>
    ${steps.map((x, i) => `<th>${i + 1}. ${esc(x.title)}</th>`).join('')}<th class="l">Now</th></tr></thead><tbody>
    ${groups.map(([g, col]) => {
      const gs = rows.filter(p => stageOf(p) === g), shut = S.shut.has(g) && !S.q;
      let h = `<tr class="grp ${shut ? 'shut' : ''}" data-g="${esc(g)}"><td class="l" colspan="${steps.length + 2}">
        <span class="caret">${shut ? '&#9656;' : '&#9662;'}</span><span class="sq" style="background:${col}"></span><b>${esc(g)}</b><span class="gc">${gs.length}</span>${moneyLine(money(gs)) ? `<span class="gm">${moneyLine(money(gs))}</span>` : ''}</td></tr>`;
      if (shut) return h;
      if (!gs.length) return h + `<tr class="none"><td class="l" colspan="${steps.length + 2}">None</td></tr>`;
      // one customer with several packages: a customer row with the combined share, its packages below
      const byCust = new Map();
      for (const p of gs) { if (!byCust.has(p.customer)) byCust.set(p.customer, []); byCust.get(p.customer).push(p); }
      return h + [...byCust].map(([cust, ps]) => {
        if (ps.length === 1) return pkRow(ps[0], false);
        const comb = steps.map((x, i) => {
          const live = ps.map(p => st.get(p.id).steps[i]).filter(z => !z.skip);
          return live.length ? {n: live.reduce((t, z) => t + z.n, 0), of: live.reduce((t, z) => t + z.of, 0), skip: false} : {n: 0, of: 1, skip: true};
        });
        const earliest = Math.min(...ps.map(p => st.get(p.id).cur));
        const cs = ps.map(conf), avgConf = cs.every(c => c != null) ? cs.reduce((t, c) => t + c, 0) / cs.length : null;
        return `<tr class="cust"><td class="l"><b>${esc(cust)}</b><div class="sub">${ps.length} packages${moneyLine(money(ps)) ? ` · ${moneyLine(money(ps))}` : ''}</div></td>
          ${comb.map((x, i) => `<td>${g === 'Pipeline' && ps.every(p => isLocked(p, i)) ? LOCK : dot(x, i, -1)}</td>`).join('')}
          <td class="l now">${avgConf != null ? winPill(avgConf) : TIMED.includes(g) ? timeLeft(soonest(ps)) : earliest === steps.length ? 'Finished' : esc(steps[earliest].title)}</td></tr>` + ps.map(p => pkRow(p, true)).join('');
      }).join('');
    }).join('')}</tbody></table>`;
}
function fileList(p, key) {
  const fs = (p.files || {})[key] || [];
  return fs.length ? `<div class="files">${fs.map(f => `<span class="file"><a href="/api/abacus3/packages/${p.id}/files/${encodeURIComponent(f.stored)}" title="Attached ${dmy(f.date)}${f.who ? ` by ${esc(f.who)}` : ''}">${esc(f.name)}</a><button class="x" data-rmfile="${esc(f.stored)}" data-id="${p.id}" title="Take this file off the task">&times;</button></span>`).join('')}</div>` : '';
}
function tplButton(tkey) {
  const ts = (S.data.templates[tkey] || []).filter(t => t.ok);
  if (!(tkey in S.data.templates)) return '';
  if (!ts.length) return '';
  const link = t => `<a href="/abacus/template/${tkey}/${t.n}">${esc(t.name.replace(/\.docx$/i, '').replace(/^InsiderPro-/, '').replace(/-/g, ' '))}</a>`;
  if (ts.length === 1) return `<a class="mini" href="/abacus/template/${tkey}/${ts[0].n}" title="Download ${esc(ts[0].name)}">Template</a>`;
  return `<details class="tpl"><summary class="mini">Templates (${ts.length})</summary><div class="tpl-list">${ts.map(link).join('')}</div></details>`;
}
function mIn(p, sb, field, label) {
  return `<label class="mi"><span>${label}</span><span class="pre">£</span><input class="min" data-money="${field}" data-id="${p.id}" data-sid="${sb.id}"
    value="${sb[field] ?? ''}" inputmode="decimal" placeholder="a year"></label>`;
}
function task(p, key, label, tkey, d, extra = '', tip = '') {
  return `<div class="task ${d ? 'done' : ''}">
    <label class="tk" ${tip ? `data-tip="${esc(esc(tip))}"` : ''}><input type="checkbox" data-id="${p.id}" ${extra} value="${esc(key)}" ${d ? 'checked' : ''}>
      <span>${esc(label)}${d ? `<em>${dmy(d.date)}${d.who ? `, ${esc(d.who)}` : ''}</em>` : ''}</span></label>
    <div class="acts">${tplButton(tkey)}<label class="mini">Attach<input type="file" hidden data-attach="${esc(key)}" data-id="${p.id}"></label></div>
    ${fileList(p, key)}</div>`;
}
function detail(p, s) {
  const steps = S.data.steps, done = p.progress || {};
  const dates = [p.start && `Start ${dmy(p.start)}`, p.end && `End ${dmy(p.end)}`].filter(Boolean).join(' · ');
  const subs = p.subs || [];
  const showSubs = !isLocked(p, 1) || subs.length;   // open once Discover is (opportunities found become savings areas)
  return `<tr class="det"><td colspan="${steps.length + 2}">
    ${stageOf(p) === 'Pipeline' ? '<div class="pipe-note">Pipeline: possible work. Only Kick-off is open; steps 2 to 5 unlock when it moves to Assessment or Execution in Inside Track. If the work was found during discovery, click <b>Found here</b> on Discover to open it now.</div>' : ''}
    ${nextForm(p)}
    <div class="where"><label><b>Where it is</b><textarea data-status="${p.id}" rows="2" maxlength="300" placeholder="One plain line: what is happening now">${esc((p.status || {}).text || '')}</textarea></label>
      ${(p.status || {}).text ? `<span class="sub">${(p.status.source ? esc(p.status.source) + ', ' : '')}${dmy(p.status.date)}</span>` : ''}</div>
    <div class="det-head"><span class="sub">${esc(dates)}${p.notes ? `${dates ? ' · ' : ''}${esc(p.notes)}` : ''}</span>
      <span class="spacer"></span>
      <button class="btn btn-ghost btn-sm" data-act="edit" data-id="${p.id}">Edit</button>
      <button class="btn btn-ghost btn-sm" data-act="close" data-id="${p.id}">${p.closed ? 'Reopen' : 'Close package'}</button></div>
    <div class="cols">${steps.map((x, i) => isLocked(p, i) ? `<div class="col locked"><div class="h"><span>${i + 1}. ${esc(x.title)}</span><span class="cnt">Locked${OPENABLE.includes(x.key) ? ` <button class="skipb" data-open="${x.key}" data-id="${p.id}" data-on="0" title="This work was found at ${esc(x.title)}: open the step while it is still Pipeline">Found here</button>` : ''}</span></div>
      <div class="na-note">Opens when the package moves to Assessment or Execution.</div></div>` : s.steps[i].auto ? `<div class="col all kdone"><div class="h"><span>${i + 1}. ${esc(x.title)}</span><span class="cnt">Done</span></div>
      <div class="na-note">Done: the package is in ${esc(stageOf(p))}. These tasks are no longer required; files on them stay here.</div>
      ${x.ticks.map(([k, label, was]) => { const key = `${x.key}.${k}`; return (p.files || {})[key] ? `<div class="task"><span class="tk"><span>${esc(label)}</span></span>${fileList(p, key)}</div>` : ''; }).join('')}</div>` : `<div class="col ${i === s.cur ? 'cur' : ''} ${s.steps[i].skip ? 'na' : s.steps[i].n === s.steps[i].of ? 'all' : ''}">
      <div class="h"><span>${i + 1}. ${esc(x.title)}</span><span class="cnt">${s.steps[i].skip ? '' : `${s.steps[i].n}/${s.steps[i].of}`}
        ${stageOf(p) === 'Pipeline' && (p.opened || {})[x.key] ? `<button class="skipb found" data-open="${x.key}" data-id="${p.id}" data-on="1" title="Opened in Pipeline (${esc(p.opened[x.key].who || '')}, ${dmy(p.opened[x.key].date)}). Click to lock it again">Found here</button>` : ''}
        <button class="skipb" data-skip="${x.key}" data-id="${p.id}" data-on="${s.steps[i].skip ? 1 : 0}" title="${s.steps[i].skip ? 'Put this step back on the package' : 'Mark this step not needed on this package (shows as ×)'}">${s.steps[i].skip ? 'Needed' : 'Not needed'}</button></span></div>
      ${s.steps[i].skip ? `<div class="na-note">Not needed on this package${(p.skip[x.key] || {}).who ? ` (${esc(p.skip[x.key].who)}, ${dmy(p.skip[x.key].date)})` : ''}.</div>`
        : x.ticks.map(([k, label, was]) => { const key = `${x.key}.${k}`; return task(p, key, label, key, done[key], '', was); }).join('')}</div>`).join('')}</div>
    ${showSubs ? `<div class="subs"><div class="subs-h"><b>3. Recommend: savings areas, SG1 / SG2 / SG3</b><span class="sub">Add each opportunity found as a savings area; each one goes through SG1, SG2 and SG3 with its own ticks and attachments.</span></div>
      ${subs.length ? `<table class="subt"><thead><tr><th class="l">Savings area</th>${S.data.sg.map(g => `<th class="l">${g}</th>`).join('')}<th></th></tr></thead><tbody>
        ${subs.map(sb => `<tr><td class="l"><b>${esc(sb.name)}</b><div class="sub">${S.data.sg.filter(g => (sb.sg || {})[g]).length} of ${S.data.sg.length} done</div>
            ${mIn(p, sb, 'baseline', 'Baseline spend')}</td>
          ${S.data.sg.map(g => `<td class="l">${task(p, `sub${sb.id}.${g}`, g, g, (sb.sg || {})[g], `data-sid="${sb.id}" data-sg="${g}"`)}${SGF[g] ? mIn(p, sb, SGF[g], MF.find(m => m[0] === SGF[g])[1]) : ''}</td>`).join('')}
          <td><button class="x big" data-subdel="${sb.id}" data-id="${p.id}" title="Delete this savings area">&times;</button></td></tr>`).join('')}
        ${(() => { const t = money([p]); return `<tr class="mtot"><td class="l"><b>Total</b>${t.baseline != null ? `<div class="sub">${gbp(t.baseline)} baseline</div>` : ''}</td>
          ${S.data.sg.map(g => `<td class="l"><b>${SGF[g] && t[SGF[g]] != null ? gbp(t[SGF[g]]) : '-'}</b></td>`).join('')}<td></td></tr>
          <tr class="mtot"><td class="l" colspan="${S.data.sg.length + 2}"><label class="share">Gain share <input class="min sh" data-share="${p.id}" value="${p.share ?? ''}" inputmode="decimal" placeholder="%"> %</label>
          <span class="sub">${t.share != null ? `Our share of delivered savings: <b>${gbp(t.share)}</b> a year` : p.share == null ? 'Enter the gain share % from the LOE to see our share.' : 'Our share shows once delivered savings are entered.'}</span></td></tr>`; })()}
        </tbody></table>` : ''}
      <div class="subadd"><input data-subname="${p.id}" placeholder="New savings area, e.g. Medical bags" maxlength="80"><button class="btn btn-ghost btn-sm" data-subadd="${p.id}">Add savings area</button></div></div>` : ''}
  </td></tr>`;
}
// Monday: every live project in one line (from the meeting notes), with what needs a look
const DAYMS = 86400000;
function daysTo(iso) { return iso ? Math.round((new Date(iso + 'T00:00:00') - new Date(S.data.today + 'T00:00:00')) / DAYMS) : null; }
function lastMove(p) {
  const c = S.data.changes.find(x => x.id === p.id);
  return c ? c.when.slice(0, 10) : (p.created || '').slice(0, 10);
}
// next step: what happens next, who does it and by when; red once the date has passed
const nextOf = p => !p.closed && stageOf(p) !== 'Collected' && (p.next || {}).text ? p.next : null;
const nextLate = p => { const n = nextOf(p); return n && n.date && n.date < S.data.today ? -daysTo(n.date) : 0; };
function nextLine(p) {
  const n = nextOf(p);
  if (!n) return '';
  const late = nextLate(p);
  return `<div class="nx ${late ? 'late' : ''}"><b>Next</b> ${esc([n.text, n.who].filter(Boolean).join(', '))}${n.date ? `, <span class="nd">${dmy(n.date)}${late ? ` (${fmtSpan(late)} late)` : ''}</span>` : ''}</div>`;
}
function nextForm(p) {
  if (p.closed || stageOf(p) === 'Collected') return '';
  const n = {...(p.next || {}), ...(S.draft[p.id] || {})};
  const people = [...new Set(S.data.packages.flatMap(x => [x.owner, (x.next || {}).who]).filter(Boolean))].sort();
  return `<div class="nxf" data-nxf="${p.id}">
    <label class="w"><b>Next step</b><input data-nx="text" maxlength="200" value="${esc(n.text || '')}" placeholder="What happens next"></label>
    <label><b>Who</b><input data-nx="who" maxlength="80" list="nxPeople" value="${esc(n.who || '')}" placeholder="Name"></label>
    <label><b>By when</b><input data-nx="date" type="date" value="${esc(n.date || '')}"></label>
    <button class="btn btn-primary btn-sm" data-nxsave="${p.id}">Save</button>
    ${(p.next || {}).text ? `<button class="btn btn-ghost btn-sm" data-nxdone="${p.id}" title="Finished: clears it, ready for the next one">Done</button>` : ''}
    <datalist id="nxPeople">${people.map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>`;
}
async function saveNext(pid, done) {
  const box = document.querySelector(`[data-nxf="${pid}"]`), body = {done};
  if (!done) box.querySelectorAll('[data-nx]').forEach(i => { body[i.dataset.nx] = i.value.trim(); });
  try {
    setData((await api('PUT', `/api/abacus3/packages/${pid}/next`, body)).data);
    delete S.draft[pid]; render(); toast(done ? 'Done' : 'Saved');
    if (done) document.querySelector(`[data-nxf="${pid}"] [data-nx="text"]`)?.focus();
  } catch (err) { toast(err.message, true); }
}
function flagsOf(p) {
  const g = stageOf(p), f = [];
  if (nextLate(p)) f.push(['red', `Next step ${fmtSpan(nextLate(p))} late`]);
  for (const sb of (p.subs || [])) {
    const sg = sb.sg || {};
    if (sg.SG1 && !sg.SG2) f.push(['blue', `${sb.name}: waiting for SG2`]);
    else if (sg.SG2 && !sg.SG3) f.push(['blue', `${sb.name}: waiting for SG3`]);
  }
  const quiet = -daysTo(lastMove(p));
  if (TIMED.includes(g) && quiet >= 21) f.push(['grey', `No ticks for ${fmtSpan(quiet)}`]);
  return f;
}
function renderMonday() {
  $('#steps').hidden = true;
  const order = ['Execution', 'Assessment', 'Collecting', 'Pipeline'];
  const q = S.q.toLowerCase();
  const live = S.data.packages.filter(p => !p.closed && order.includes(stageOf(p)) &&
    (!q || `${p.customer} ${p.name} ${p.owner} ${(p.status || {}).text || ''}`.toLowerCase().includes(q)));
  const now = p => { const g = stageOf(p), it = S.data.it[String(p.inside_track_id)];
    return g === 'Pipeline' ? (it && it.confidence != null ? `<span class="mon-conf">${Math.round(it.confidence)}% likely</span>` : '') : TIMED.includes(g) ? timeLeft(p) : `<span class="mon-conf">${esc(g)}</span>`; };
  const row = p => {
    const st = p.status || {}, fl = flagsOf(p);
    return `<tr class="mon" data-goto="${p.id}"><td class="l"><b>${esc(p.customer)}</b><div class="sub">${esc(p.name)}${p.owner ? ` · ${esc(p.owner)}` : ''}</div></td>
      <td class="l mon-st">${st.text ? `${esc(st.text)}<div class="sub">${st.source ? `${esc(st.source)}, ` : ''}${dmy(st.date)}</div>` : '<span class="sub">No update yet</span>'}${nextLine(p) || (TIMED.includes(stageOf(p)) ? '<div class="sub nx-none">No next step set</div>' : '')}</td>
      <td class="l">${fl.map(([c, t]) => `<span class="flag ${c}">${esc(t)}</span>`).join('')}</td>
      <td class="l now">${now(p)}</td></tr>`;
  };
  $('#list').innerHTML = `<div class="mon-head"><b>Overview</b><span class="sub">Each live project in one line, from the latest meeting notes. Click a project to open it.</span></div>
    <table class="montab"><thead><tr><th class="l">Project</th><th class="l">Where it is</th><th class="l">Needs a look</th><th class="l">Now</th></tr></thead><tbody>
    ${order.map(g => { const ps = live.filter(p => stageOf(p) === g).sort((a, b) => (datesOf(a).end || '9999').localeCompare(datesOf(b).end || '9999') || a.customer.localeCompare(b.customer));
      return ps.length ? `<tr class="grp"><td class="l" colspan="4"><b>${g}</b><span class="gc">${ps.length}</span></td></tr>` + ps.map(row).join('') : ''; }).join('')}
    </tbody></table>`;
}
function renderChanges() {
  $('#steps').hidden = true;
  const q = S.q.toLowerCase();
  const rows = S.data.changes.filter(c => !q || `${c.package} ${c.who} ${c.action} ${c.what}`.toLowerCase().includes(q));
  $('#list').innerHTML = rows.length ? `<table class="chg"><thead><tr><th class="l">When</th><th class="l">What</th><th class="l">Package</th><th class="l">Detail</th></tr></thead><tbody>
    ${rows.map(c => `<tr><td class="l">${dmyhm(c.when)}<div class="sub">${esc(c.who)}</div></td><td class="l"><span class="act">${esc(c.action)}</span></td>
      <td class="l">${esc(c.package)}</td><td class="l">${esc(c.what)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No changes yet.</div>';
}

function setData(d) { S.data = d; }
function fromHash() {
  // links from Inside Track 2.0: #it=<id> opens the linked package, #add-it=<id> starts one from it
  const m = location.hash.match(/^#(add-)?it=(\d+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname);
  const p = S.data.packages.find(x => String(x.inside_track_id) === m[2]);
  if (p && !m[1]) { S.view = 'all'; S.open = p.id; S.shut.delete(stageOf(p)); render(); document.querySelector(`tr.pk[data-id="${p.id}"]`)?.scrollIntoView({block: 'center'}); return; }
  if (S.data.it[m[2]]) { openForm(null); if (!$('#dlg').elements.inside_track_id.querySelector(`option[value="${m[2]}"]`)) $('#dlg').elements.inside_track_id.insertAdjacentHTML('beforeend', `<option value="${m[2]}">${esc(S.data.it[m[2]].customer)} / ${esc(S.data.it[m[2]].name)}</option>`); const s = $('#dlg').elements.inside_track_id; s.value = m[2]; s.dispatchEvent(new Event('change')); }
}
async function load() {
  try { setData(await api('GET', '/api/abacus3/data')); render(); fromHash(); }
  catch (e) { $('#list').innerHTML = `<div class="empty">Abacus could not load: ${esc(e.message)}</div>`; }
}
let tt = null;
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.classList.toggle('err', err); t.classList.add('on');
  clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), err ? 4000 : 2000);
}

async function upload(t) {
  const f = t.files[0]; if (!f) return;
  const fd = new FormData(); fd.append('key', t.dataset.attach); fd.append('file', f);
  try {
    const r = await fetch(`/api/abacus3/packages/${t.dataset.id}/files`, {method: 'POST', headers: {'X-Abacus': '1'}, body: fd});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Upload failed (${r.status})`);
    setData(j.data); render(); toast('Attached');
  } catch (err) { toast(err.message, true); }
}
async function addSub(pid) {
  const inp = document.querySelector(`[data-subname="${pid}"]`), name = inp.value.trim();
  if (!name) { inp.focus(); return; }
  try { setData((await api('POST', `/api/abacus3/packages/${pid}/subs`, {name})).data); render(); document.querySelector(`[data-subname="${pid}"]`)?.focus(); }
  catch (err) { toast(err.message, true); }
}

/* ---------- the package form */
function openForm(p) {
  S.edit = p ? p.id : null;
  const f = $('#dlg');
  f.reset();
  $('#dlgTitle').textContent = p ? 'Edit package' : 'New package';
  $('#dlgErr').textContent = '';
  $('#dlgDel').hidden = !p;
  const its = Object.entries(S.data.it).filter(([id, x]) => x.stage !== 'Collected' || (p && String(p.inside_track_id) === id)).sort((a, b) => `${a[1].customer} ${a[1].name}`.localeCompare(`${b[1].customer} ${b[1].name}`));
  f.elements.inside_track_id.innerHTML = `<option value="">Not linked</option>` +
    its.map(([id, x]) => `<option value="${id}">${esc(x.customer)} / ${esc(x.name)} (${esc(x.stage || '')})</option>`).join('');
  $('#itRow').hidden = !its.length;
  if (p) for (const k of ['customer', 'name', 'owner', 'start', 'end', 'notes']) f.elements[k].value = p[k] || '';
  if (p) f.elements.inside_track_id.value = p.inside_track_id != null ? String(p.inside_track_id) : '';
  f.hidden = false; $('#scrim').hidden = false;
  f.elements.customer.focus();
}
function closeForm() { $('#dlg').hidden = true; $('#scrim').hidden = true; S.edit = null; }

function wire() {
  $('#view').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    S.view = b.dataset.v; render();
  });
  $('#q').addEventListener('input', e => { S.q = e.target.value; render(); });
  $('#addBtn').addEventListener('click', () => openForm(null));
  $('#list').addEventListener('click', async e => {
    const go = e.target.closest('[data-goto]');
    if (go) {
      const p = S.data.packages.find(x => x.id === Number(go.dataset.goto));
      S.view = 'current'; S.open = p.id; S.shut.delete(stageOf(p)); render();
      document.querySelector(`tr.pk[data-id="${p.id}"]`)?.scrollIntoView({block: 'center'});
      return;
    }
    const act = e.target.closest('[data-act]');
    if (act) {
      const p = S.data.packages.find(x => x.id === Number(act.dataset.id));
      if (act.dataset.act === 'edit') openForm(p);
      if (act.dataset.act === 'close') {
        try { setData((await api('PUT', `/api/abacus3/packages/${p.id}`, {closed: !p.closed})).data); render(); toast(p.closed ? 'Reopened' : 'Closed'); }
        catch (err) { toast(err.message, true); }
      }
      return;
    }
    const rm = e.target.closest('[data-rmfile]');
    if (rm) {
      if (!confirm('Take this file off the task? (A copy stays in Abacus\'s data\\files folder.)')) return;
      try { setData((await api('DELETE', `/api/abacus3/packages/${rm.dataset.id}/files/${encodeURIComponent(rm.dataset.rmfile)}`)).data); render(); }
      catch (err) { toast(err.message, true); }
      return;
    }
    const sd = e.target.closest('[data-subdel]');
    if (sd) {
      const p = S.data.packages.find(x => x.id === Number(sd.dataset.id)), sb = (p.subs || []).find(x => x.id === Number(sd.dataset.subdel));
      if (!sb || !confirm(`Delete the savings area "${sb.name}" and its SG ticks?`)) return;
      try { setData((await api('DELETE', `/api/abacus3/packages/${p.id}/subs/${sb.id}`)).data); render(); }
      catch (err) { toast(err.message, true); }
      return;
    }
    const nb = e.target.closest('[data-nxsave],[data-nxdone]');
    if (nb) { saveNext(Number(nb.dataset.nxsave || nb.dataset.nxdone), !!nb.dataset.nxdone); return; }
    const op = e.target.closest('[data-open]');
    if (op) {
      try { setData((await api('PUT', '/api/abacus3/open', {id: Number(op.dataset.id), step: op.dataset.open, open: op.dataset.on !== '1'})).data); render(); }
      catch (err) { toast(err.message, true); }
      return;
    }
    const sk = e.target.closest('[data-skip]');
    if (sk) {
      try { setData((await api('PUT', '/api/abacus3/skip', {id: Number(sk.dataset.id), step: sk.dataset.skip, skip: sk.dataset.on !== '1'})).data); render(); }
      catch (err) { toast(err.message, true); }
      return;
    }
    if (e.target.closest('a.itl')) return;
    const sa = e.target.closest('[data-subadd]');
    if (sa) { addSub(sa.dataset.subadd); return; }
    const gr = e.target.closest('tr.grp');
    if (gr) { const g = gr.dataset.g; S.shut.has(g) ? S.shut.delete(g) : S.shut.add(g); render(); return; }
    if (e.target.closest('tr.det')) return;
    const row = e.target.closest('tr.pk');
    if (row) { const id = Number(row.dataset.id); S.open = S.open === id ? null : id; render(); }
  });
  $('#list').addEventListener('change', async e => {
    const t = e.target;
    if (t.dataset.attach) { upload(t); return; }
    if (t.dataset.status) {
      try { setData((await api('PUT', `/api/abacus3/packages/${t.dataset.status}/status`, {text: t.value, source: 'Edited on Abacus'})).data); render(); }
      catch (err) { toast(err.message, true); }
      return;
    }
    if (t.dataset.money || t.dataset.share) {
      try {
        const j = t.dataset.money
          ? await api('PUT', `/api/abacus3/packages/${t.dataset.id}/subs/${t.dataset.sid}/money`, {field: t.dataset.money, value: t.value})
          : await api('PUT', `/api/abacus3/packages/${t.dataset.share}/share`, {value: t.value});
        setData(j.data); render();
      } catch (err) { toast(err.message, true); }
      return;
    }
    if (!t.matches('input[type=checkbox]')) return;
    t.disabled = true;
    const id = Number(t.dataset.id);
    try {
      const j = t.dataset.sg
        ? await api('PUT', '/api/abacus3/sg', {id, sid: Number(t.dataset.sid), key: t.dataset.sg, done: t.checked})
        : await api('PUT', '/api/abacus3/progress', {id, key: t.value, done: t.checked});
      setData(j.data); render();
    } catch (err) { t.checked = !t.checked; t.disabled = false; toast(err.message, true); }
  });
  $('#list').addEventListener('input', e => {   // keep what is typed if something else redraws the page
    if (!e.target.dataset.nx) return;
    const id = e.target.closest('[data-nxf]').dataset.nxf;
    (S.draft[id] = S.draft[id] || {})[e.target.dataset.nx] = e.target.value;
  });
  $('#list').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.nx) saveNext(Number(e.target.closest('[data-nxf]').dataset.nxf), false); });
  $('#list').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.subname) addSub(e.target.dataset.subname); });
  $('#dlg').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, body = {};
    for (const k of ['customer', 'name', 'owner', 'start', 'end', 'notes', 'inside_track_id']) body[k] = f.elements[k].value;
    try {
      const j = S.edit ? await api('PUT', `/api/abacus3/packages/${S.edit}`, body) : await api('POST', '/api/abacus3/packages', body);
      setData(j.data); S.open = j.id; closeForm(); render(); toast('Saved');
    } catch (err) { $('#dlgErr').textContent = err.message; }
  });
  $('#dlg').elements.inside_track_id.addEventListener('change', e => {
    // picking an Inside Track package on a new package fills in what Abacus can take from it
    const it = S.data.it[e.target.value], f = $('#dlg');
    if (!it || S.edit) return;
    for (const k of ['customer', 'name', 'owner', 'start', 'end']) if (it[k]) f.elements[k].value = it[k];
  });
  $('#dlgCancel').addEventListener('click', closeForm);
  $('#scrim').addEventListener('click', closeForm);
  $('#dlgDel').addEventListener('click', async () => {
    const p = S.data.packages.find(x => x.id === S.edit);
    if (!p || !confirm(`Delete "${p.customer} / ${p.name}" and its ticks?\n\nClose package keeps it on file instead.`)) return;
    try { setData((await api('DELETE', `/api/abacus3/packages/${p.id}`)).data); S.open = null; closeForm(); render(); toast('Deleted'); }
    catch (err) { $('#dlgErr').textContent = err.message; }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#dlg').hidden) closeForm(); });
  const tip = $('#tip');
  document.addEventListener('mouseover', e => {
    const t = e.target.closest && e.target.closest('[data-tip]');
    if (!t) { tip.classList.remove('on'); return; }
    tip.innerHTML = t.dataset.tip; tip.classList.add('on');
  });
  document.addEventListener('mousemove', e => {
    if (!tip.classList.contains('on')) return;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.min(e.clientX + 14, innerWidth - w - 10)}px`;
    tip.style.top = `${e.clientY + 16}px`;
  });
}
wire();
load();

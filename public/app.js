'use strict';

// 稼働表: 個人事業主・フリーランス向けの稼働記録。データはこの端末の localStorage にだけ保存する
const STORAGE_KEY = 'kadou_v1';
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const UNITS = ['hour', 'day', 'month', 'none'];
const TIME_UNITS = [1, 5, 10, 15, 30];

const today = new Date();
let viewYear = today.getFullYear();
let viewMonth = today.getMonth();
let state = emptyState();
let openDate = null;          // 開いている日（YYYY-MM-DD）
let editingEntryId = null;    // 修正中の記録
let editingProjectId = null;  // 修正中の案件

const $ = id => document.getElementById(id);

// ---------- 小さな道具 ----------
function emptyState() {
  return { settings: { owner: '', unit: 1 }, projects: [], entries: [], last: null };
}
function esc(str) {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pad2 = n => String(n).padStart(2, '0');
const dateStr = (y, m, d) => `${y}-${pad2(m + 1)}-${pad2(d)}`;
const localDateStr = d => dateStr(d.getFullYear(), d.getMonth(), d.getDate());
const monthPrefix = () => `${viewYear}-${pad2(viewMonth + 1)}-`;
const yen = n => '¥' + n.toLocaleString();
const fmtHM = min => `${Math.floor(min / 60)}:${pad2(min % 60)}`;
const fmtDays = n => (Number.isInteger(n) ? String(n) : n.toFixed(1));
function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}
function posNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function toMin(t) {
  if (typeof t !== 'string' || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
// 休憩を引いた時間（分）。終了が開始より前なら日をまたいだとみなす
function rawMinutes(e) {
  const s = toMin(e.start), en = toMin(e.end);
  if (s == null || en == null) return 0;
  let d = en - s;
  if (d <= 0) d += 1440;
  return Math.max(0, d - (Number(e.breakMin) || 0));
}
// 設定の単位で切り捨てた稼働時間（分）
function workedMinutes(e) {
  const u = Number(state.settings.unit) || 1;
  return Math.floor(rawMinutes(e) / u) * u;
}
const projectOf = id => state.projects.find(p => p.id === id) || null;
const projectLabel = p => (p ? p.name + (p.client ? `（${p.client}）` : '') : '案件なし');
const monthEntries = () => state.entries.filter(e => e.date.startsWith(monthPrefix()));
const sortEntries = list => list.slice().sort((a, b) =>
  a.date.localeCompare(b.date) || (a.start || '').localeCompare(b.start || ''));
function dayLabel(ds) {
  const [y, m, d] = ds.split('-').map(Number);
  return `${m}/${d}（${WD[new Date(y, m - 1, d).getDay()]}）`;
}
function rateText(p) {
  if (p.unit === 'none' || !p.rate) return '単価なし';
  if (p.unit === 'hour') return `時給 ${yen(p.rate)}`;
  if (p.unit === 'day') return `日額 ${yen(p.rate)}`;
  const range = p.lower || p.upper ? `・${p.lower || '—'}〜${p.upper || '—'}h` : '';
  return `月額 ${yen(p.rate)}${range}`;
}

// 案件ごとに記録をまとめる（案件の並び順、案件なしは最後）
function groupByProject(list) {
  const map = new Map();
  for (const e of list) {
    const k = projectOf(e.projectId) ? e.projectId : '';
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(e);
  }
  const order = state.projects.map(p => p.id).concat(['']);
  return order.filter(k => map.has(k)).map(k => ({ project: projectOf(k), entries: map.get(k) }));
}

// 1つの案件のひと月分の金額。amount が null なら金額なし
function calcProject(p, list) {
  const minutes = list.reduce((s, e) => s + workedMinutes(e), 0);
  const days = list.reduce((s, e) => s + (e.portion === 'half' ? 0.5 : 1), 0);
  const r = { minutes, days, amount: null, lines: [] };
  if (!p || p.unit === 'none' || !(p.rate > 0)) return r;
  if (p.unit === 'hour') {
    r.amount = Math.floor(minutes * p.rate / 60);
    r.lines.push(`${fmtHM(minutes)} × 時給 ${yen(p.rate)}`);
  } else if (p.unit === 'day') {
    r.amount = Math.floor(days * p.rate);
    r.lines.push(`${fmtDays(days)}日 × 日額 ${yen(p.rate)}`);
  } else if (p.unit === 'month') {
    r.amount = p.rate;
    r.lines.push(`月額 ${yen(p.rate)}`);
    const lo = p.lower > 0 ? Math.round(p.lower * 60) : null;
    const hi = p.upper > 0 ? Math.round(p.upper * 60) : null;
    if (lo != null && minutes < lo && p.deduct > 0) {
      const short = lo - minutes;
      const v = Math.floor(short * p.deduct / 60);
      r.amount = Math.max(0, r.amount - v);
      r.lines.push(`下限 ${p.lower}h に ${fmtHM(short)} 不足 × 控除単価 ${yen(p.deduct)} ＝ −${yen(v)}`);
    } else if (hi != null && minutes > hi && p.excess > 0) {
      const over = minutes - hi;
      const v = Math.floor(over * p.excess / 60);
      r.amount += v;
      r.lines.push(`上限 ${p.upper}h を ${fmtHM(over)} 超過 × 超過単価 ${yen(p.excess)} ＝ ＋${yen(v)}`);
    }
  }
  return r;
}

// ---------- 保存と読み込み ----------
// 保存形式を検査して、使える形に整える。形が合わなければ例外を投げる
function normalize(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('データの形式が違います');
  if (d.projects != null && !Array.isArray(d.projects)) throw new Error('案件の形式が違います');
  if (d.entries != null && !Array.isArray(d.entries)) throw new Error('記録の形式が違います');
  const s = emptyState();
  if (d.settings && typeof d.settings === 'object') {
    s.settings.owner = String(d.settings.owner ?? '');
    const u = Number(d.settings.unit);
    s.settings.unit = TIME_UNITS.includes(u) ? u : 1;
  }
  s.projects = (d.projects || []).filter(p => p && typeof p === 'object' && p.id).map(p => ({
    id: String(p.id),
    name: String(p.name ?? ''),
    client: String(p.client ?? ''),
    unit: UNITS.includes(p.unit) ? p.unit : 'hour',
    rate: Math.floor(posNum(p.rate)),
    lower: posNum(p.lower),
    upper: posNum(p.upper),
    deduct: Math.floor(posNum(p.deduct)),
    excess: Math.floor(posNum(p.excess)),
  }));
  const validTime = t => (typeof t === 'string' && toMin(t) != null ? t : '');
  s.entries = (d.entries || [])
    .filter(e => e && typeof e === 'object' && typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date))
    .map(e => ({
      id: String(e.id || newId()),
      date: e.date,
      projectId: e.projectId ? String(e.projectId) : '',
      start: validTime(e.start),
      end: validTime(e.end),
      breakMin: Math.floor(posNum(e.breakMin)),
      portion: e.portion === 'half' ? 'half' : e.portion === 'full' ? 'full' : null,
      memo: String(e.memo ?? ''),
    }));
  if (d.last && typeof d.last === 'object') {
    s.last = {
      projectId: d.last.projectId ? String(d.last.projectId) : '',
      start: validTime(d.last.start),
      end: validTime(d.last.end),
      breakMin: Math.floor(posNum(d.last.breakMin)),
    };
  }
  return s;
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function load() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (!saved) return;
  try {
    state = normalize(JSON.parse(saved));
  } catch (e) {
    // 壊れたデータを次の保存で上書きしないよう、別名で残してから空の状態で起動する
    localStorage.setItem(`kadou_broken_${Date.now()}`, saved);
    localStorage.removeItem(STORAGE_KEY);
    state = emptyState();
    showNotice('保存データが壊れていて読み込めませんでした。元のデータは別名で残してあります。書き出した控えがあれば「読み込む」から戻せます。');
  }
}

function showNotice(msg, ok) {
  const el = $('notice');
  el.textContent = msg;
  el.className = 'notice show' + (ok ? ' ok' : '');
  window.scrollTo(0, 0);
}

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportData() {
  const json = JSON.stringify({ app: 'kadou', version: 1, exportedAt: new Date().toISOString(), ...state }, null, 2);
  download(`kadou-${localDateStr(new Date())}.json`, json, 'application/json');
}

function importData(input) {
  const file = input.files && input.files[0];
  input.value = ''; // 同じファイルを続けて選べるように
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let next;
    try {
      const data = JSON.parse(reader.result);
      if (!data || data.app !== 'kadou') throw new Error('稼働表の控えではありません');
      next = normalize(data);
    } catch (e) {
      showNotice(`読み込めませんでした（${e.message}）。「書き出す」で作ったファイルを選んでください。`);
      return;
    }
    if (!confirm('今のデータを、選んだ控えの内容で置き換えます。よろしいですか？')) return;
    state = next;
    save();
    applySettingsToForm();
    renderAll();
    showNotice('控えを読み込みました。', true);
  };
  reader.onerror = () => showNotice('ファイルを読めませんでした。');
  reader.readAsText(file);
}

// 表示中の月の記録を CSV で書き出す（Excel で文字化けしないよう BOM 付き）
function exportCsv() {
  const list = sortEntries(monthEntries());
  if (list.length === 0) { showNotice(`${viewYear}年${viewMonth + 1}月の記録はまだありません。`); return; }
  // 表計算ソフトで数式として動かないよう、= + - @ で始まる文字は ' を前に付ける
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const rows = [['日付', '曜日', '案件', '取引先', '開始', '終了', '休憩(分)', '稼働(時:分)', '稼働(時間)', '区分', '作業内容']];
  for (const e of list) {
    const p = projectOf(e.projectId);
    const [y, m, d] = e.date.split('-').map(Number);
    const min = workedMinutes(e);
    rows.push([
      e.date, WD[new Date(y, m - 1, d).getDay()], p ? p.name : '', p ? p.client : '',
      e.start, e.end, e.start ? e.breakMin : '', e.start ? fmtHM(min) : '', e.start ? (min / 60).toFixed(2) : '',
      p && p.unit === 'day' ? (e.portion === 'half' ? '半日' : '一日') : '', e.memo,
    ]);
  }
  const csv = '﻿' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
  download(`kadou-${viewYear}-${pad2(viewMonth + 1)}.csv`, csv, 'text/csv');
}

// ---------- 画面を描く ----------
function renderAll() {
  renderCalendar();
  renderSummary();
  renderProjects();
  renderMemoList();
}

function renderCalendar() {
  $('month-label').textContent = `${viewYear}年 ${viewMonth + 1}月`;
  const grid = $('cal-grid');
  grid.innerHTML = '';
  const perDay = {};
  for (const e of monthEntries()) {
    const d = Number(e.date.slice(8));
    perDay[d] = perDay[d] || { min: 0, n: 0 };
    perDay[d].min += workedMinutes(e);
    perDay[d].n++;
  }
  const firstDay = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  for (let i = 0; i < firstDay; i++) {
    const el = document.createElement('div');
    el.className = 'cal-day empty';
    grid.appendChild(el);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const dow = new Date(viewYear, viewMonth, d).getDay();
    const el = document.createElement('button');
    el.type = 'button';
    let cls = 'cal-day';
    if (dow === 0) cls += ' sun';
    if (dow === 6) cls += ' sat';
    const info = perDay[d];
    if (info) cls += ' has';
    if (viewYear === today.getFullYear() && viewMonth === today.getMonth() && d === today.getDate()) cls += ' today';
    el.className = cls;
    el.dataset.day = d;
    const hrs = info ? (info.min > 0 ? fmtHM(info.min) : '●') : '';
    el.innerHTML = `<span>${d}</span>${info ? `<span class="hrs">${hrs}</span>` : ''}`;
    el.setAttribute('aria-label', `${viewMonth + 1}月${d}日${info ? `、${info.n}件の記録` : ''}`);
    grid.appendChild(el);
  }
}

function renderSummary() {
  const groups = groupByProject(monthEntries());
  let totalMin = 0, totalAmount = 0;
  const html = groups.map(({ project, entries }) => {
    const r = calcProject(project, entries);
    totalMin += r.minutes;
    if (r.amount != null) totalAmount += r.amount;
    const qty = project && project.unit === 'day' ? `${fmtDays(r.days)}日・${fmtHM(r.minutes)}` : fmtHM(r.minutes);
    return `<div class="ps-row">
      <div class="ps-top">
        <span class="ps-name">${esc(projectLabel(project))}</span>
        <span class="ps-amount">${r.amount != null ? yen(r.amount) : '—'}</span>
      </div>
      <div class="ps-sub">${esc(qty)}（${entries.length}件）${r.lines.length ? '<br>' + r.lines.map(esc).join('<br>') : ''}</div>
    </div>`;
  }).join('');
  $('project-summary').innerHTML = html || '<p class="empty-text">この月の記録はまだありません。</p>';
  $('sum-hours').textContent = fmtHM(totalMin);
  $('sum-amount').textContent = yen(totalAmount);
}

function renderProjects() {
  $('project-list').innerHTML = state.projects.length
    ? state.projects.map(p => `<button type="button" class="proj-row" data-id="${esc(p.id)}">
        <span><span class="proj-name">${esc(p.name)}</span>${p.client ? `<br><span class="proj-client">${esc(p.client)}</span>` : ''}</span>
        <span class="proj-rate">${esc(rateText(p))}</span>
      </button>`).join('')
    : '<p class="empty-text">案件を追加すると、単価から金額を計算できます。案件なしでも時間だけ記録できます。</p>';
}

// 過去の作業内容を入力候補に出す（新しい順に 50 件まで）
function renderMemoList() {
  const seen = new Set();
  for (const e of sortEntries(state.entries).reverse()) {
    const m = e.memo.trim();
    if (m) seen.add(m);
    if (seen.size >= 50) break;
  }
  $('memo-list').innerHTML = [...seen].map(m => `<option value="${esc(m)}"></option>`).join('');
}

function fillProjectSelect(select, selected) {
  select.innerHTML = state.projects.map(p =>
    `<option value="${esc(p.id)}">${esc(projectLabel(p))}</option>`).join('') +
    '<option value="">案件なし</option>';
  select.value = projectOf(selected) ? selected : (state.projects[0] ? state.projects[0].id : '');
}

// ---------- シートの開け閉め ----------
let lastFocus = null;
function openModal(id) {
  lastFocus = document.activeElement;
  $(id).classList.add('open');
}
function closeModal(id) {
  $(id).classList.remove('open');
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
}

// ---------- その日の記録 ----------
function openDay(d) {
  openDate = dateStr(viewYear, viewMonth, d);
  $('day-title').textContent = `${viewMonth + 1}月${d}日（${WD[new Date(viewYear, viewMonth, d).getDay()]}）`;
  resetEntryForm();
  renderDayEntries();
  openModal('day-modal');
}

function resetEntryForm() {
  const l = state.last || {};
  editingEntryId = null;
  fillProjectSelect($('e-project'), l.projectId);
  $('e-start').value = l.start || '';
  $('e-end').value = l.end || '';
  $('e-break').value = l.breakMin ? l.breakMin : '';
  $('e-portion').value = 'full';
  $('e-memo').value = '';
  $('entry-submit').textContent = '追加';
  $('entry-error').textContent = '';
  updatePortionVisibility();
}

function updatePortionVisibility() {
  const p = projectOf($('e-project').value);
  $('e-portion-wrap').hidden = !(p && p.unit === 'day');
}

function renderDayEntries() {
  const list = sortEntries(state.entries.filter(e => e.date === openDate));
  if (list.length === 0) { $('day-entries').innerHTML = ''; return; }
  let total = 0;
  const rows = list.map(e => {
    const p = projectOf(e.projectId);
    const min = workedMinutes(e);
    total += min;
    const time = e.start ? `${e.start}〜${e.end}　${fmtHM(min)}` : '時刻なし';
    const portion = p && p.unit === 'day' ? (e.portion === 'half' ? '・半日' : '・一日') : '';
    const brk = e.start && e.breakMin ? `・休憩${e.breakMin}分` : '';
    return `<div class="entry${e.id === editingEntryId ? ' editing' : ''}">
      <button type="button" class="entry-body" data-id="${esc(e.id)}" aria-label="この記録を修正">
        <div class="entry-time">${esc(time)}</div>
        <div class="entry-meta">${esc(projectLabel(p) + portion + brk)}${e.memo ? '<br>' + esc(e.memo) : ''}</div>
      </button>
      <button type="button" class="entry-del" data-id="${esc(e.id)}" aria-label="この記録を削除">×</button>
    </div>`;
  }).join('');
  $('day-entries').innerHTML = rows +
    `<div class="day-total">この日の合計 ${fmtHM(total)}</div><hr class="divider">`;
}

function editEntry(id) {
  const e = state.entries.find(x => x.id === id);
  if (!e) return;
  editingEntryId = id;
  fillProjectSelect($('e-project'), e.projectId);
  $('e-start').value = e.start;
  $('e-end').value = e.end;
  $('e-break').value = e.breakMin || '';
  $('e-portion').value = e.portion === 'half' ? 'half' : 'full';
  $('e-memo').value = e.memo;
  $('entry-submit').textContent = '更新';
  $('entry-error').textContent = '';
  updatePortionVisibility();
  renderDayEntries();
}

function deleteEntry(id) {
  if (!confirm('この記録を削除します。よろしいですか？')) return;
  state.entries = state.entries.filter(e => e.id !== id);
  if (editingEntryId === id) resetEntryForm();
  save();
  renderAll();
  renderDayEntries();
}

function submitEntry(ev) {
  ev.preventDefault();
  const err = msg => { $('entry-error').textContent = msg; };
  const projectId = $('e-project').value;
  const p = projectOf(projectId);
  const isDay = !!(p && p.unit === 'day');
  const start = $('e-start').value;
  const end = $('e-end').value;
  const breakMin = Math.floor(posNum($('e-break').value));
  if (!isDay && (!start || !end)) return err('開始と終了の時刻を入れてください。');
  if (!!start !== !!end) return err('開始と終了は両方入れてください。');
  if (start && start === end) return err('開始と終了が同じ時刻です。');
  if (start) {
    let span = toMin(end) - toMin(start);
    if (span <= 0) span += 1440;
    if (breakMin >= span) return err('休憩が勤務時間以上になっています。');
  }
  const entry = {
    id: editingEntryId || newId(),
    date: openDate,
    projectId: p ? projectId : '',
    start, end,
    breakMin: start ? breakMin : 0,
    portion: isDay ? $('e-portion').value : null,
    memo: $('e-memo').value.trim(),
  };
  const idx = state.entries.findIndex(e => e.id === entry.id);
  if (idx >= 0) state.entries[idx] = entry; else state.entries.push(entry);
  // 次の入力は前回と同じ案件・時刻から始める
  state.last = { projectId: entry.projectId, start, end, breakMin: entry.breakMin };
  save();
  renderAll();
  resetEntryForm();
  renderDayEntries();
}

// ---------- 案件 ----------
function openProject(id) {
  const p = id ? projectOf(id) : null;
  editingProjectId = p ? p.id : null;
  $('project-title').textContent = p ? '案件を修正' : '案件を追加';
  $('p-name').value = p ? p.name : '';
  $('p-client').value = p ? p.client : '';
  $('p-unit').value = p ? p.unit : 'hour';
  $('p-rate').value = p && p.rate ? p.rate : '';
  $('p-lower').value = p && p.lower ? p.lower : '';
  $('p-upper').value = p && p.upper ? p.upper : '';
  $('p-deduct').value = p && p.deduct ? p.deduct : '';
  $('p-excess').value = p && p.excess ? p.excess : '';
  $('project-delete').hidden = !p;
  $('project-error').textContent = '';
  updateUnitFields();
  openModal('project-modal');
}

function updateUnitFields() {
  const u = $('p-unit').value;
  $('p-rate-wrap').hidden = u === 'none';
  $('p-rate-label').textContent = { hour: '時給（円）', day: '日額（円）', month: '月額（円）' }[u] || '';
  $('p-month-wrap').hidden = u !== 'month';
}

function calcUpperLower() {
  const rate = posNum($('p-rate').value), lo = posNum($('p-lower').value), hi = posNum($('p-upper').value);
  if (!rate || !lo || !hi) { $('project-error').textContent = '月額・下限・上限を先に入れてください。'; return; }
  $('p-deduct').value = Math.floor(rate / lo);
  $('p-excess').value = Math.floor(rate / hi);
  $('project-error').textContent = '';
}

function submitProject(ev) {
  ev.preventDefault();
  const err = msg => { $('project-error').textContent = msg; };
  const name = $('p-name').value.trim();
  if (!name) return err('案件名を入れてください。');
  const unit = $('p-unit').value;
  const p = {
    id: editingProjectId || newId(),
    name,
    client: $('p-client').value.trim(),
    unit,
    rate: unit === 'none' ? 0 : Math.floor(posNum($('p-rate').value)),
    lower: unit === 'month' ? posNum($('p-lower').value) : 0,
    upper: unit === 'month' ? posNum($('p-upper').value) : 0,
    deduct: unit === 'month' ? Math.floor(posNum($('p-deduct').value)) : 0,
    excess: unit === 'month' ? Math.floor(posNum($('p-excess').value)) : 0,
  };
  if (p.lower && p.upper && p.lower > p.upper) return err('精算幅の下限が上限より大きくなっています。');
  const idx = state.projects.findIndex(x => x.id === p.id);
  if (idx >= 0) state.projects[idx] = p; else state.projects.push(p);
  // 日額以外に変えたときは、区分を持たせない
  if (unit !== 'day') state.entries.forEach(e => { if (e.projectId === p.id) e.portion = null; });
  else state.entries.forEach(e => { if (e.projectId === p.id && !e.portion) e.portion = 'full'; });
  save();
  closeModal('project-modal');
  renderAll();
}

function deleteProject() {
  const id = editingProjectId;
  const n = state.entries.filter(e => e.projectId === id).length;
  const msg = n
    ? `この案件と、この案件の記録 ${n} 件をすべて削除します。元に戻せません。よろしいですか？`
    : 'この案件を削除します。よろしいですか？';
  if (!confirm(msg)) return;
  state.projects = state.projects.filter(p => p.id !== id);
  state.entries = state.entries.filter(e => e.projectId !== id);
  if (state.last && state.last.projectId === id) state.last.projectId = '';
  save();
  closeModal('project-modal');
  renderAll();
}

// ---------- 報告書 ----------
function openReport() {
  const groups = groupByProject(monthEntries());
  const sel = $('r-project');
  sel.innerHTML = '<option value="*">すべての案件</option>' +
    groups.map(g => `<option value="${esc(g.project ? g.project.id : '')}">${esc(projectLabel(g.project))}</option>`).join('');
  sel.value = groups.length === 1 ? (groups[0].project ? groups[0].project.id : '') : '*';
  $('report-target').textContent = `対象：${viewYear}年${viewMonth + 1}月の分`;
  $('r-to').value = '';
  fillReportTo();
  if (!$('r-date').value) $('r-date').value = localDateStr(new Date());
  openModal('report-modal');
}

// 案件を選んだら、宛名が空なら取引先を入れる
function fillReportTo() {
  const p = projectOf($('r-project').value);
  if (!$('r-to').value.trim() && p && p.client) $('r-to').value = p.client;
}

function withHonorific(name) {
  const t = name.trim();
  if (!t) return '　　　　 様';
  return t + (/(様|殿|御中)$/.test(t) ? '' : ' 様');
}

function buildReport() {
  const selected = $('r-project').value;
  let list = sortEntries(monthEntries());
  if (selected !== '*') list = list.filter(e => (projectOf(e.projectId) ? e.projectId : '') === selected);
  const groups = groupByProject(list);
  const multi = selected === '*' && groups.length > 1;
  const showPortion = groups.some(g => g.project && g.project.unit === 'day');
  const owner = state.settings.owner.trim() || '　　　　';
  const issue = (() => {
    const d = new Date($('r-date').value + 'T00:00:00');
    return isNaN(d) ? '' : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  })();

  const cols = 6 + (multi ? 1 : 0) + (showPortion ? 1 : 0);
  const rows = list.length === 0
    ? `<tr><td colspan="${cols}" style="color:#999;padding:16px;">この月の記録はありません</td></tr>`
    : list.map(e => {
        const p = projectOf(e.projectId);
        return `<tr>
          <td style="white-space:nowrap;">${esc(dayLabel(e.date))}</td>
          ${multi ? `<td>${esc(p ? p.name : '案件なし')}</td>` : ''}
          <td>${esc(e.start || '—')}</td>
          <td>${esc(e.end || '—')}</td>
          <td>${e.start ? (e.breakMin ? e.breakMin + '分' : '—') : '—'}</td>
          <td>${e.start ? fmtHM(workedMinutes(e)) : '—'}</td>
          ${showPortion ? `<td>${p && p.unit === 'day' ? (e.portion === 'half' ? '半日' : '一日') : '—'}</td>` : ''}
          <td class="memo">${esc(e.memo)}</td>
        </tr>`;
      }).join('');

  let totalMin = 0, totalAmount = 0, hasAmount = false;
  const sums = groups.map(({ project, entries }) => {
    const r = calcProject(project, entries);
    totalMin += r.minutes;
    if (r.amount != null) { totalAmount += r.amount; hasAmount = true; }
    const qty = project && project.unit === 'day' ? `${fmtDays(r.days)}日（${fmtHM(r.minutes)}）` : fmtHM(r.minutes);
    return `<div class="doc-sum-row">
      <div>${esc(projectLabel(project))}　稼働 ${esc(qty)}${r.lines.length ? `<div class="detail">${r.lines.map(esc).join('<br>')}</div>` : ''}</div>
      <div style="white-space:nowrap;">${r.amount != null ? yen(r.amount) : ''}</div>
    </div>`;
  }).join('');

  const subject = selected === '*' ? 'すべての案件' : projectLabel(projectOf(selected));
  $('report-doc').innerHTML = `
    <div class="doc-title">稼働報告書</div>
    <div class="doc-meta">
      <span>${esc(withHonorific($('r-to').value))}</span>
      <span>発行日：${esc(issue)}</span>
    </div>
    <div class="doc-period">
      対象期間：${viewYear}年${viewMonth + 1}月　／　案件：${esc(subject)}<br>
      作成者：${esc(owner)}　／　稼働時間の端数：${state.settings.unit === 1 ? 'なし' : state.settings.unit + '分単位で切り捨て'}
    </div>
    <table class="doc-table">
      <thead><tr>
        <th>日付</th>${multi ? '<th>案件</th>' : ''}<th>開始</th><th>終了</th><th>休憩</th><th>稼働</th>${showPortion ? '<th>区分</th>' : ''}<th>作業内容</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="doc-sum">
      ${sums}
      <div class="doc-sum-row" style="font-weight:bold;margin-top:4px;"><div>稼働時間 合計</div><div>${fmtHM(totalMin)}</div></div>
    </div>
    ${hasAmount ? `<div class="doc-total">合計金額　${yen(totalAmount)}</div><div class="doc-note">消費税は含みません</div>` : ''}
    <div class="doc-sign">
      <div class="doc-sign-box"><div class="doc-sign-line"></div>確認印</div>
      <div class="doc-sign-box"><div class="doc-sign-line"></div>作成者</div>
    </div>`;

  $('report-modal').classList.remove('open');
  $('print-screen').classList.add('show');
  document.body.classList.add('ps-open');
  window.scrollTo(0, 0);
}

function closePrintScreen() {
  $('print-screen').classList.remove('show');
  document.body.classList.remove('ps-open');
}

// ---------- 設定 ----------
function applySettingsToForm() {
  $('owner-name').value = state.settings.owner;
  $('time-unit').value = String(state.settings.unit);
}

function changeMonth(delta) {
  viewMonth += delta;
  if (viewMonth > 11) { viewMonth = 0; viewYear++; }
  if (viewMonth < 0) { viewMonth = 11; viewYear--; }
  renderAll();
}

// ---------- 画面の操作をつなぐ（CSP でページ内の onclick 等は動かないため、ここでまとめて登録する） ----------
document.querySelectorAll('.nav-btn[data-month]').forEach(btn =>
  btn.addEventListener('click', () => changeMonth(Number(btn.dataset.month))));
$('cal-grid').addEventListener('click', e => {
  const btn = e.target.closest('.cal-day[data-day]');
  if (btn) openDay(Number(btn.dataset.day));
});

$('entry-form').addEventListener('submit', submitEntry);
$('e-project').addEventListener('change', updatePortionVisibility);
$('entry-cancel').addEventListener('click', () => closeModal('day-modal'));
$('day-entries').addEventListener('click', e => {
  const del = e.target.closest('.entry-del');
  if (del) { deleteEntry(del.dataset.id); return; }
  const body = e.target.closest('.entry-body');
  if (body) editEntry(body.dataset.id);
});

$('add-project').addEventListener('click', () => openProject(null));
$('project-list').addEventListener('click', e => {
  const row = e.target.closest('.proj-row');
  if (row) openProject(row.dataset.id);
});
$('project-form').addEventListener('submit', submitProject);
$('p-unit').addEventListener('change', updateUnitFields);
$('p-calc').addEventListener('click', calcUpperLower);
$('project-cancel').addEventListener('click', () => closeModal('project-modal'));
$('project-delete').addEventListener('click', deleteProject);

$('open-report').addEventListener('click', openReport);
$('r-project').addEventListener('change', () => { $('r-to').value = ''; fillReportTo(); });
$('report-cancel').addEventListener('click', () => closeModal('report-modal'));
$('report-create').addEventListener('click', buildReport);
$('ps-back').addEventListener('click', closePrintScreen);
$('ps-print').addEventListener('click', () => window.print());

$('owner-name').addEventListener('input', e => { state.settings.owner = e.target.value; save(); });
$('time-unit').addEventListener('change', e => {
  state.settings.unit = Number(e.target.value);
  save();
  renderAll();
});

$('export-btn').addEventListener('click', exportData);
$('import-btn').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', e => importData(e.target));
$('csv-btn').addEventListener('click', exportCsv);

// シートの外側をタップしたら閉じる・Escape で閉じる
document.querySelectorAll('.modal-overlay').forEach(ov =>
  ov.addEventListener('click', e => { if (e.target === ov) closeModal(ov.id); }));
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = document.querySelector('.modal-overlay.open');
  if (open) closeModal(open.id);
  else if ($('print-screen').classList.contains('show')) closePrintScreen();
});

// ---------- 起動 ----------
load();
applySettingsToForm();
renderAll();

// 通信がないときもページを開けるようにする（sw.js）。使えないブラウザでは何もしない
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

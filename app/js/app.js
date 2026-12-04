// 画面の動き
import * as store from './store.js';
import { verify, STATUS, TAX_TABLES, ROUNDING } from './calc.js';
import RATES, { registeredHealthGrade } from '../data/rates.js';
import { readWithAI, toSlip, describeSend } from './reader.js';
import { normName, parseEmployeeCsv, mergeEmployees, parseCsv } from './importer.js';
import { parsePayrollGrid, mergeDocs, sheetToGrid, applyPayRule, payRuleOf } from './sheet.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const yen = (n) => (typeof n === 'number' ? n.toLocaleString('ja-JP') : '－');
const toInt = (v) => { const s = String(v ?? '').replace(/[,，円\s]/g, ''); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? Math.round(n) : null; };
const toHours = (v) => { const m = String(v ?? '').trim().match(/^(\d+)\s*(?::|時間)\s*(\d+)\s*分?$/); return m ? Number(m[1]) + Number(m[2]) / 60 : toNum(v); };
const toNum = (v) => { const s = String(v ?? '').replace(/[,，\s]/g, ''); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : null; };
const uid = () => Math.random().toString(36).slice(2, 10);
const DB = () => store.db;
const APP_VERSION = '2026-12-04 第11版';

let current = null;   // 確認中の読み取り内容 { kind, payDate, closingDate, employees:[...], warnings:[] }
let lastResults = null;

// ---------- 画面切替 ----------
document.querySelectorAll('nav button[data-view]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
function showView(v) {
  for (const x of ['check', 'master', 'settings']) $(`#view-${x}`).hidden = x !== v;
  document.querySelectorAll('nav button[data-view]').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'master') { renderMaster(); $('#backupReminder').hidden = !store.needsBackup(); }
  if (v === 'settings') renderSettings();
  if (v === 'check') renderClientSelects();
}

function renderClientSelects() {
  const opts = DB().clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const keep1 = $('#clientSel').value, keep2 = $('#mClientSel').value;
  $('#clientSel').innerHTML = opts; $('#mClientSel').innerHTML = opts;
  if (keep1) $('#clientSel').value = keep1;
  if (keep2) $('#mClientSel').value = keep2;
}
const clientById = (id) => DB().clients.find((c) => c.id === id);
const curClient = () => clientById($('#clientSel').value);

function matchEmployee(client, name) {
  const normalized = normName(name);
  const matches = normalized ? client.employees.filter((emp) => normName(emp.name) === normalized) : [];
  if (matches.length === 1) return { employee: matches[0], warning: '' };
  if (matches.length > 1) return {
    employee: null,
    warning: '氏名が一致する従業員が複数います。対象の従業員を特定できないため要確認です。',
  };
  return { employee: null, warning: '従業員マスタに未登録の名前です。「顧問先・従業員」で登録すると検算できる項目が増えます。' };
}

// ---------- ① 取り込み ----------
$('#aiBtn').addEventListener('click', async () => {
  const files = [...$('#files').files];
  if (!files.length) { $('#readMsg').textContent = '先に給与資料を選んでください。'; return; }
  // Excel・CSVだけなら、AIを使わずにこの端末の中で読み取る（無料・外部送信なし）
  if (files.every(isSheetFile)) {
    try {
      const doc = await readSheetsLocally(files);
      if (doc) {
        current = applyPayRule(doc, payRuleOf(curClient())); current.source = 'local';
        $('#readMsg').textContent = `読み取り完了：${doc.employees.length}名分（この端末内で読み取りました）。内容を資料と見比べてください。`;
        renderConfirm();
        return;
      }
      if (!DB().settings.apiKey) { $('#readMsg').textContent = 'このExcel／CSVからは給与一覧表を読み取れませんでした（項目名が見つかりません）。「手入力で始める」を使ってください。'; return; }
      $('#readMsg').textContent = 'この端末では読み取れなかったので、AIで読み取ります。';
    } catch (err) {
      $('#readMsg').textContent = `ファイルを開けませんでした：${err.message}`;
      return;
    }
  }
  if (!DB().settings.apiKey) { $('#readMsg').textContent = '写真・PDFの読み取りにはAIのAPIキー（有料）が必要です。「手入力で始める」を使うか、給与ソフトのExcel／CSVをもらってください。'; return; }
  // 外部送信の事前承認
  $('#consentFiles').textContent = `顧問先: ${curClient().name}\n${describeSend(files)}`;
  $('#consentChk').checked = false; $('#consentOk').disabled = true;
  $('#consent').showModal();
  const ok = await new Promise((r) => $('#consent').addEventListener('close', () => r($('#consent').returnValue === 'ok'), { once: true }));
  if (!ok) { $('#readMsg').textContent = '送信をやめました。'; return; }
  $('#aiBtn').disabled = true;
  $('#readMsg').textContent = 'AIが読み取り中です（30秒～2分ほどかかります）…';
  try {
    const doc = await readWithAI({ apiKey: DB().settings.apiKey, model: DB().settings.model, files, clientName: curClient().name });
    current = applyPayRule(doc, payRuleOf(curClient()));
    $('#readMsg').textContent = `読み取り完了：${doc.employees.length}名分。内容を確認してください。`;
    renderConfirm();
  } catch (err) {
    $('#readMsg').textContent = err.message;
  } finally { $('#aiBtn').disabled = false; }
});
const isSheetFile = (f) => /\.(xlsx|xlsm|xls|csv|txt)$/i.test(f.name || '');
async function readSheetsLocally(files) {
  const docs = [];
  for (const f of files) {
    if (/\.(csv|txt)$/i.test(f.name)) {
      const buf = await f.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('�')) text = new TextDecoder('shift_jis').decode(buf);
      docs.push(parsePayrollGrid(parseCsv(text), f.name));
    } else {
      const wb = window.XLSX.read(await f.arrayBuffer(), { type: 'array', cellDates: true });
      for (const n of wb.SheetNames) docs.push(parsePayrollGrid(sheetToGrid(window.XLSX, wb.Sheets[n]), n));
    }
  }
  return mergeDocs(docs);
}
$('#consentChk').addEventListener('change', (e) => { $('#consentOk').disabled = !e.target.checked; });

$('#manualBtn').addEventListener('click', () => {
  const c = curClient();
  current = {
    kind: 'salary', payDate: null, closingDate: null, warnings: [],
    employees: (c.employees.length ? c.employees : [{ name: '' }]).map((emp) => blankEmp(emp)),
  };
  renderConfirm();
});

function blankEmp(emp = {}) {
  const earnings = [];
  if (emp.payType === 'hourly') earnings.push({ name: '基本給', amount: null, type: 'basic' });
  else earnings.push({ name: '基本給', amount: emp.baseSalary ?? null, type: 'basic' });
  for (const a of emp.fixedAllowances || []) earnings.push({ name: a.name, amount: a.amount, type: 'allowance' });
  return { name: emp.name || '', hours: null, hourlyWage: emp.hourlyWage ?? null, earnings, grossTotal: null, health: null, care: null, support: null, pension: null, employment: null, incomeTax: null, residentTax: null, otherDeductions: [], deductionTotal: null, netPay: null };
}

// ---------- ② 確認画面 ----------
const DED = [['health', '健康保険'], ['care', '介護保険（別欄の場合）'], ['support', '子ども・子育て支援金'], ['pension', '厚生年金'], ['employment', '雇用保険'], ['incomeTax', '源泉所得税'], ['residentTax', '住民税']];
const TYPES = [['basic', '基本給'], ['allowance', '手当'], ['overtime', '残業'], ['commute', '通勤手当(非課税)'], ['bonus', '賞与'], ['other', 'その他']];

function renderConfirm() {
  $('#step2').hidden = false; $('#step3').hidden = true;
  $('#kind').value = current.kind || 'salary';
  $('#payDate').value = current.payDate || '';
  $('#closingDate').value = current.closingDate || '';
  $('#warnings').innerHTML = (current.warnings || []).map((w) => `<div class="warn">${current.source === 'local' ? '読み取りの注意' : 'AIからの注意'}：${esc(w)}</div>`).join('');
  const c = curClient();
  $('#empCards').innerHTML = current.employees.map((e, i) => {
    const { employee: m, warning } = matchEmployee(c, e.name);
    const hist = m ? prevSalary(c, m, current.payDate) : null;
    return `<details class="emp" data-i="${i}" ${e.open ? 'open' : ''}>
      <summary>${empSummary(e, warning)}</summary>
      <h3><input class="e-name" value="${esc(e.name)}" placeholder="従業員名"><button class="del-emp" type="button">削除</button></h3>
      <div class="warn match-warning" ${warning ? '' : 'hidden'}>${esc(warning)}</div>
      <div class="grid3">
        <label>勤務時間（時給者。135:38 のように時間:分でも可）<input class="e-hours" value="${e.hours ?? ''}"></label>
        <label>時給<input class="e-wage" inputmode="numeric" value="${e.hourlyWage ?? ''}"></label>
      </div>
      <table><thead><tr><th>支給項目</th><th>区分</th><th class="num">金額</th><th></th></tr></thead><tbody class="earn">
      ${(e.earnings || []).map((x) => earnRow(x)).join('')}
      </tbody></table>
      <button type="button" class="add-earn">＋ 支給項目</button>
      <div class="grid3">
        <label>総支給額<input class="e-grossTotal" inputmode="numeric" value="${e.grossTotal ?? ''}"></label>
        ${DED.map(([k, l]) => `<label>${l}<input class="e-${k}" inputmode="numeric" value="${e[k] ?? ''}"></label>`).join('')}
      </div>
      <table><thead><tr><th>その他の控除</th><th class="num">金額</th><th></th></tr></thead><tbody class="oth">
      ${(e.otherDeductions || []).map((x) => othRow(x)).join('')}
      </tbody></table>
      <button type="button" class="add-oth">＋ その他の控除</button>
      <div class="grid3">
        <label>控除合計<input class="e-deductionTotal" inputmode="numeric" value="${e.deductionTotal ?? ''}"></label>
        <label>差引支給額<input class="e-netPay" inputmode="numeric" value="${e.netPay ?? ''}"></label>
      </div>
      <div class="bonus-only grid3" ${current.kind === 'bonus' ? '' : 'hidden'}>
        <label>前月の社保控除後の給与額<input class="e-prev" inputmode="numeric" value="${e.prev ?? hist?.afterSI ?? ''}" placeholder="前月の検算結果から自動"></label>
        <label class="check"><input type="checkbox" class="e-prevNone" ${e.prevNone ? 'checked' : ''}>前月の給与支払なし</label>
        <label>今年度の賞与累計（標準賞与額）<input class="e-ytd" inputmode="numeric" value="${e.ytd ?? ''}"></label>
      </div>
    </details>`;
  }).join('');
  $('#step2').scrollIntoView({ behavior: 'smooth' });
}
// 折りたたんだときに見える1行（氏名・総支給・控除合計・差引支給）
function empSummary(e, warning) {
  const y = (v) => (v === null || v === undefined || v === '' ? '—' : `${yen(v)}円`);
  return `<b class="s-name">${esc(e.name || '（名前なし）')}</b>${warning ? '<span class="err">社員照合・要確認</span>' : ''}<span class="muted">総支給 ${y(e.grossTotal)}／控除 ${y(e.deductionTotal)}／差引 ${y(e.netPay)}</span>`;
}
$('#empCards').addEventListener('change', (ev) => {
  const card = ev.target.closest('.emp'); if (!card) return;
  const v = (cls) => toInt(card.querySelector(cls).value);
  const e = { name: card.querySelector('.e-name').value.trim(), grossTotal: v('.e-grossTotal'), deductionTotal: v('.e-deductionTotal'), netPay: v('.e-netPay') };
  const { warning } = matchEmployee(curClient(), e.name);
  card.querySelector('summary').innerHTML = empSummary(e, warning);
  const message = card.querySelector('.match-warning');
  message.textContent = warning;
  message.hidden = !warning;
});
$('#openAllBtn').addEventListener('click', () => {
  const cards = [...document.querySelectorAll('#empCards .emp')];
  const open = !cards.every((d) => d.open);
  cards.forEach((d) => { d.open = open; });
  $('#openAllBtn').textContent = open ? 'すべて閉じる' : 'すべて開く';
});
const earnRow = (x) => `<tr><td><input class="x-name" value="${esc(x.name)}"></td><td><select class="x-type">${TYPES.map(([v, l]) => `<option value="${v}" ${x.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td><td><input class="x-amount" inputmode="numeric" value="${x.amount ?? ''}"></td><td><button type="button" class="del-row">×</button></td></tr>`;
const othRow = (x) => `<tr><td><input class="x-name" value="${esc(x.name)}"></td><td><input class="x-amount" inputmode="numeric" value="${x.amount ?? ''}"></td><td><button type="button" class="del-row">×</button></td></tr>`;

$('#empCards').addEventListener('click', (e) => {
  const t = e.target;
  if (t.classList.contains('del-row')) t.closest('tr').remove();
  if (t.classList.contains('add-earn')) t.previousElementSibling.querySelector('tbody').insertAdjacentHTML('beforeend', earnRow({ name: '', amount: null, type: 'allowance' }));
  if (t.classList.contains('add-oth')) t.previousElementSibling.querySelector('tbody').insertAdjacentHTML('beforeend', othRow({ name: '', amount: null }));
  if (t.classList.contains('del-emp')) { collectConfirm(); current.employees.splice(Number(t.closest('.emp').dataset.i), 1); renderConfirm(); }
});
$('#addEmpBtn').addEventListener('click', () => { collectConfirm(); current.employees.push({ ...blankEmp(), open: true }); renderConfirm(); });
$('#kind').addEventListener('change', () => document.querySelectorAll('.bonus-only').forEach((x) => { x.hidden = $('#kind').value !== 'bonus'; }));

// 確認画面の入力内容を current に戻す
function collectConfirm() {
  current.kind = $('#kind').value;
  current.payDate = $('#payDate').value || null;
  current.closingDate = $('#closingDate').value || null;
  current.employees = [...document.querySelectorAll('#empCards .emp')].map((card) => {
    const v = (cls) => card.querySelector(cls)?.value;
    const e = {
      name: v('.e-name').trim(), hours: toHours(v('.e-hours')), hourlyWage: toInt(v('.e-wage')),
      earnings: [...card.querySelectorAll('.earn tr')].map((tr) => ({ name: tr.querySelector('.x-name').value.trim(), type: tr.querySelector('.x-type').value, amount: toInt(tr.querySelector('.x-amount').value) })).filter((x) => x.name || x.amount !== null),
      otherDeductions: [...card.querySelectorAll('.oth tr')].map((tr) => ({ name: tr.querySelector('.x-name').value.trim(), amount: toInt(tr.querySelector('.x-amount').value) })).filter((x) => x.amount !== null),
      grossTotal: toInt(v('.e-grossTotal')), deductionTotal: toInt(v('.e-deductionTotal')), netPay: toInt(v('.e-netPay')),
      prev: toInt(v('.e-prev')), prevNone: card.querySelector('.e-prevNone')?.checked, ytd: toInt(v('.e-ytd')), open: card.open,
    };
    for (const [k] of DED) e[k] = toInt(v(`.e-${k}`));
    return e;
  });
}

// 前月（賞与の場合）の給与の検算結果を履歴から探す
function prevSalary(client, emp, payDate) {
  if (!payDate) return null;
  const before = DB().history.filter((h) => h.clientId === client.id && normName(h.name) === normName(emp.name) && h.kind === 'salary' && h.payDate < payDate);
  before.sort((a, b) => (a.payDate < b.payDate ? 1 : -1));
  const h = before[0];
  if (!h) return null;
  const d = (new Date(payDate) - new Date(h.payDate)) / 86400000;
  return d <= 45 ? h : null;
}

// ---------- ③ 検算 ----------
$('#verifyBtn').addEventListener('click', () => {
  collectConfirm();
  store.refresh();
  const c = curClient();
  if (!c) {
    $('#warnings').textContent = '顧問先が見つかりません。顧問先の登録と選択を確認してください。';
    $('#step3').hidden = true;
    return;
  }
  const doc = { kind: current.kind, payDate: current.payDate, closingDate: current.closingDate };
  lastResults = current.employees.map((e) => {
    const { employee: m, warning } = matchEmployee(c, e.name);
    const master = m || { name: e.name };
    const slip = toSlip(doc, e);
    const r = verify(c, master, slip, { prevMonthAfterSI: e.prev ?? undefined, prevMonthNone: !!e.prevNone, bonusYTD: e.ytd ?? undefined });
    if (!m) {
      // 未登録者は加入状況などが分からないので、推測で「要修正」にせず「要確認」にする（総支給額の足し算ミスだけは要修正）
      r.notes.unshift(warning);
      for (const ck of r.checks) if (ck.status === 'fix' && ck.key !== 'gross') { ck.status = 'check'; ck.basis = `（従業員を特定できないため参考値）${ck.basis}`; }
      r.status = r.checks.some((k) => k.status === 'fix') ? 'fix' : 'check';
      r.statusLabel = STATUS[r.status];
    }
    return { name: e.name, result: r };
  });
  renderResults();
});

function renderResults() {
  const c = curClient();
  $('#step3').hidden = false;
  const count = (s) => lastResults.filter((x) => x.result.status === s).length;
  let html = `<p>${esc(c.name)}／${current.kind === 'bonus' ? '賞与' : '給与'}／支給日 ${esc(current.payDate || '不明')}：
    <span class="badge b-ok">正常 ${count('ok')}</span> <span class="badge b-fix">要修正 ${count('fix')}</span> <span class="badge b-check">要確認 ${count('check')}</span></p>`;
  for (const { name, result } of lastResults) {
    html += `<div class="emp"><h3>${esc(name || '（名前なし）')} <span class="badge b-${result.status}">${result.statusLabel}</span></h3>`;
    for (const n of result.notes) html += `<div class="warn">${esc(n)}</div>`;
    html += `<table><thead><tr><th>項目</th><th>判定</th><th class="num">資料</th><th class="num">正しい額</th><th class="num">差額</th></tr></thead><tbody>`;
    for (const ck of result.checks) {
      html += `<tr class="${ck.status} main"><td>${esc(ck.label)}</td><td><span class="badge b-${ck.status}">${STATUS[ck.status]}</span></td>
        <td class="num">${yen(ck.actual)}</td><td class="num">${yen(ck.expected)}</td><td class="num">${ck.diff ? (ck.diff > 0 ? '+' : '') + yen(ck.diff) : ''}</td></tr>
        <tr class="${ck.status}"><td colspan="5" class="basis">${ck.internal ? '<b>【当事務所で登録が必要】</b>' : ''}${ck.status === 'ok' ? `<details><summary>計算根拠</summary>${esc(ck.basis)}</details>` : `計算根拠：${esc(ck.basis)}`}</td></tr>`;
    }
    html += '</tbody></table></div>';
  }
  $('#results').innerHTML = html;
  $('#lineText').value = lineText(c);
  $('#saveMsg').textContent = '';
  // 次回（賞与検算など）のために履歴に残す
  for (const { name, result } of lastResults) {
    DB().history = DB().history.filter((h) => !(h.clientId === c.id && normName(h.name) === normName(name) && h.payDate === current.payDate && h.kind === current.kind));
    DB().history.push({ clientId: c.id, name, payDate: current.payDate, kind: current.kind, status: result.status, afterSI: result.expected.afterSI ?? null, at: new Date().toISOString() });
  }
  DB().history = DB().history.slice(-2000);
  store.save();
  $('#step3').scrollIntoView({ behavior: 'smooth' });
}

function lineText(c) {
  const date = current.payDate ? current.payDate.replace(/^(\d+)-(\d+)-(\d+)$/, (_, y, m, d) => `${Number(m)}月${Number(d)}日`) : '';
  const kind = current.kind === 'bonus' ? '賞与' : '給与';
  const fixes = lastResults.filter((x) => x.result.status === 'fix');
  const checks = lastResults.filter((x) => x.result.status === 'check');
  const oks = lastResults.filter((x) => x.result.status === 'ok');
  let t = `${c.name} ご担当者様\n\nお疲れさまです。${date}支給分の${kind}計算を確認しました。\n`;
  if (!fixes.length && !checks.length) {
    t += `\n全${oks.length}名分、計算に誤りはありませんでした。このままお支払いいただいて問題ございません。\n`;
  }
  if (fixes.length) {
    t += `\n【修正をお願いしたい点】\n`;
    for (const { name, result } of fixes) {
      t += `■ ${name}様\n`;
      for (const ck of result.checks.filter((k) => k.status === 'fix')) {
        t += `・${ck.label}：${yen(ck.actual)}円 → ${yen(ck.expected)}円（差額 ${ck.diff > 0 ? '+' : ''}${yen(ck.diff)}円）\n`;
      }
    }
  }
  // 顧問先に聞くこと（当事務所の登録不足による要確認は返信に載せない）
  const ask = (r) => r.checks.filter((k) => k.status === 'check' && !k.internal);
  const askList = [...fixes, ...checks].filter((x) => ask(x.result).length);
  if (askList.length) {
    t += `\n【ご確認をお願いしたい点】\n`;
    for (const { name, result } of askList) {
      t += `■ ${name}様\n`;
      for (const ck of ask(result)) t += `・${ck.label}：${ckQuestion(ck)}\n`;
    }
  }
  const pending = checks.filter((x) => !ask(x.result).length);
  if (pending.length) t += `\n${pending.map((x) => x.name + '様').join('、')}は、当事務所で登録情報を確認のうえ、あらためてご連絡します。\n`;
  if ((fixes.length || checks.length) && oks.length) t += `\n上記以外の方（${oks.map((x) => x.name + '様').join('、')}）は問題ありませんでした。\n`;
  t += `\nご不明な点があればお知らせください。よろしくお願いいたします。`;
  return t;
}
function ckQuestion(ck) {
  if (ck.roundingAlt) return `資料 ${yen(ck.actual)}円／法定の端数処理（50銭以下切捨て・50銭超切上げ）では ${yen(ck.expected)}円です。${ck.altMode}で処理する取り決めがあれば問題ありませんので、念のためご確認ください。`;
  if (ck.expected === null) return ck.basis;
  return `資料 ${yen(ck.actual)}円／当方計算 ${yen(ck.expected)}円。${ck.basis}`;
}

$('#copyBtn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#lineText').value); $('#saveMsg').textContent = 'コピーしました。LINEに貼り付けてください。'; }
  catch { $('#lineText').select(); document.execCommand('copy'); $('#saveMsg').textContent = 'コピーしました。'; }
});

// 検算結果をCSVにしてGoogle Driveへ保存（iPhone：共有→Google Drive／Windows：保存先にGoogle Driveフォルダを選択）
$('#saveBtn').addEventListener('click', async () => {
  const c = curClient();
  const rows = [['顧問先', '支給日', '種類', '従業員', '総合判定', '項目', '判定', '資料の金額', '正しい金額', '差額', '計算根拠']];
  for (const { name, result } of lastResults) for (const ck of result.checks) rows.push([c.name, current.payDate, current.kind === 'bonus' ? '賞与' : '給与', name, result.statusLabel, ck.label, STATUS[ck.status], ck.actual ?? '', ck.expected ?? '', ck.diff ?? '', ck.basis]);
  const csv = '﻿' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n') + '\r\n\r\n"LINE返信文"\r\n"' + $('#lineText').value.replace(/"/g, '""') + '"';
  const fname = `検算結果_${c.name}_${current.payDate || '日付不明'}_${current.kind === 'bonus' ? '賞与' : '給与'}.csv`;
  await saveFile(fname, csv, 'text/csv');
});

async function saveFile(fname, text, type) {
  const file = new File([text], fname, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Android/.test(navigator.userAgent)) {
    try { await navigator.share({ files: [file], title: fname }); $('#saveMsg').textContent = '共有メニューから「Drive」または「ファイルに保存→Google Drive」を選んでください。'; return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = fname; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  $('#saveMsg').textContent = `「${fname}」をダウンロードしました。Google Driveフォルダへ移動（または保存先に指定）してください。`;
}

// ---------- 顧問先・従業員 ----------
const PREFS = Object.keys(RATES.kyokai);
function renderMaster() {
  renderClientSelects();
  const c = clientById($('#mClientSel').value) || DB().clients[0];
  if (!c) return;
  $('#mClientSel').value = c.id;
  $('#clientForm').innerHTML = `
    <label>顧問先名<input name="name" value="${esc(c.name)}" required></label>
    <label>都道府県（協会けんぽ支部）<select name="prefecture">${PREFS.map((p) => `<option ${p === c.prefecture ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
    <label>健康保険<select name="kenpo"><option value="kyokai" ${c.kenpo === 'kyokai' ? 'selected' : ''}>協会けんぽ（登録した等級から保険料額表で検算）</option><option value="fixed" ${c.kenpo === 'fixed' ? 'selected' : ''}>国保組合等（定額・従業員ごとに登録）</option></select></label>
    <label>締め日<select name="closeDay">${['末日', ...Array.from({ length: 28 }, (_, i) => String(i + 1))].map((d) => `<option value="${d}" ${d === payRuleOf(c).closeDay ? 'selected' : ''}>${d === '末日' ? '末日' : `${d}日`}締め</option>`).join('')}</select></label>
    <label>支給日<span class="row"><select name="payMonth">${['翌月', '当月'].map((m) => `<option ${m === payRuleOf(c).payMonth ? 'selected' : ''}>${m}</option>`).join('')}</select><select name="payDay">${[...Array.from({ length: 31 }, (_, i) => String(i + 1)), '末日'].map((d) => `<option value="${d}" ${d === payRuleOf(c).payDay ? 'selected' : ''}>${d === '末日' ? '末日' : `${d}日`}支給</option>`).join('')}</select></span></label>
    <p class="muted full">資料に支給日がなく「11月分」などの記載だけのときは、この締め日・支給日から支給日を入れます（確認画面で直せます）。</p>
    <label>社会保険料の徴収<select name="shahoTiming"><option ${c.shahoTiming === '翌月' ? 'selected' : ''}>翌月</option><option ${c.shahoTiming === '当月' ? 'selected' : ''}>当月</option></select></label>
    <label>雇用保険の事業区分<select name="koyoType">${Object.keys(RATES.koyo).map((k) => `<option ${k === c.koyoType ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <label>社会保険の端数処理（本人負担分）<select name="shahoRounding">${ROUNDING.map((m) => `<option ${m === (c.shahoRounding || '法定') ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <label>雇用保険の端数処理（本人負担分）<select name="koyoRounding">${ROUNDING.map((m) => `<option ${m === (c.koyoRounding || '法定') ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
    <p class="muted full">端数処理の「法定」は、給与から控除する場合の原則（50銭以下切捨て・50銭超切上げ）です。会社と従業員の特約・慣習で四捨五入や切捨てにしている場合は合わせてください。</p>
    <label class="full">メモ<textarea name="memo" rows="2">${esc(c.memo)}</textarea></label>
    <div class="row full"><button class="primary" type="submit">顧問先を保存</button><button type="button" id="delClientBtn">この顧問先を削除</button></div>`;
  $('#empList').innerHTML = c.employees.length ? c.employees.map((e) => {
    const grade = registeredHealthGrade(e.standardMonthly);
    return `<div class="list-item"><span>${esc(e.name)}　<span class="muted">${e.payType === 'hourly' ? `時給${yen(e.hourlyWage)}円` : `月給${yen(e.baseSalary)}円`}／${grade ? `健保${grade.number}等級（${yen(grade.amount)}円）` : '等級未登録'}／${e.taxColumn || '甲乙未設定'}${e.taxColumn === '甲' ? `・扶養${e.dependents ?? '?'}人` : ''}${missingOf(e).length ? `<br><span class="err">未登録：${missingOf(e).join('・')}</span>` : ''}</span></span><button data-id="${e.id}" class="edit-emp">編集</button></div>`;
  }).join('') : '<p class="muted">まだ登録がありません。</p>';
  $('#empForm').hidden = true;
}
$('#mClientSel').addEventListener('change', renderMaster);

// 検算に必要なのに未登録の項目
function missingOf(e) {
  const m = [];
  if (!e.birthDate) m.push('生年月日');
  if (e.shaho === null || e.shaho === undefined) m.push('社会保険の加入');
  if (e.shaho && !registeredHealthGrade(e.standardMonthly)) m.push('健康保険の等級');
  if (e.koyo === null || e.koyo === undefined) m.push('雇用保険の加入');
  if (!e.taxColumn) m.push('甲欄・乙欄');
  if (e.taxColumn === '甲' && (e.dependents === null || e.dependents === undefined)) m.push('扶養人数');
  if (e.residentTaxOther === null || e.residentTaxOther === undefined) m.push('住民税');
  return m;
}

// 給与ソフトの「社員情報一覧表」CSVを取り込む
$('#empCsv').addEventListener('change', async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  const buf = await f.arrayBuffer();
  let text = new TextDecoder('utf-8').decode(buf);
  if (text.includes('\uFFFD')) text = new TextDecoder('shift_jis').decode(buf);
  try {
    const { employees, warnings } = parseEmployeeCsv(text);
    const c = clientById($('#mClientSel').value);
    const r = mergeEmployees(c.employees, employees, uid);
    await store.save();
    renderMaster();
    $('#importMsg').innerHTML = `<p>${r.added}名を追加、${r.updated}名を更新しました。健康保険の等級・社会保険／雇用保険の加入・住民税は各従業員の「編集」で入力してください。</p>`
      + warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('');
  } catch (err) { $('#importMsg').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  ev.target.value = '';
});
$('#newClientBtn').addEventListener('click', async () => {
  const name = prompt('顧問先名'); if (!name) return;
  const c = { id: uid(), name, prefecture: '北海道', kenpo: 'kyokai', shahoTiming: '翌月', koyoType: '一般', closeDay: '末日', payMonth: '翌月', payDay: '25', memo: '', employees: [] };
  DB().clients.push(c); await store.save(); renderClientSelects(); $('#mClientSel').value = c.id; renderMaster();
});
$('#clientForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = clientById($('#mClientSel').value);
  Object.assign(c, Object.fromEntries(new FormData(e.target)));
  await store.save(); renderMaster(); alert('保存しました');
});
$('#clientForm').addEventListener('click', async (e) => {
  if (e.target.id !== 'delClientBtn') return;
  const c = clientById($('#mClientSel').value);
  if (!confirm(`「${c.name}」と従業員データを削除します。元に戻せません。よろしいですか？`)) return;
  DB().clients = DB().clients.filter((x) => x !== c); await store.save(); renderMaster();
});

$('#newEmpBtn').addEventListener('click', () => editEmp(null));
$('#empList').addEventListener('click', (e) => { if (e.target.classList.contains('edit-emp')) editEmp(e.target.dataset.id); });

const tri = (v) => `<option value="" ${v === null || v === undefined ? 'selected' : ''}>未登録</option><option value="1" ${v === true ? 'selected' : ''}>加入</option><option value="0" ${v === false ? 'selected' : ''}>未加入</option>`;
const triVal = (v) => (v === '1' ? true : v === '0' ? false : null);
function editEmp(id) {
  const c = clientById($('#mClientSel').value);
  const e = c.employees.find((x) => x.id === id) || { id: uid(), payType: 'monthly', shaho: null, koyo: null, taxColumn: '甲', fixedAllowances: [] };
  const grade = registeredHealthGrade(e.standardMonthly);
  const f = $('#empForm');
  f.dataset.id = e.id;
  f.hidden = false;
  const v = (x) => (x ?? '');
  f.innerHTML = `
    <h3 class="full">${id ? '従業員を編集' : '従業員を追加'}</h3>
    <label>氏名<input name="name" value="${esc(e.name)}" required></label>
    <label>生年月日<input type="date" name="birthDate" value="${v(e.birthDate)}"></label>
    <label>給与形態<select name="payType"><option value="monthly" ${e.payType === 'monthly' ? 'selected' : ''}>月給</option><option value="hourly" ${e.payType === 'hourly' ? 'selected' : ''}>時給</option></select></label>
    <label>基本給（月給）<input name="baseSalary" inputmode="numeric" value="${v(e.baseSalary)}"></label>
    <label>時給<input name="hourlyWage" inputmode="numeric" value="${v(e.hourlyWage)}"></label>
    <label class="full">毎月決まった手当（1行に「名前:金額」）<textarea name="fixedAllowances" rows="2" placeholder="資格手当:10000">${esc((e.fixedAllowances || []).map((a) => `${a.name}:${a.amount}`).join('\n'))}</textarea></label>
    <label>社会保険（健保・厚年）<select name="shaho">${tri(e.shaho)}</select></label>
    <label>健康保険の等級（標準報酬月額）<select name="standardMonthly"><option value="">未登録</option>${RATES.healthGrades.map((g, i) => `<option value="${g}" ${g === grade?.amount ? 'selected' : ''}>${i + 1}等級　${yen(g)}円</option>`).join('')}</select></label>
    <p class="full muted">協会けんぽの給与保険料は、この等級と顧問先の都道府県・保険料の対象月から保険料額表を検索して検算します。介護保険の対象は生年月日で判定します。厚生年金も登録した標準報酬月額をもとに上下限を適用して検算します。等級が未登録の場合は「等級未登録・要確認」と表示します。</p>
    <label>健康保険料（国保組合等の定額の場合のみ）<input name="healthFixed" inputmode="numeric" value="${v(e.healthFixed)}"></label>
    <label>雇用保険<select name="koyo">${tri(e.koyo)}</select></label>
    <label>源泉 甲欄・乙欄<select name="taxColumn"><option value="">未設定</option><option ${e.taxColumn === '甲' ? 'selected' : ''}>甲</option><option ${e.taxColumn === '乙' ? 'selected' : ''}>乙</option></select></label>
    <label>扶養親族等の数（甲欄）<input name="dependents" type="number" min="0" value="${v(e.dependents)}"></label>
    <label>住民税 6月分<input name="residentTaxJune" inputmode="numeric" value="${v(e.residentTaxJune)}"></label>
    <label>住民税 7月以降の月額<input name="residentTaxOther" inputmode="numeric" value="${v(e.residentTaxOther)}"></label>
    <label class="full">メモ<textarea name="memo" rows="2">${esc(e.memo)}</textarea></label>
    <div class="row full"><button class="primary" type="submit">従業員を保存</button><button type="button" id="cancelEmp">閉じる</button>${id ? '<button type="button" id="delEmp">削除</button>' : ''}</div>`;
  f.scrollIntoView({ behavior: 'smooth' });
}

$('#empForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const c = clientById($('#mClientSel').value);
  const fd = new FormData(ev.target);
  const g = (k) => fd.get(k);
  const e = {
    id: ev.target.dataset.id, name: g('name').trim(), birthDate: g('birthDate') || null, payType: g('payType'),
    baseSalary: toInt(g('baseSalary')), hourlyWage: toInt(g('hourlyWage')),
    fixedAllowances: String(g('fixedAllowances') || '').split('\n').map((l) => l.split(/[:：]/)).filter((p) => p.length === 2 && p[0].trim()).map(([n, a]) => ({ name: n.trim(), amount: toInt(a) })).filter((a) => a.amount !== null),
    shaho: triVal(g('shaho')), standardMonthly: toInt(g('standardMonthly')), healthFixed: toInt(g('healthFixed')),
    koyo: triVal(g('koyo')), taxColumn: g('taxColumn') || null, dependents: toInt(g('dependents')),
    residentTaxJune: toInt(g('residentTaxJune')), residentTaxOther: toInt(g('residentTaxOther')), memo: g('memo'),
  };
  const i = c.employees.findIndex((x) => x.id === e.id);
  if (i >= 0) c.employees[i] = e; else c.employees.push(e);
  await store.save(); renderMaster();
});
// 等級を選んだら、社会保険が「未登録」なら「加入」にする
$('#empForm').addEventListener('change', (ev) => {
  if (ev.target.name === 'standardMonthly' && ev.target.value && ev.target.form.shaho.value === '') ev.target.form.shaho.value = '1';
});
$('#empForm').addEventListener('click', async (ev) => {
  if (ev.target.id === 'cancelEmp') $('#empForm').hidden = true;
  if (ev.target.id === 'delEmp') {
    const c = clientById($('#mClientSel').value);
    if (!confirm('この従業員を削除します。よろしいですか？')) return;
    c.employees = c.employees.filter((x) => x.id !== $('#empForm').dataset.id); await store.save(); renderMaster();
  }
});

// ---------- 設定 ----------
function renderSettings() {
  $('#appVersion').textContent = APP_VERSION;
  const lb = DB().settings.lastBackupAt;
  $('#backupBtn').title = lb ? `最後のバックアップ：${new Date(lb).toLocaleString('ja-JP')}` : '';
  $('#apiKey').value = DB().settings.apiKey || '';
  $('#model').value = DB().settings.model || '';
  const lines = [];
  lines.push(`源泉徴収税額表：${Object.keys(TAX_TABLES).map((y) => `${y}年分（令和${y - 2018}年）`).join('、')}`);
  for (const [p, list] of Object.entries(RATES.kyokai)) { const r = list.at(-1); lines.push(`協会けんぽ ${p}：健康保険 ${r.health / 1000}%・介護 ${r.care / 1000}%（${r.from}分～）`); }
  lines.push(`子ども・子育て支援金：${RATES.support.at(-1).rate / 1000}%（${RATES.support.at(-1).from}分～）`);
  lines.push(`厚生年金：${RATES.pension.at(-1).rate / 1000}%`);
  for (const [k, list] of Object.entries(RATES.koyo)) lines.push(`雇用保険（${k}）本人負担：${list.at(-1).rate / 1000}%（${list.at(-1).from}～）`);
  $('#rateInfo').innerHTML = lines.map(esc).join('<br>');
}
$('#saveApiBtn').addEventListener('click', async () => {
  DB().settings.apiKey = $('#apiKey').value.trim();
  DB().settings.model = $('#model').value.trim() || 'claude-opus-5-5';
  await store.save(); $('#settingsMsg').textContent = 'AI設定を保存しました。';
});
$('#backupBtn').addEventListener('click', async () => {
  const d = new Date().toISOString().slice(0, 10);
  await saveFile(`給与検算バックアップ_${d}.kyuuyo`, store.exportBackup(), 'application/json');
  $('#settingsMsg').textContent = $('#saveMsg').textContent;
});
$('#importFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  if (!confirm('今の登録内容をバックアップの内容で置き換えます。よろしいですか？')) return;
  try { await store.importBackup(await f.text()); renderSettings(); renderClientSelects(); document.querySelector('#restoreHint')?.remove(); $('#settingsMsg').textContent = '読み込みました。'; }
  catch { $('#settingsMsg').textContent = '読み込めませんでした（バックアップファイルではありません）。'; }
});

$('#updateBtn').addEventListener('click', async () => {
  $('#settingsMsg').textContent = '最新版を確認しています…';
  try { const reg = await navigator.serviceWorker?.getRegistration(); await reg?.update(); } catch { /* オフラインなど */ }
  location.reload();
});

// ---------- 起動 ----------
const hadData = store.load();
showView('check');
// 登録データがない時（初めて・アイコンを入れ直した時など）は、バックアップからの復元を案内
if (!hadData) {
  document.querySelector('main').insertAdjacentHTML('afterbegin',
    '<div class="warn" id="restoreHint">この端末には登録データがありません。以前にバックアップを保存していれば、<button type="button" id="goRestore">バックアップから戻す</button>で元に戻せます。初めて使う場合はそのまま始めてください。</div>');
  $('#goRestore').addEventListener('click', () => { $('#restoreHint').remove(); showView('settings'); $('#importFile').click(); });
}
// 登録データがブラウザに勝手に消されないようにお願いする
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
// iPhoneのSafariで開いている時は、ホーム画面への追加を案内（Safariとホーム画面のアプリはデータが別々のため）
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
if (isIOS && !standalone) {
  document.querySelector('main').insertAdjacentHTML('afterbegin',
    '<div class="warn">iPhoneでは、下の共有ボタン →「ホーム画面に追加」をして、<b>ホーム画面の「給与検算」から開いてください</b>。Safariで開いた時とホーム画面から開いた時では、登録データが別々に保存されます。</div>');
}
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
  // 新しい版に切り替わったら1回だけ読み直す（登録データはそのまま）
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
}

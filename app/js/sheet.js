// 給与一覧表（Excel／CSV）を、AIを使わずに端末内で読み取る
// ・項目名（基本給・健康保険・差引支給額…）を手がかりに表を読みます
// ・従業員が「列」に並ぶ表（項目が縦）も、「行」に並ぶ表（項目が横）も読めます
// ・分からない項目は推測せず、確認画面で見られるよう注意（warnings）に書きます

const clean = (s) => String(s ?? '').normalize('NFKC').replace(/[\s・･()（）［］\[\]【】]/g, '');

// 項目名 → 読み取り先。上から順に判定します
const RULES = [
  [/カナ|フリガナ|ふりがな/, 'skip'],
  [/^(氏名|名前|社員名|従業員名|社員氏名|従業員氏名)$/, 'name'],
  [/(時間外|残業|深夜|休日|休出).*(単価|時間|時数)|単価.*(時間外|残業)/, 'skip'],
  [/端数調整/, 'adjust'],
  [/^分$|^勤務分$|^分数$/, 'minutes'],
  [/社員(No|番号|コード)|コード|部門|所属|課税|社保合計|社会保険計|社会保険料計|保険料計|端数|累計|日数|回数|年末調整|扶養|等級|標準報酬|前月|有給|生年月日|入社/, 'skip'],
  [/差引|手取|振込|実支給|支払額/, 'netPay'],
  [/控除(合計|計|額計|総額)|控除額合計|総控除/, 'deductionTotal'],
  [/総支給|支給(合計|計|額計|総額)|支給額合計/, 'grossTotal'],
  [/介護/, 'care'],
  [/子ども|子育て|支援金/, 'support'],
  [/健康保険|健保|健康/, 'health'],
  [/厚生年金|厚年|年金/, 'pension'],
  [/雇用保険|雇保|雇用/, 'employment'],
  [/所得税|源泉/, 'incomeTax'],
  [/住民税|市民税|町民税|村民税|区民税/, 'residentTax'],
  [/時給|時間給|単価/, 'hourlyWage'],
  [/勤務時間|労働時間|出勤時間|就労時間|総時間|実働|^時間$|^時間数$/, 'hours'],
  [/時間$|時間数$|時数$/, 'skip'],
  [/通勤|交通費/, 'e:commute'],
  [/基本給|基本賃金|^基本$|本給/, 'e:basic'],
  [/時間外|残業|深夜|休日出勤|休出/, 'e:overtime'],
  [/賞与|ボーナス/, 'e:bonus'],
  [/欠勤|遅刻|早退/, 'e:minus'],
  [/手当/, 'e:allowance'],
  [/合計|計$|平均/, 'skip'],
];
export function classify(label) {
  const s = clean(label);
  if (!s || /^[\d,.\-+:△▲¥￥円]+$/.test(s)) return null; // 数字だけのセルは項目名ではない
  for (const [re, kind] of RULES) if (re.test(s)) return kind;
  return 'unknown';
}

// 金額：1,234／¥1,234／1,234円／△1,234（マイナス）
export function toYen(v) {
  let s = String(v ?? '').normalize('NFKC').replace(/[,\s¥円]/g, '');
  if (s === '' || s === '-' || s === '－') return null;
  let neg = false;
  if (/^[△▲]/.test(s)) { neg = true; s = s.slice(1); }
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(Number(s));
  return neg ? -n : n;
}
// 時間：135:38／135時間38分／135.5
export function toHoursVal(v) {
  const s = String(v ?? '').normalize('NFKC').trim();
  const m = s.match(/^(\d+)\s*(?::|時間)\s*(\d+)\s*分?$/);
  if (m) return Number(m[1]) + Number(m[2]) / 60;
  const t = s.replace(/時間$/, '');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}

// 日付：2026/11/25・2026-11-25・2026年11月25日・令和8年11月25日・R8.11.25
export function toDate(v) {
  const s = String(v ?? '').normalize('NFKC').replace(/\s/g, '');
  let m = s.match(/(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/(?:令和|R)(\d{1,2}|元)[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/i);
  if (m) return iso(2018 + (m[1] === '元' ? 1 : +m[1]), +m[2], +m[3]);
  return null;
}
// 「令和8年11月分」「2026年11月分」→ '2026-11'
export function toMonth(v) {
  const s = String(v ?? '').normalize('NFKC').replace(/\s/g, '');
  let m = s.match(/(\d{4})年(\d{1,2})月分/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = s.match(/(?:令和|R)(\d{1,2}|元)年(\d{1,2})月分/i);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${2018 + (m[1] === '元' ? 1 : +m[1])}-${m[2].padStart(2, '0')}`;
  return null;
}

// 顧問先の締め日・支給日の決まり（例：末日締め・翌月25日支給）
export const PAY_RULE_DEFAULT = { closeDay: '末日', payMonth: '翌月', payDay: '25' };
export const payRuleOf = (client = {}) => ({
  closeDay: client.closeDay || PAY_RULE_DEFAULT.closeDay,
  payMonth: client.payMonth || PAY_RULE_DEFAULT.payMonth,
  payDay: client.payDay || PAY_RULE_DEFAULT.payDay,
});
export const payRuleLabel = (r) => `${r.closeDay === '末日' ? '末日' : `${r.closeDay}日`}締め・${r.payMonth}${r.payDay === '末日' ? '末日' : `${r.payDay}日`}支給`;
const addMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`; };
const dayOf = (ym, day) => { const [y, m] = ym.split('-').map(Number); const last = new Date(y, m, 0).getDate(); return `${ym}-${String(day === '末日' ? last : Math.min(Number(day), last)).padStart(2, '0')}`; };

// 「○月分」と顧問先の決まりから、空欄の支給日・締日を入れる（給与のみ。入れたときは注意に書く）
export function applyPayRule(doc, rule) {
  if (!doc || doc.kind === 'bonus') return doc;
  const off = rule.payMonth === '翌月' ? 1 : 0;
  const label = payRuleLabel(rule);
  doc.warnings = doc.warnings || [];
  if (!doc.payDate && doc.month) {
    doc.payDate = dayOf(addMonth(doc.month, off), rule.payDay);
    if (!doc.closingDate) doc.closingDate = dayOf(doc.month, rule.closeDay);
    doc.warnings = doc.warnings.filter((w) => !w.startsWith('支給日が'));
    doc.warnings.unshift(`資料に支給日の記載がないため、「${Number(doc.month.slice(5))}月分」と顧問先の登録（${label}）から、支給日を${doc.payDate}、締日を${doc.closingDate}としました。違う場合は直してください`);
  } else if (doc.payDate && !doc.closingDate) {
    doc.closingDate = dayOf(addMonth(doc.payDate.slice(0, 7), -off), rule.closeDay);
    doc.warnings.push(`締日は顧問先の登録（${label}）から${doc.closingDate}としました`);
  }
  return doc;
}

const iso = (y, mo, d) => (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null);

const transpose = (g) => {
  const w = Math.max(0, ...g.map((r) => r.length));
  return Array.from({ length: w }, (_, c) => g.map((r) => r[c] ?? ''));
};

// 項目名がいちばん多く並んでいる列を探す
function bestLabelColumn(g) {
  const w = Math.max(0, ...g.map((r) => r.length));
  let best = { col: -1, score: 0 };
  for (let c = 0; c < w; c++) {
    let score = 0;
    for (const r of g) { const k = classify(r[c]); if (k && k !== 'unknown' && k !== 'skip') score++; }
    if (score > best.score) best = { col: c, score };
  }
  return best;
}

const DED_KEYS = ['health', 'care', 'support', 'pension', 'employment', 'incomeTax', 'residentTax'];
const isName = (s) => { const t = clean(s); return t && !/^[\d,.\-:]+$/.test(t) && !/合計|^計$|平均|小計/.test(t); };

// grid（2次元配列の文字列）→ AI読み取りと同じ形
export function parsePayrollGrid(grid, sheetName = '') {
  const g = grid.map((r) => r.map((c) => String(c ?? '').trim()));
  const warnings = [];
  const byCol = bestLabelColumn(g), byRow = bestLabelColumn(transpose(g));
  if (Math.max(byCol.score, byRow.score) < 3) return null; // 給与一覧表ではなさそう
  const t = byCol.score >= byRow.score ? g : transpose(g); // 項目が縦に並ぶ形にそろえる
  const L = byCol.score >= byRow.score ? byCol.col : byRow.col;

  // 名前の行：「氏名」の行。なければ最初の項目より上で、文字の入っている行
  let nameRow = t.findIndex((r) => classify(r[L]) === 'name');
  if (nameRow < 0) {
    const first = t.findIndex((r) => { const k = classify(r[L]); return k && k !== 'unknown' && k !== 'skip'; });
    for (let r = first - 1; r >= 0; r--) if (t[r].slice(L + 1).filter(isName).length) { nameRow = r; break; }
  }
  if (nameRow < 0) { warnings.push(`${sheetName}：氏名の行（列）が見つかりませんでした`); return { employees: [], warnings }; }
  const cols = [];
  for (let j = L + 1; j < t[nameRow].length; j++) if (isName(t[nameRow][j])) cols.push(j);

  const emps = cols.map((j) => ({ name: t[nameRow][j].replace(/\s+/g, '　'), hours: null, hourlyWage: null, earnings: [], grossTotal: null, health: null, care: null, support: null, pension: null, employment: null, incomeTax: null, residentTax: null, otherDeductions: [], deductionTotal: null, netPay: null }));
  const seen = new Set(), unknownRows = [], ignored = [];
  let section = 'pre', stopped = false;
  const minutes = emps.map(() => null);
  for (let r = 0; r < t.length; r++) {
    if (r === nameRow) continue;
    const label = t[r][L];
    const kind = classify(label);
    if (!kind) continue;
    const name = clean(label);
    const vals = cols.map((j) => t[r][j] ?? '');
    // 「＜端数調整＞」などの見出しより下は、計算用の補助欄なので読まない（時給・時間・分は読む）
    if (kind === 'adjust') { if (!vals.some((v) => v !== '')) stopped = true; else ignored.push(name); continue; }
    if (kind === 'minutes') { vals.forEach((v, i) => { const m = toYen(v); if (m != null) minutes[i] = m; }); continue; }
    if (stopped && !['hours', 'hourlyWage'].includes(kind)) { if (vals.some((v) => toYen(v))) ignored.push(name); continue; }
    if (kind === 'skip') { if (vals.some((v) => toYen(v))) ignored.push(name); continue; }
    if (kind.startsWith('e:')) section = 'earn';
    if (kind === 'grossTotal') section = 'ded';
    if (kind === 'deductionTotal' || kind === 'netPay') section = 'post';
    if (kind === 'unknown') {
      if (!vals.some((v) => toYen(v))) continue;
      if (section === 'earn') { unknownRows.push(`「${name}」を手当として読みました`); emps.forEach((e, i) => { const a = toYen(vals[i]); if (a) e.earnings.push({ name, amount: a, type: 'allowance' }); }); }
      else if (section === 'ded') { unknownRows.push(`「${name}」をその他の控除として読みました`); emps.forEach((e, i) => { const a = toYen(vals[i]); if (a) e.otherDeductions.push({ name, amount: a }); }); }
      else ignored.push(name);
      continue;
    }
    if (kind.startsWith('e:')) {
      const type = kind.slice(2);
      emps.forEach((e, i) => {
        let a = toYen(vals[i]);
        if (type === 'minus' && a) a = -Math.abs(a);
        if (a) e.earnings.push({ name, amount: a, type: type === 'minus' ? 'other' : type });
      });
      continue;
    }
    if (kind === 'name') continue;
    if (seen.has(kind)) { warnings.push(`「${name}」は同じ種類の項目が2回あるため読み飛ばしました。確認画面で確かめてください`); continue; }
    seen.add(kind);
    emps.forEach((e, i) => {
      if (kind === 'hours') e.hours = toHoursVal(vals[i]);
      else {
        const a = toYen(vals[i]);
        // 控除の行があって空欄なら0円（加入していない人など）
        e[kind] = a ?? (DED_KEYS.includes(kind) ? 0 : null);
      }
    });
  }
  // 勤務時間が「時間」と「分」の2行に分かれている場合
  emps.forEach((e, i) => { if (minutes[i] != null) e.hours = (e.hours ?? 0) + minutes[i] / 60; });

  // 総支給・控除合計・差引支給が空欄なら、表の各項目を合計して入れる（推測ではなく表の数字の合計）
  const filled = new Set();
  for (const e of emps) {
    if (!e.earnings.length) continue;
    if (e.grossTotal == null) { e.grossTotal = e.earnings.reduce((a, x) => a + x.amount, 0); filled.add('総支給'); }
    if (e.deductionTotal == null) { e.deductionTotal = DED_KEYS.reduce((a, k) => a + (e[k] ?? 0), 0) + e.otherDeductions.reduce((a, x) => a + x.amount, 0); filled.add('控除合計'); }
    if (e.netPay == null) { e.netPay = e.grossTotal - e.deductionTotal; filled.add('差引支給'); }
  }
  if (filled.size) warnings.push(`表の「${[...filled].join('」「')}」が空欄だったため、表の各項目を合計して入れました。元の給与明細の金額と同じか確認してください`);
  warnings.push(...unknownRows);
  if (ignored.length) warnings.push(`読み込まなかった行：${[...new Set(ignored)].join('、')}`);

  // 支給日・締日・賞与かどうか
  const all = g.flat();
  const near = (re) => { for (let r = 0; r < g.length; r++) for (let c = 0; c < g[r].length; c++) if (re.test(g[r][c])) { const d = toDate(g[r][c]) || toDate(g[r][c + 1]) || toDate(g[r][c + 2]); if (d) return d; } return null; };
  const payDate = near(/支給日|支払日/);
  const closingDate = near(/締/);
  const kind = all.some((s) => /賞与|ボーナス/.test(s)) && !emps.some((e) => e.earnings.some((x) => x.type === 'basic')) ? 'bonus' : 'salary';
  const month = [sheetName, ...all].map(toMonth).find(Boolean) ?? null;
  if (!payDate) warnings.push('支給日が見つかりませんでした。確認画面で入力してください');
  return { payDate, closingDate, month, kind, employees: emps.filter((e) => e.earnings.length || e.grossTotal || e.netPay), warnings };
}

// 複数のシート・ファイルの結果をまとめる
export function mergeDocs(docs) {
  const ok = docs.filter((d) => d && d.employees.length);
  if (!ok.length) return null;
  return {
    payDate: ok.find((d) => d.payDate)?.payDate ?? null,
    closingDate: ok.find((d) => d.closingDate)?.closingDate ?? null,
    month: ok.find((d) => d.month)?.month ?? null,
    kind: ok[0].kind,
    employees: ok.flatMap((d) => d.employees),
    warnings: [...new Set(ok.flatMap((d) => d.warnings).filter((w) => !(w.startsWith('支給日が') && ok.some((d) => d.payDate))))],
  };
}

// Excelのシート → grid（日付セルは YYYY-MM-DD、それ以外は表示どおりの文字）
export function sheetToGrid(XLSX, ws) {
  if (!ws['!ref']) return [];
  const range = XLSX.utils.decode_range(ws['!ref']);
  const g = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (!cell) { row.push(''); continue; }
      if (cell.t === 'd' && cell.v instanceof Date) { const d = cell.v; row.push(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`); continue; }
      row.push(cell.w ?? String(cell.v ?? ''));
    }
    g.push(row);
  }
  return g;
}

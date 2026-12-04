// 給与ソフトの「社員情報一覧表」CSVから従業員を取り込む（端末内で処理。外部送信なし）
// 取り込む項目：氏名・生年月日・税額表（甲乙）・扶養親族等の数（「計」）・普通徴収・退職
// 取り込めない項目（標準報酬月額・社会保険／雇用保険の加入・基本給・住民税額）は登録画面で入力します。

// 氏名の照合用：空白を除き、よく使われる異体字をそろえる（例：髙橋 と 高橋）
const ITAIJI = { 髙: '高', 﨑: '崎', 嵜: '崎', 德: '徳', 濵: '浜', 濱: '浜', 邊: '辺', 邉: '辺', 齋: '斎', 齊: '斉', 澤: '沢', 櫻: '桜', 廣: '広', 國: '国', 冨: '富' };
export const normName = (s) => String(s || '').replace(/[\s　]/g, '').replace(/./gu, (c) => ITAIJI[c] || c);

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const toDate = (s) => {
  const m = String(s || '').trim().match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
};

// 戻り値: { employees: [{ name, birthDate, taxColumn, dependents, ... }], warnings: [] }
export function parseEmployeeCsv(text) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  if (!rows.length) throw new Error('CSVが空です');
  const h = rows[0].map((x) => x.trim());
  const col = (name) => h.indexOf(name);
  if (col('氏名') < 0) throw new Error('「氏名」の列が見つかりません（社員情報一覧表のCSVを選んでください）');
  const get = (r, name) => (col(name) >= 0 ? String(r[col(name)] ?? '').trim() : '');
  const employees = [];
  const warnings = [];
  for (const r of rows.slice(1)) {
    const name = get(r, '氏名');
    if (!name) continue;
    if (get(r, '退職年月日')) { warnings.push(`${name}：退職年月日（${get(r, '退職年月日')}）があるため取り込みませんでした。`); continue; }
    const tax = get(r, '税額表');
    const kei = get(r, '計');
    const e = {
      name,
      birthDate: toDate(get(r, '生年月日')),
      taxColumn: tax.startsWith('甲') ? '甲' : tax.startsWith('乙') ? '乙' : null,
      dependents: /^\d+$/.test(kei) ? Number(kei) : null,
      code: get(r, '社員No'),
      futsuChoshu: get(r, '普通徴収') === '該当する',
      memo: [
        get(r, '社員No') && `社員No ${get(r, '社員No')}`,
        get(r, '入社年月日') && `入社 ${get(r, '入社年月日')}`,
        Number(get(r, '年少扶養')) > 0 && `年少扶養 ${get(r, '年少扶養')}人`,
        get(r, 'ひとり親') === '1' && 'ひとり親',
        get(r, '寡婦') === '1' && '寡婦',
        get(r, '学生') === '1' && '勤労学生',
      ].filter(Boolean).join('／'),
    };
    // 登録内容のおかしな点を知らせる（推測で直さない）
    if (!e.birthDate) warnings.push(`${name}：生年月日が空欄です。介護保険・厚生年金の判定ができないので登録してください。`);
    if (!e.taxColumn) warnings.push(`${name}：税額表（甲欄・乙欄）が読み取れません。`);
    if (e.taxColumn === '甲' && e.dependents === null) warnings.push(`${name}：扶養親族等の数（「計」）が空欄です。`);
    const head = get(r, '世帯主氏名');
    if (get(r, '世帯主続柄名') === '本人' && head && normName(head) !== normName(name)) {
      warnings.push(`${name}：世帯主の続柄が「本人」なのに世帯主氏名が「${head}」です。他の人の登録をコピーした可能性があるので、扶養・ひとり親などの内容も確認してください。`);
    }
    employees.push(e);
  }
  return { employees, warnings };
}

// 既存の従業員に取り込む（名前で照合。取り込める項目だけ上書き）
export function mergeEmployees(existing, imported, newId) {
  let added = 0, updated = 0;
  for (const im of imported) {
    const cur = existing.find((x) => normName(x.name) === normName(im.name));
    const patch = { birthDate: im.birthDate ?? undefined, taxColumn: im.taxColumn ?? undefined, dependents: im.dependents ?? undefined };
    if (im.futsuChoshu) { patch.residentTaxJune = 0; patch.residentTaxOther = 0; }
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete patch[k];
    if (cur) {
      Object.assign(cur, patch);
      if (im.memo && !String(cur.memo || '').includes(im.memo)) cur.memo = [cur.memo, im.memo].filter(Boolean).join('\n');
      updated++;
    } else {
      existing.push({
        id: newId(), name: im.name, payType: 'monthly', fixedAllowances: [],
        shaho: null, koyo: null, standardMonthly: null, residentTaxJune: null, residentTaxOther: null,
        birthDate: null, taxColumn: null, dependents: null, ...patch, memo: im.memo,
      });
      added++;
    }
  }
  return { added, updated };
}

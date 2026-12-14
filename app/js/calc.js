// 給与検算の計算エンジン（AIは使わず、公式の表と率だけで計算します）
import RATES, { registeredHealthGrade } from '../data/rates.js';
import TAX2026 from '../data/tax-2026.js';
import TAX2027 from '../data/tax-2027.js';
import KENPO2026 from '../data/kenpo-2026.js';

// 年度ごとの協会けんぽ 保険料額表。新しい年度の表を作ったらここに追加します。
export const KENPO_TABLES = { 2026: KENPO2026 };

// 年ごとの源泉税額表。新しい年の表を作ったらここに追加します。
export const TAX_TABLES = { 2026: TAX2026, 2027: TAX2027 };

export const STATUS = { ok: '正常', fix: '要修正', check: '要確認' };

// ---------- 基本ツール ----------
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (n) => (isNum(n) ? n.toLocaleString('ja-JP') : '－');
const pct = (pcm) => `${(pcm / 1000).toString()}%`;
const ym = (dateStr) => dateStr.slice(0, 7);
const addMonths = (ymStr, n) => {
  const [y, m] = ymStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

// 被保険者負担分の端数処理
//   法定    : 給与から控除する場合の原則。50銭以下切捨て・50銭超切上げ
//   四捨五入: 50銭以上切上げ（特約がある場合）
//   切捨て・切上げ: 特約・慣習がある場合
// base × pcm / 100000 / divisor を整数演算で求めます。
export const ROUNDING = ['法定', '四捨五入', '切捨て', '切上げ'];
export function shareRound(base, pcm, divisor = 2, mode = '法定') {
  const n = base * pcm; // 単位: 1/(100000*divisor) 円
  const d = 100000 * divisor;
  const yen = Math.floor(n / d);
  const rem = n - yen * d;
  if (rem === 0) return yen;
  if (mode === '切捨て') return yen;
  if (mode === '切上げ') return yen + 1;
  if (mode === '四捨五入') return rem * 2 >= d ? yen + 1 : yen;
  return rem * 2 > d ? yen + 1 : yen; // 法定：0.5円を超えたら切上げ
}
// 銭単位の整数（例：14,392.50円 → 1439250）を円にする
export function roundSen(v, mode = '法定') {
  const yen = Math.floor(v / 100);
  const rem = v - yen * 100;
  if (rem === 0 || mode === '切捨て') return yen;
  if (mode === '切上げ') return yen + 1;
  if (mode === '四捨五入') return rem >= 50 ? yen + 1 : yen;
  return rem > 50 ? yen + 1 : yen; // 法定：50銭を超えたら切上げ
}
const sen = (v) => (v / 100).toLocaleString('ja-JP', { maximumFractionDigits: 2 });
const altsSen = (v, mode) => ROUNDING.filter((m) => m !== mode).map((m) => ({ mode: m, value: roundSen(v, m) }));
// 保険料額表から、支部・対象月・標準報酬月額の行を引く（その年度の表がなければ null）
export function kenpoRow(prefecture, month, standard) {
  const t = Object.values(KENPO_TABLES).filter((x) => x.from <= month).sort((a, b) => (a.from < b.from ? 1 : -1))[0];
  if (!t || month >= `${t.year + 1}-03`) return null;
  const i = t.grades.findIndex((g) => g[1] === standard);
  const row = t.prefectures[prefecture]?.[i];
  if (i < 0 || !row) return null;
  const c = (x) => (x == null ? null : Math.round(x * 100));
  return { year: t.year, grade: t.grades[i][0], h: c(row[0]), hc: c(row[1]), s: c(row[2]) };
}
// 端数を残した金額（計算根拠の表示用）
const exact = (base, pcm, divisor = 2) => ((base * pcm) / (100000 * divisor)).toLocaleString('ja-JP', { maximumFractionDigits: 3 });

function rateAt(list, month) {
  let hit = null;
  for (const r of list) if (r.from <= month) hit = r;
  return hit;
}

// 毎年度改定される料率（協会けんぽ＝3月分～、支援金・雇用保険＝4月～）。
// 最新の行の翌年度に入ったのに新しい行が未登録なら、古い料率で計算せず expired を返す（公式発表後に rates.js へ追加）。
export const RENEW_MONTH = { kyokai: '03', support: '04', koyo: '04' };
export function yearlyRate(list, month, renewMonth) {
  const hit = rateAt(list, month);
  if (!hit) return { hit: null, expired: false };
  const y = Number(hit.from.slice(0, 4)) + (hit.from.slice(5, 7) >= renewMonth ? 1 : 0);
  const end = `${y}-${renewMonth}`;
  return month >= end ? { hit: null, expired: true, last: hit, end } : { hit, expired: false };
}
const fiscalLabel = (month, renewMonth) => {
  const y = Number(month.slice(0, 4)) - (month.slice(5, 7) < renewMonth ? 1 : 0);
  return `令和${y - 2018}年度`;
};

// 年齢到達日（誕生日の前日）の属する月
function reachMonth(birthDate, age) {
  const [y, m, d] = birthDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y + age, m - 1, d - 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}
// 75歳到達（誕生日当日に後期高齢者へ移行）
function birthdayMonth(birthDate, age) {
  const [y, m] = birthDate.split('-').map(Number);
  return `${y + age}-${String(m).padStart(2, '0')}`;
}

// ---------- 源泉所得税 ----------
export function monthlyTax(x, column, dependents, year) {
  const t = TAX_TABLES[year];
  if (!t) throw new Error(`${year}年分の源泉税額表が未登録です`);
  const M = t.monthly;
  x = Math.max(0, Math.floor(x));
  if (column === '乙') {
    if (x < M.zeroBelow) return Math.floor((x * M.otsuLowPcm) / 100000);
    let hi = null;
    for (const h of M.otsuHigh) if (x >= h.from) hi = h;
    if (hi) return Math.floor(hi.base + ((x - hi.from) * hi.pcm) / 100000);
    const row = M.rows.find((r) => x >= r[0] && x < r[1]);
    return row[10];
  }
  const d = Math.min(dependents, 7);
  let tax;
  if (x < M.zeroBelow) tax = 0;
  else {
    let hi = null;
    for (const h of M.kouHigh) if (x >= h.from) hi = h;
    if (hi) tax = Math.floor(hi.base[d] + ((x - hi.from) * hi.pcm) / 100000);
    else tax = M.rows.find((r) => x >= r[0] && x < r[1])[2 + d];
  }
  if (dependents > 7) tax = Math.max(0, tax - M.over7Deduction * (dependents - 7));
  return tax;
}

// 賞与の算出率（10万分率）
export function bonusRate(prevAfterSI, column, dependents, year) {
  const B = TAX_TABLES[year].bonus;
  const inBand = (b) => b && prevAfterSI >= b[0] && (b[1] === null || prevAfterSI < b[1]);
  if (column === '乙') return B.otsu.find((r) => inBand(r.band)).pcm;
  const d = Math.min(dependents, 7);
  return B.kou.find((r) => inBand(r.bands[d])).pcm;
}

// ---------- 検算本体 ----------
// client:  顧問先設定 { name, prefecture, kenpo:'kyokai'|'fixed', shahoTiming:'翌月'|'当月', koyoType:'一般' }
// emp:     従業員マスタ
// slip:    給与資料から読み取った1人分の内容
// ctx:     賞与用 { prevMonthAfterSI, prevMonthNone, bonusYTD, periodOver6 }
export function verify(client, emp, slip, ctx = {}) {
  const checks = [];
  const notes = [];
  const add = (c) => checks.push(c);
  const isBonus = slip.kind === 'bonus';
  const sum = (arr) => arr.reduce((a, b) => a + (isNum(b) ? b : 0), 0);

  // 金額を比較して判定する共通処理
  function judge(key, label, actual, expected, basis, { soft = false, unknownReason = null, alts = null, internal = null } = {}) {
    let status;
    let altHint = '';
    let roundingAlt = false;
    if (expected === null || expected === undefined) status = 'check';
    else if (!isNum(actual)) status = expected === 0 ? 'ok' : 'check';
    else if (actual === expected) status = 'ok';
    else {
      status = soft ? 'check' : 'fix';
      // 端数処理の方法が違うだけなら、特約・慣習の可能性があるので「要確認」
      const alt = alts && alts.find((a) => a.value === actual);
      if (alt) {
        status = 'check';
        roundingAlt = true;
        altHint = `。※端数処理を「${alt.mode}」にすると資料と一致します。特約・慣習で${alt.mode}にしているなら問題ありません（顧問先の設定で端数処理を「${alt.mode}」にすると次回から正常になります）`;
      }
    }
    let why = basis + altHint;
    if (expected === null || expected === undefined) why = unknownReason || basis;
    else if (!isNum(actual) && expected !== 0) why = `資料に記載がありません。${basis}`;
    const c = { key, label, status, actual: isNum(actual) ? actual : null, expected: isNum(expected) ? expected : null, diff: isNum(actual) && isNum(expected) ? expected - actual : null, basis: why };
    if (roundingAlt) { c.roundingAlt = true; c.altMode = alts.find((x) => x.value === actual).mode; }
    // 当事務所側の登録不足による「要確認」（顧問先への返信には載せない）
    if (status === 'check' && (expected === null || expected === undefined) && (internal ?? /登録|料率|税額表|確定しない|生年月日|支給日/.test(unknownReason || ''))) c.internal = true;
    add(c);
    return c;
  }

  if (!slip.payDate || !/^\d{4}-\d{2}-\d{2}$/.test(slip.payDate)) {
    add({ key: 'payDate', label: '支給日', status: 'check', actual: null, expected: null, diff: null, basis: '支給日が読み取れないため、適用する料率・税額表を決められません。' });
    return finish(checks, notes);
  }
  const payMonth = ym(slip.payDate);
  const payYear = Number(slip.payDate.slice(0, 4));
  const earnings = slip.earnings || [];

  // ---- 1. 支給項目 ----（基本給・時給×時間は検算しません。登録した固定手当だけ照合）
  if (!isBonus) {
    for (const fa of emp.fixedAllowances || []) {
      const hit = earnings.find((e) => e.name === fa.name);
      judge(`allow:${fa.name}`, fa.name, hit?.amount ?? null, fa.amount, `登録されている${fa.name} ${fmt(fa.amount)}円と照合`, { soft: true });
    }
  }

  // ---- 2. 総支給額 ----
  const grossCalc = sum(earnings.map((e) => e.amount));
  judge('gross', isBonus ? '賞与支給額' : '総支給額', slip.grossTotal, grossCalc, `支給項目の合計：${earnings.map((e) => `${e.name} ${fmt(e.amount)}`).join(' + ') || 'なし'}`);
  const gross = grossCalc;
  const nonTaxable = sum(earnings.filter((e) => e.taxable === false).map((e) => e.amount));

  // ---- 3. 社会保険 ----
  const D = slip.deductions || {};
  const exp = {}; // 正しい控除額
  const premiumMonth = isBonus ? payMonth : client.shahoTiming === '当月' ? payMonth : addMonths(payMonth, -1);
  const siLabel = isBonus ? `賞与支給月 ${payMonth}` : `保険料の対象月 ${premiumMonth}（${client.shahoTiming || '翌月'}徴収）`;
  const sr = client.shahoRounding || '法定';
  const kr0 = client.koyoRounding || '法定';
  const roundNote = (m) => (m === '法定' ? '50銭以下切捨て・50銭超切上げ' : `${m}（特約）`);
  // 他の端数処理で計算した値（「端数処理の違いだけ」を見分けるため）
  const altsOf = (base, pcm, div, mode) => ROUNDING.filter((m) => m !== mode).map((m) => ({ mode: m, value: shareRound(base, pcm, div, m) }));

  // 社会保険の加入が「未登録」でも、健康保険の等級が登録されていれば「加入」として検算する
  const healthGrade = registeredHealthGrade(emp.standardMonthly);
  const missingGrade = !isBonus && emp.shaho !== false && !healthGrade;
  const gradeWarning = '等級未登録・要確認。社員登録で健康保険の等級（標準報酬月額）を確認してください。';
  const registeredBase = '社員登録の標準報酬月額を使用';
  let shaho = emp.shaho;
  if ((shaho === null || shaho === undefined) && healthGrade && client.kenpo !== 'fixed') {
    shaho = true;
    notes.push('社会保険の加入状況は未登録ですが、健康保険の等級が登録されているので「加入」として検算しました。');
  }
  if (shaho === null || shaho === undefined) {
    for (const [k, label] of [['health', '健康保険料'], ['care', '介護保険料'], ['support', '子ども・子育て支援金'], ['pension', '厚生年金保険料']]) {
      exp[k] = null;
      const enrollmentWarning = '社会保険の加入状況が未登録のため判定できません（従業員の登録で「加入」か「未加入」を選んでください）。';
      const needsGrade = missingGrade && (client.kenpo !== 'fixed' || k === 'pension');
      if (k !== 'care' || isNum(D.care)) judge(k, label, D[k], null, '', { unknownReason: needsGrade ? `${gradeWarning}${enrollmentWarning}` : enrollmentWarning });
    }
  } else if (!shaho) {
    for (const [k, label] of [['health', '健康保険料'], ['care', '介護保険料'], ['support', '子ども・子育て支援金'], ['pension', '厚生年金保険料']]) {
      exp[k] = 0;
      judge(k, label, D[k], 0, '社会保険未加入として登録されています。');
    }
  } else {
    // 加入期間・年齢による適用判定
    const ageKnown = !!emp.birthDate;
    const careOn = ageKnown && premiumMonth >= reachMonth(emp.birthDate, 40) && premiumMonth < reachMonth(emp.birthDate, 65);
    const healthOn = !ageKnown || premiumMonth < birthdayMonth(emp.birthDate, 75);
    const pensionOn = ageKnown && premiumMonth < reachMonth(emp.birthDate, 70);
    const supR = yearlyRate(RATES.support, premiumMonth, RENEW_MONTH.support);
    const sup = supR.hit;
    let supOn = healthOn && !!sup;

    // 保険料の計算の元になる金額
    let stdH, stdP, baseNote;
    if (isBonus) {
      const stdBonus = Math.floor(gross / 1000) * 1000;
      const ytd = isNum(ctx.bonusYTD) ? ctx.bonusYTD : 0;
      stdH = Math.max(0, Math.min(stdBonus, RATES.bonusCapHealthYear - ytd));
      stdP = Math.min(stdBonus, RATES.bonusCapPensionMonth);
      baseNote = `標準賞与額 ${fmt(stdBonus)}円（1,000円未満切捨て）`;
      if (stdH !== stdBonus) baseNote += `／健保は年度上限573万円により ${fmt(stdH)}円`;
      if (stdP !== stdBonus) baseNote += `／厚年は上限150万円により ${fmt(stdP)}円`;
      if (!isNum(ctx.bonusYTD) && stdBonus > 1000000) notes.push('今年度（4月～）の賞与累計が未入力です。健康保険の年度上限573万円を超えていないか確認してください。');
    } else {
      stdH = healthGrade?.amount ?? null;
      stdP = stdH === null ? null : Math.min(RATES.pensionMax, Math.max(RATES.pensionMin, stdH));
      baseNote = healthGrade ? `${registeredBase}（健康保険 第${healthGrade.number}等級、標準報酬月額 ${fmt(stdH)}円）` : '';
    }
    const noStd = stdH === null ? gradeWarning : null;
    const noAge = !ageKnown ? '生年月日が登録されていないため、介護保険・厚生年金の対象か判定できません。' : null;

    // 健康保険・介護保険・子ども子育て支援金
    if (client.kenpo === 'fixed') {
      const group = sum([D.health, D.care, D.support]);
      const e = isNum(emp.healthFixed) ? emp.healthFixed : null;
      judge('health', '健康保険料（国保組合等・定額）', group, isBonus ? null : e, `登録されている定額保険料 ${fmt(e)}円と照合`, { unknownReason: isBonus ? '国保組合等の賞与保険料は組合の規定を確認してください。' : '定額保険料が登録されていません。' });
      exp.health = isBonus ? null : e; exp.care = 0; exp.support = 0;
    } else {
      const krR = yearlyRate(RATES.kyokai[client.prefecture] || [], premiumMonth, RENEW_MONTH.kyokai);
      const kr = krR.hit;
      // 給与は、従業員の等級で協会けんぽの「保険料額表」を引く（賞与は標準賞与額×料率で計算）
      const tb = isBonus || noStd ? null : kenpoRow(client.prefecture, premiumMonth, stdH);
      // 保険料額表に支援金の欄があれば、支援金率の行が未登録でもその額を使う
      const supUnknown = healthOn && supR.expired && !(tb && tb.s != null);
      if (healthOn && supR.expired && tb && tb.s != null) supOn = true;
      if (noStd) {
        for (const [k, l] of [['health', '健康保険料'], ['care', '介護保険料'], ['support', '子ども・子育て支援金']]) judge(k, l, D[k], null, '', { unknownReason: noStd });
      } else if (!tb && !kr && krR.expired) {
        const why = `${fiscalLabel(premiumMonth, RENEW_MONTH.kyokai)}（${premiumMonth}分～）の協会けんぽ${client.prefecture}の保険料額表・料率が未登録です。古い料率では計算しません（公式発表後に保険料額表と料率を追加してください）。`;
        for (const [k, l] of [['health', '健康保険料'], ['care', '介護保険料'], ['support', '子ども・子育て支援金']]) judge(k, l, D[k], null, '', { unknownReason: why });
      } else if (!tb && !kr) {
        for (const [k, l] of [['health', '健康保険料'], ['care', '介護保険料'], ['support', '子ども・子育て支援金']]) judge(k, l, D[k], null, '', { unknownReason: `${client.prefecture || '（都道府県未設定）'}の協会けんぽの保険料額表・料率が登録されていません。` });
      } else {
        // 折半額（銭単位の整数）
        let vH, vHC, vC, vS, src;
        if (tb) {
          vH = tb.h; vHC = careOn ? tb.hc : tb.h; vC = careOn ? tb.hc - tb.h : 0; vS = supOn ? (tb.s ?? 0) : 0;
          src = `${registeredBase}。令和${tb.year - 2018}年度 協会けんぽ${client.prefecture} 保険料額表 第${tb.grade}等級（標準報酬月額 ${fmt(stdH)}円）`;
        } else {
          vH = (stdH * kr.health) / 2000; vC = careOn ? (stdH * kr.care) / 2000 : 0; vHC = careOn ? (stdH * (kr.health + kr.care)) / 2000 : vH; vS = supOn ? (stdH * sup.rate) / 2000 : 0;
          src = `${baseNote} × 料率（健康保険 ${pct(kr.health)}${careOn ? `・介護 ${pct(kr.care)}` : ''}${supOn ? `・支援金 ${pct(sup.rate)}` : ''}）÷ 2`;
        }
        const tail = `（${siLabel}、端数は${roundNote(sr)}）`;
        const h = roundSen(vH, sr), c = roundSen(vC, sr), hc = roundSen(vHC, sr), s = roundSen(vS, sr);
        const careUnknown = !ageKnown;
        const careSeparate = isNum(D.care);
        // 健康保険料に子ども・子育て支援金は含めない（支援金は別に検算）。
        // 介護保険料は、別欄でも健康保険料に含めても正常（健保＋介護の合計で判定）
        const slipGroup = sum([D.health, D.care]);
        const okGroups = [h + c, hc];
        const groupOk = !careUnknown && okGroups.includes(slipGroup) && isNum(D.health);
        const healthOnly = careSeparate || !careOn;
        const healthExp = healthOnly ? h : hc;
        exp.health = healthExp; exp.care = careSeparate ? c : 0; exp.support = s;
        if (careUnknown) {
          // 生年月日が未登録：介護保険の対象（40～64歳）か分からないので、両方の金額を出して照合する
          const vHCx = tb ? tb.hc : kr ? (stdH * (kr.health + kr.care)) / 2000 : null;
          const hNo = h, hWith = vHCx === null ? null : roundSen(vHCx, sr), cWith = vHCx === null ? null : roundSen(vHCx - vH, sr);
          const match = slipGroup === hNo ? 'なし' : hWith !== null && (slipGroup === hWith || slipGroup === hNo + cWith) ? 'あり' : null;
          const both = `介護保険なし（40歳未満・65歳以上）${fmt(hNo)}円／介護保険あり（40～64歳）${fmt(hWith)}円`;
          const ck = judge('health', careSeparate ? '健康保険料' : '健康保険料（介護保険料を含む場合あり）', D.health, match ? D.health : null,
            `生年月日が未登録のため介護保険の対象か確定できません。${src}：${both}。${match ? `資料の金額は「介護保険${match}」の金額と一致します。` : '資料の金額はどちらとも一致しません。'}生年月日を登録してください${tail}`, { internal: true, unknownReason: `生年月日が未登録のため介護保険の対象か確定できません。${src}：${both}。資料の金額はどちらとも一致しません。生年月日を登録してください。` });
          ck.status = 'check'; ck.internal = true;
          if (careSeparate) { const cc = judge('care', '介護保険料', D.care, match ? D.care : null, '生年月日が未登録のため、健康保険料との合計で照合しました。', { internal: true, unknownReason: '生年月日が未登録のため介護保険の対象か判定できません。' }); cc.status = 'check'; cc.internal = true; }
          exp.health = match ? D.health : null; exp.care = match && careSeparate ? D.care : 0;
        } else if (groupOk) {
          // 合計で一致：介護保険料を別欄にするか健康保険料に含めるかの違いは正常
          exp.health = D.health; exp.care = isNum(D.care) ? D.care : 0;
          judge('health', healthOnly ? '健康保険料' : '健康保険料（介護保険料を含む）', D.health, D.health, `${src}：健康保険 折半額 ${sen(vH)}円${careOn ? `／健保＋介護 折半額 ${sen(vHC)}円` : ''}（支援金は含みません）${tail}`);
          if (careSeparate) judge('care', '介護保険料', D.care, D.care, `${src}：健康保険料との合計で一致しています。`);
        } else {
          const v = healthOnly ? vH : vHC;
          judge('health', healthOnly ? '健康保険料' : '健康保険料（介護保険料を含む）', D.health, careUnknown ? null : healthExp,
            `${src}：${healthOnly ? '健康保険' : '健保＋介護'} 折半額 ${sen(v)}円 → ${fmt(healthExp)}円${tail}`, { unknownReason: noAge, alts: altsSen(v, sr) });
          if (careSeparate || careUnknown) judge('care', '介護保険料', D.care, careUnknown ? null : c, careOn ? `${src}：介護保険 折半額 ${sen(vC)}円 → ${fmt(c)}円${tb ? '（健保＋介護の折半額から健保の折半額を引いた額）' : ''}` : '40歳未満または65歳以上のため介護保険料はかかりません。', { unknownReason: noAge, alts: careOn ? altsSen(vC, sr) : null });
        }
        // 子ども・子育て支援金（健康保険料とは別に検算）
        if (supUnknown) { exp.support = null; judge('support', '子ども・子育て支援金', D.support, null, '', { unknownReason: `${fiscalLabel(premiumMonth, RENEW_MONTH.support)}（${premiumMonth}分～）の子ども・子育て支援金率が未登録です。古い料率では計算しません（公式発表後に rates.js の support へ追加してください）。` }); }
        else judge('support', '子ども・子育て支援金', D.support, s, supOn ? `${src}：子ども・子育て支援金 折半額 ${sen(vS)}円 → ${fmt(s)}円（令和8年4月分から）` : `${siLabel}は支援金の対象外です（令和8年4月分から）。`, { alts: supOn ? altsSen(vS, sr) : null });
      }
    }

    // 厚生年金は健康保険と異なる等級番号を使う。上下限の適用後の月額で引く。
    const pensionGrade = RATES.healthGrades.indexOf(stdP) - RATES.healthGrades.indexOf(RATES.pensionMin) + 1;
    const pensionBase = isBonus ? `標準賞与額 ${fmt(stdP)}円` :
      `${registeredBase}（厚生年金 第${pensionGrade}等級、標準報酬月額 ${fmt(stdP)}円${stdP !== stdH ? `、登録額 ${fmt(stdH)}円に厚生年金の上下限を適用` : ''}）`;
    if (noStd) { judge('pension', '厚生年金保険料', D.pension, null, '', { unknownReason: noStd }); exp.pension = null; }
    else if (!ageKnown) {
      const pr = rateAt(RATES.pension, premiumMonth);
      const p = shareRound(stdP, pr.rate, 2, sr);
      const ck = judge('pension', '厚生年金保険料', D.pension, p, `生年月日が未登録のため、70歳未満として計算しました。${pensionBase} × ${pct(pr.rate)} ÷ 2 = ${exact(stdP, pr.rate)}円 → ${fmt(p)}円（${siLabel}）。生年月日を登録してください`, { alts: altsOf(stdP, pr.rate, 2, sr) });
      ck.status = 'check'; ck.internal = true;
      exp.pension = D.pension === p ? p : null;
    }
    else {
      const pr = rateAt(RATES.pension, premiumMonth);
      const p = pensionOn ? shareRound(stdP, pr.rate, 2, sr) : 0;
      exp.pension = p;
      judge('pension', '厚生年金保険料', D.pension, p, pensionOn ? `${pensionBase} × ${pct(pr.rate)} ÷ 2 = ${exact(stdP, pr.rate)}円 → ${fmt(p)}円（${siLabel}）` : '70歳以上のため厚生年金保険料はかかりません。', { alts: pensionOn ? altsOf(stdP, pr.rate, 2, sr) : null });
    }
  }

  // ---- 4. 雇用保険 ----
  if (emp.koyo === null || emp.koyo === undefined) {
    exp.employment = null;
    judge('employment', '雇用保険料', D.employment, null, '', { unknownReason: '雇用保険の加入状況が未登録のため判定できません（従業員の登録で「加入」か「未加入」を選んでください）。' });
  } else if (!emp.koyo) {
    exp.employment = 0;
    judge('employment', '雇用保険料', D.employment, 0, '雇用保険未加入として登録されています。');
  } else {
    const closeMonth = ym(slip.closingDate || slip.payDate);
    const list = RATES.koyo[client.koyoType || '一般'];
    const kR = yearlyRate(list, closeMonth, RENEW_MONTH.koyo);
    if (kR.expired) {
      exp.employment = null;
      judge('employment', '雇用保険料', D.employment, null, '', { unknownReason: `${fiscalLabel(closeMonth, RENEW_MONTH.koyo)}（${closeMonth}締めの賃金～）の雇用保険料率が未登録です。古い料率では計算しません（厚生労働省の発表後に rates.js の koyo へ追加してください。率が据え置きでも行を追加します）。` });
    } else {
    const kr = kR.hit;
    const e = shareRound(gross, kr.rate, 1, kr0);
    exp.employment = e;
    const prev = rateAt(list, addMonths(kr.from, -1));
    const oldVal = prev ? shareRound(gross, prev.rate, 1, kr0) : null;
    const boundary = !slip.closingDate && prev && closeMonth >= kr.from && closeMonth <= addMonths(kr.from, 1) && D.employment === oldVal && oldVal !== e;
    judge('employment', '雇用保険料', D.employment, e,
      `${isBonus ? '賞与額' : '賃金総額（通勤手当を含む）'} ${fmt(gross)}円 × ${pct(kr.rate)} = ${(gross * kr.rate / 100000).toLocaleString('ja-JP')}円 → ${fmt(e)}円（端数は${roundNote(kr0)}）${slip.closingDate ? '' : '／締日不明のため支給日で料率を判定'}`
      + (boundary ? `。締日が${kr.from.slice(0, 4)}年3月以前なら旧料率 ${pct(prev.rate)} の ${fmt(oldVal)}円が正しいので、締日を確認してください。` : ''),
      { soft: boundary, alts: altsOf(gross, kr.rate, 1, kr0) });
    }
  }

  // 端数処理の違いだけの項目は、資料の金額を正として以降の計算に使う
  for (const c of checks) if (c.roundingAlt && ['health', 'care', 'support', 'pension', 'employment'].includes(c.key)) exp[c.key] = c.actual;

  // ---- 5. 源泉所得税 ----
  const siTotal = ['health', 'care', 'support', 'pension', 'employment'].map((k) => exp[k]);
  const siKnown = siTotal.every(isNum);
  const col = emp.taxColumn;
  const table = TAX_TABLES[payYear];
  if (!table) {
    judge('incomeTax', '源泉所得税', D.incomeTax, null, '', { unknownReason: `${payYear}年分の源泉徴収税額表が未登録です（年次更新が必要）。` });
  } else if (!siKnown) {
    judge('incomeTax', '源泉所得税', D.incomeTax, null, '', { unknownReason: '社会保険料が確定しないため計算できません。' });
  } else if (col !== '甲' && col !== '乙') {
    judge('incomeTax', '源泉所得税', D.incomeTax, null, '', { unknownReason: '甲欄・乙欄が登録されていません。' });
  } else if (col === '甲' && !isNum(emp.dependents)) {
    judge('incomeTax', '源泉所得税', D.incomeTax, null, '', { unknownReason: '扶養親族等の数が登録されていません。' });
  } else {
    const si = sum(siTotal);
    const after = gross - nonTaxable - si;
    const dep = col === '甲' ? emp.dependents : 0;
    const colLabel = col === '甲' ? `甲欄・扶養${dep}人` : '乙欄';
    const base = `課税支給額 ${fmt(gross - nonTaxable)}円${nonTaxable ? `（非課税通勤手当 ${fmt(nonTaxable)}円を除く）` : ''} − 社会保険料等 ${fmt(si)}円 = ${fmt(after)}円`;
    if (!isBonus) {
      const t = monthlyTax(after, col, dep, payYear);
      exp.incomeTax = t;
      judge('incomeTax', '源泉所得税', D.incomeTax, t, `${base} → 令和${payYear - 2018}年分 月額表 ${colLabel} = ${fmt(t)}円`);
    } else {
      const prev = isNum(ctx.prevMonthAfterSI) ? ctx.prevMonthAfterSI : ctx.prevMonthNone ? 0 : null;
      if (prev === null) {
        exp.incomeTax = null;
        judge('incomeTax', '源泉所得税（賞与）', D.incomeTax, null, '', { unknownReason: '前月の社会保険料等控除後の給与額が必要です（前月の検算結果を保存するか、入力してください）。' });
      } else if (prev === 0 || after > prev * 10) {
        const div = ctx.periodOver6 ? 12 : 6;
        const a = after / div;
        const t = (monthlyTax(prev + a, col, dep, payYear) - monthlyTax(prev, col, dep, payYear)) * div;
        exp.incomeTax = t;
        judge('incomeTax', '源泉所得税（賞与）', D.incomeTax, t, `${base}。${prev === 0 ? '前月の給与がない' : '賞与が前月給与の10倍を超える'}ため月額表で計算：(${fmt(after)}÷${div} + 前月 ${fmt(prev)}円)の税額 − 前月の税額 を ×${div}（賞与の計算期間が6か月超なら÷12に変わるので確認）`);
      } else {
        const r = bonusRate(prev, col, dep, payYear);
        const t = Math.floor((after * r) / 100000);
        exp.incomeTax = t;
        judge('incomeTax', '源泉所得税（賞与）', D.incomeTax, t, `${base} × 算出率 ${pct(r)}（前月の社保控除後給与 ${fmt(prev)}円・${colLabel}）= ${fmt(t)}円（円未満切捨て）`);
      }
    }
    exp.afterSI = after;
  }

  // ---- 6. 住民税 ----
  if (!isBonus) {
    const june = payMonth.endsWith('-06');
    const r = june ? emp.residentTaxJune : emp.residentTaxOther;
    exp.residentTax = isNum(r) ? r : null;
    judge('residentTax', '住民税', D.residentTax, isNum(r) ? r : null, `特別徴収税額通知の${june ? '6月分' : '7月以降の月額'} ${fmt(r)}円と照合`, { unknownReason: '住民税の特別徴収額が登録されていません（普通徴収なら0円で登録してください）。' });
  } else {
    exp.residentTax = 0;
    judge('residentTax', '住民税', D.residentTax, 0, '賞与からは住民税を控除しません。');
  }

  // ---- 7. 控除合計・差引支給額 ----
  const others = (slip.otherDeductions || []).map((o) => o.amount);
  const keys = ['health', 'care', 'support', 'pension', 'employment', 'incomeTax', 'residentTax'];
  const allKnown = keys.every((k) => isNum(exp[k]));
  const dedExp = sum(keys.map((k) => (isNum(exp[k]) ? exp[k] : D[k]))) + sum(others);
  const dedSlipSum = sum(keys.map((k) => D[k])) + sum(others);
  const dedBasis = `正しい控除額の合計（${keys.filter((k) => isNum(exp[k]) || isNum(D[k])).map((k) => `${LABEL[k]} ${fmt(isNum(exp[k]) ? exp[k] : D[k])}`).join(' + ')}${others.length ? ` + その他 ${fmt(sum(others))}` : ''}）`;
  const totalOptions = { soft: !allKnown, unknownReason: missingGrade ? gradeWarning : null };
  const dc = judge('deductionTotal', '控除合計', slip.deductionTotal, missingGrade ? null : dedExp, dedBasis, totalOptions);
  if (isNum(slip.deductionTotal) && slip.deductionTotal !== dedSlipSum) dc.basis += `。※資料の控除項目を足すと ${fmt(dedSlipSum)}円で、資料の控除合計と一致しません（転記・集計ミスの可能性）。`;
  const netExp = gross - dedExp;
  judge('netPay', '差引支給額', slip.netPay, missingGrade ? null : netExp, `${isBonus ? '賞与支給額' : '総支給額'} ${fmt(gross)}円 − 控除合計 ${fmt(dedExp)}円`, totalOptions);

  return finish(checks, notes, exp);
}

const LABEL = { health: '健康保険', care: '介護保険', support: '支援金', pension: '厚生年金', employment: '雇用保険', incomeTax: '源泉所得税', residentTax: '住民税' };

function finish(checks, notes, expected = {}) {
  const status = checks.some((c) => c.status === 'fix') ? 'fix' : checks.some((c) => c.status === 'check') ? 'check' : 'ok';
  return { status, statusLabel: STATUS[status], checks, notes, expected };
}

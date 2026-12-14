// 公式資料との照合テスト  実行: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { monthlyTax, bonusRate, shareRound, verify } from '../app/js/calc.js';
import RATES from '../app/data/rates.js';

const require = createRequire(import.meta.url);
const X = require('xlsx');
const kenpo = JSON.parse(fs.readFileSync(new URL('./fixtures/kenpo-2026.json', import.meta.url)));

// 公式表の「折半額」(小数あり) を給与控除の端数処理(50銭以下切捨て)で円にする
const officialYen = (v) => {
  const cents = Math.round(v * 100);
  const yen = Math.floor(cents / 100);
  return cents - yen * 100 > 50 ? yen + 1 : yen;
};

test('国税庁 設例(1) 月額表甲欄: 社保控除後356,600円・扶養2人 → 7,020円', () => {
  assert.equal(monthlyTax(420000 - 63400, '甲', 2, 2026), 7020);
});

test('国税庁 設例(2) 月額表乙欄: 80,750円 → 2,473円', () => {
  assert.equal(monthlyTax(80750, '乙', 0, 2026), 2473);
});

test('国税庁 設例(4) 賞与: 前月196,616円・扶養2人 → 2.042%、税額9,564円', () => {
  const r = bonusRate(196616, '甲', 2, 2026);
  assert.equal(r, 2042);
  assert.equal(Math.floor(((554000 - 85593) * r) / 100000), 9564);
});

test('月額表: 公式Excelの全行・全欄（甲0～7人・乙）の境界値が一致する', () => {
  const wb = X.readFile(fileURLToPath(new URL('../official/r8/01-07.xls', import.meta.url)));
  const rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' }).filter((r) => typeof r[0] === 'number');
  assert.equal(rows.length, 231);
  let n = 0;
  for (const r of rows) {
    for (const x of [r[1], r[2] - 1]) {
      for (let d = 0; d <= 7; d++) { assert.equal(monthlyTax(x, '甲', d, 2026), r[3 + d], `${x}円 甲${d}人`); n++; }
      assert.equal(monthlyTax(x, '乙', 0, 2026), r[11], `${x}円 乙`); n++;
    }
  }
  assert.ok(n > 4000);
});

test('月額表: 105,000円未満・740,000円以上の計算式', () => {
  assert.equal(monthlyTax(104999, '甲', 0, 2026), 0);
  assert.equal(monthlyTax(740000, '甲', 0, 2026), 71680);
  assert.equal(monthlyTax(790000, '甲', 0, 2026), 81890); // 71,680 + 50,000×20.42%
  assert.equal(monthlyTax(800000, '甲', 0, 2026), 84238); // 81,890 + 10,000×23.483% = 84,238.3
  assert.equal(monthlyTax(740000, '乙', 0, 2026), 259200);
  assert.equal(monthlyTax(750000, '乙', 0, 2026), 263284); // 259,200 + 10,000×40.84%
  // 扶養8人: 7人の税額から1,610円控除
  assert.equal(monthlyTax(740000, '甲', 8, 2026), 26410 - 1610);
});

test('令和9年分 月額表: 公式Excelの全行・全欄（甲0～7人・乙）の境界値が一致する', () => {
  const wb = X.readFile(fileURLToPath(new URL('../official/r9/01-07.xlsx', import.meta.url)));
  // 令和9年分は先頭の「111,000円未満」の行にも番号があるため、未満欄が数値の行だけを比べる（111,000円未満は下の計算式テスト）
  const rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' }).filter((r) => typeof r[0] === 'number' && typeof r[2] === 'number');
  assert.equal(rows.length, 228);
  let n = 0;
  for (const r of rows) {
    for (const x of [r[1], r[2] - 1]) {
      for (let d = 0; d <= 7; d++) { assert.equal(monthlyTax(x, '甲', d, 2027), r[3 + d], `${x}円 甲${d}人`); n++; }
      assert.equal(monthlyTax(x, '乙', 0, 2027), r[11], `${x}円 乙`); n++;
    }
  }
  assert.ok(n > 4000);
});

test('令和9年分 月額表: 111,000円未満・740,000円以上の計算式、賞与の算出率', () => {
  assert.equal(monthlyTax(110999, '甲', 0, 2027), 0);
  assert.equal(monthlyTax(264840, '甲', 0, 2027), 6470); // 令和8年分は 6,650円
  assert.equal(monthlyTax(740000, '甲', 0, 2027), 71000);
  assert.equal(monthlyTax(765432, '甲', 0, 2027), 76193); // 71,000 + 25,432×20.42%
  assert.equal(monthlyTax(2000000, '甲', 0, 2027), 491552); // 377,200 + 280,000×40.84%
  assert.equal(monthlyTax(750000, '乙', 0, 2027), 263084); // 259,000 + 10,000×40.84%
  assert.equal(monthlyTax(2000000, '乙', 0, 2027), 787946); // 659,300 + 280,000×45.945%
  assert.equal(monthlyTax(740000, '甲', 8, 2027), 25740 - 1610);
  assert.equal(bonusRate(86999, '甲', 0, 2027), 0);
  assert.equal(bonusRate(87000, '甲', 0, 2027), 2042);
  assert.equal(bonusRate(224000, '乙', 0, 2027), 20420);
});

test('協会けんぽ 北海道 令和8年度 公式料額表（全50等級）と一致する', () => {
  const hk = kenpo['北海道'];
  const r8 = RATES.kyokai['北海道'].at(-1);
  assert.equal(Math.round(hk.rates.health * 100000), r8.health);
  assert.equal(Math.round(hk.rates.healthCare * 100000), r8.health + r8.care);
  assert.equal(Math.round(hk.rates.support * 100000), RATES.support[0].rate);
  assert.equal(Math.round(hk.rates.pension * 100000), RATES.pension[0].rate);
  assert.deepEqual(hk.grades.map((g) => g.standard), RATES.healthGrades);
  for (const g of hk.grades) {
    assert.equal(shareRound(g.standard, r8.health), officialYen(g.healthHalf), `健保 ${g.standard}`);
    assert.equal(shareRound(g.standard, r8.health + r8.care), officialYen(g.healthCareHalf), `健保+介護 ${g.standard}`);
    assert.equal(shareRound(g.standard, 230), officialYen(g.supportHalf), `支援金 ${g.standard}`);
    if (g.pensionHalf !== null) {
      const std = Math.min(RATES.pensionMax, Math.max(RATES.pensionMin, g.standard));
      assert.equal(shareRound(std, 18300), officialYen(g.pensionHalf), `厚年 ${g.standard}`);
    }
  }
});

test('端数処理: 50銭ちょうどは切捨て、50銭超は切上げ', () => {
  assert.equal(shareRound(101, 500, 1), 1); // 0.505円 → 1円
  assert.equal(shareRound(100, 500, 1), 0); // 0.5円 → 0円
});

// ---- 検算全体のテスト ----
const client = { name: 'テスト歯科', prefecture: '北海道', kenpo: 'kyokai', shahoTiming: '翌月', koyoType: '一般' };
const emp = {
  name: 'テスト 花子', birthDate: '1980-05-10', payType: 'monthly', baseSalary: 250000,
  fixedAllowances: [{ name: '資格手当', amount: 10000 }], standardMonthly: 280000,
  shaho: true, koyo: true, taxColumn: '甲', dependents: 1, residentTaxJune: 12300, residentTaxOther: 11800,
};
// 2026年11月25日支給（10月分保険料）：45歳 → 介護あり、支援金あり
// 健保 280,000×10.28%/2=14,392 / 介護 280,000×1.62%/2=2,268 / 支援金 322 / 厚年 25,620
// 総支給 250,000+10,000+8,000(通勤・非課税)=268,000 雇用 268,000×0.5%=1,340
// 社保計 14,392+2,268+322+25,620+1,340=43,942 課税対象 260,000−43,942=216,058 → 甲1人 216,000～217,000 = 3,300
const goodSlip = () => ({
  kind: 'salary', payDate: '2026-11-25',
  earnings: [
    { name: '基本給', amount: 250000, type: 'basic' },
    { name: '資格手当', amount: 10000, type: 'allowance' },
    { name: '通勤手当', amount: 8000, type: 'commute', taxable: false },
  ],
  grossTotal: 268000,
  deductions: { health: 14392, care: 2268, support: 322, pension: 25620, employment: 1340, incomeTax: 3300, residentTax: 11800 },
  otherDeductions: [],
  deductionTotal: 14392 + 2268 + 322 + 25620 + 1340 + 3300 + 11800,
  netPay: 268000 - (14392 + 2268 + 322 + 25620 + 1340 + 3300 + 11800),
});

test('検算: 正しい給与明細は「正常」', () => {
  const r = verify(client, emp, goodSlip());
  assert.equal(r.status, 'ok', JSON.stringify(r.checks.filter((c) => c.status !== 'ok'), null, 1));
});

test('検算: 介護込みで健康保険を表示する明細も「正常」', () => {
  const s = goodSlip();
  s.deductions.health = shareRound(280000, 11900); // 16,660
  delete s.deductions.care;
  s.deductionTotal = s.deductionTotal - 14392 - 2268 + 16660;
  s.netPay = 268000 - s.deductionTotal;
  const r = verify(client, emp, s);
  assert.equal(r.status, 'ok', JSON.stringify(r.checks.filter((c) => c.status !== 'ok'), null, 1));
});

test('検算: 健康保険料に支援金を含めた明細は「要修正」（支援金は別に控除）', () => {
  const s = goodSlip();
  s.deductions.health = 14392 + 322; // 支援金を健保に含めている
  s.deductions.support = null;
  const r = verify(client, emp, s);
  const h = r.checks.find((c) => c.key === 'health');
  assert.equal(h.status, 'fix');
  assert.equal(h.expected, 14392);
  assert.match(h.basis, /保険料額表 第21等級/);
});

test('検算: 基本給は検算しない', () => {
  const s = goodSlip();
  s.earnings[0].amount = 240000; s.grossTotal = 258000; // 登録の基本給と違っても判定しない
  s.deductionTotal = goodSlip().deductionTotal; s.netPay = 258000 - s.deductionTotal;
  const r = verify(client, emp, s);
  assert.equal(r.checks.find((c) => c.key === 'basic'), undefined);
  assert.equal(r.checks.find((c) => c.key === 'gross').status, 'ok');
});

test('検算: 支援金の控除漏れ・源泉税の誤りは「要修正」で差額を出す', () => {
  const s = goodSlip();
  s.deductions.support = 0;
  s.deductions.incomeTax = 3000;
  const r = verify(client, emp, s);
  assert.equal(r.status, 'fix');
  const sup = r.checks.find((c) => c.key === 'support');
  assert.equal(sup.status, 'fix');
  assert.equal(sup.diff, 322);
  const tax = r.checks.find((c) => c.key === 'incomeTax');
  assert.equal(tax.expected, 3300);
  assert.equal(tax.diff, 300);
});

test('検算: 情報不足（扶養人数・生年月日なし）は推測せず「要確認」', () => {
  const r = verify(client, { ...emp, dependents: null, birthDate: null }, goodSlip());
  assert.equal(r.status, 'check');
  assert.equal(r.checks.find((c) => c.key === 'incomeTax').status, 'check');
  assert.equal(r.checks.find((c) => c.key === 'pension').status, 'check');
});

test('検算: 2026年4月支給（3月分保険料）は支援金なし・3月以降の新料率', () => {
  const s = goodSlip();
  s.payDate = '2026-04-24';
  const r = verify(client, emp, s);
  assert.equal(r.checks.find((c) => c.key === 'support').expected, 0);
  assert.equal(r.expected.health, 14392);
});

test('検算: 賞与（国税庁設例と同じ前月給与・扶養2人）', () => {
  const r = verify(client, { ...emp, dependents: 2 }, {
    kind: 'bonus', payDate: '2026-12-10',
    earnings: [{ name: '賞与', amount: 554000, type: 'bonus' }], grossTotal: 554000,
    deductions: {}, otherDeductions: [],
  }, { prevMonthAfterSI: 196616 });
  // 標準賞与額554,000: 健保28,476 介護4,487 支援金637 厚年50,691 雇用2,770
  assert.equal(r.expected.care, 0); // 資料に介護欄がない → 健保に介護込みで計算
  const hc = shareRound(554000, 11900);
  assert.equal(r.checks.find((c) => c.key === 'health').expected, hc);
  const si = hc + 637 + 50691 + 2770;
  assert.equal(r.expected.incomeTax, Math.floor(((554000 - si) * 2042) / 100000));
});

test('検算: 健康保険・支援金は等級から保険料額表を引く（料率未登録の支部でも可）', async () => {
  const { kenpoRow } = await import('../app/js/calc.js');
  const t = kenpo['東京'].grades.find((g) => g.standard === 280000);
  const row = kenpoRow('東京', '2026-10', 280000);
  assert.equal(row.grade, 21);
  assert.equal(row.h, Math.round(t.healthHalf * 100));
  assert.equal(row.s, Math.round(t.supportHalf * 100));
  // 東京の協会けんぽ（rates.jsに料率なし）でも、表から健康保険・支援金を検算できる
  const r = verify({ ...client, prefecture: '東京' }, { ...emp, birthDate: '1990-01-01' }, { ...goodSlip(), deductions: { ...goodSlip().deductions, health: 1, care: null } });
  const h = r.checks.find((c) => c.key === 'health');
  assert.equal(h.expected, Math.floor(t.healthHalf) + (t.healthHalf % 1 > 0.5 ? 1 : 0));
  assert.match(h.basis, /協会けんぽ東京 保険料額表 第21等級/);
  assert.equal(r.checks.find((c) => c.key === 'support').basis.includes('保険料額表'), true);
  // 表のない年度（令和7年度：2026年2月分）は料率で計算
  assert.equal(kenpoRow('北海道', '2026-02', 280000), null);
});

test('検算: 給与額と異なる登録等級から全支部・全等級の保険料を照合する', () => {
  for (const [prefecture, table] of Object.entries(kenpo)) {
    for (const g of table.grades) {
      // 給与額は同じまま、社員登録の等級だけを変える。介護込みの公式折半額と照合する。
      const slip = goodSlip();
      slip.deductions.health = officialYen(g.healthCareHalf);
      delete slip.deductions.care;
      slip.deductions.support = officialYen(g.supportHalf);
      const r = verify({ ...client, prefecture }, { ...emp, standardMonthly: g.standard }, slip);
      const h = r.checks.find((c) => c.key === 'health');
      const s = r.checks.find((c) => c.key === 'support');
      const label = `${prefecture} ${g.grade}等級`;
      assert.equal(h.expected, slip.deductions.health, label);
      assert.equal(h.status, 'ok', label);
      assert.ok(h.basis.includes(`標準報酬月額 ${g.standard.toLocaleString('ja-JP')}円`), label);
      assert.equal(s.expected, slip.deductions.support, label);
      assert.equal(s.status, 'ok', label);
      if (g.pensionHalf !== null) assert.equal(r.expected.pension, officialYen(g.pensionHalf), label);
    }
  }
});

test('検算: 登録等級を変更すると保険料の差を検出し、等級未登録なら推測しない', () => {
  const r = verify(client, { ...emp, standardMonthly: 300000 }, goodSlip());
  for (const key of ['health', 'care', 'support', 'pension']) {
    assert.equal(r.checks.find((c) => c.key === key).status, 'fix', key);
  }
  const missing = verify(client, { ...emp, standardMonthly: null }, goodSlip());
  for (const key of ['health', 'care', 'support', 'pension']) {
    const c = missing.checks.find((c) => c.key === key);
    assert.equal(c.status, 'check', key);
    assert.equal(c.expected, null, key);
  }
});

test('検算: 社会保険が未登録でも等級があれば「加入」として検算する', () => {
  const r = verify(client, { ...emp, shaho: null }, goodSlip());
  assert.equal(r.status, 'ok', JSON.stringify(r.checks.filter((c) => c.status !== 'ok'), null, 1));
  assert.ok(r.notes.some((n) => n.includes('等級が登録されているので')));
});

test('検算: 生年月日が未登録でも等級から健保（介護あり・なし両方）と厚年の金額を出す', () => {
  const s = goodSlip();
  s.deductions.health = 14392 + 2268; delete s.deductions.care; // 介護込み
  const r = verify(client, { ...emp, birthDate: null }, s);
  const h = r.checks.find((c) => c.key === 'health');
  assert.equal(h.status, 'check');
  assert.equal(h.expected, 16660);
  assert.match(h.basis, /介護保険なし（40歳未満・65歳以上）14,392円／介護保険あり（40～64歳）16,660円/);
  assert.ok(h.internal); // 事務所の登録漏れなので返信文には載せない
  const p = r.checks.find((c) => c.key === 'pension');
  assert.equal(p.expected, 25620);
  assert.equal(p.status, 'check');
  assert.equal(r.checks.find((c) => c.key === 'incomeTax').status, 'ok'); // 社保が確定するので源泉税も検算できる
});

test('検算: 2026年12月25日支給の給与292,000円に登録済みの健保21等級を使う', () => {
  const slip = {
    ...goodSlip(),
    payDate: '2026-12-25',
    closingDate: '2026-11-30',
    earnings: [{ name: '基本給', amount: 292000, type: 'basic' }],
    grossTotal: 292000,
    deductions: { health: 17850, support: 345, pension: 27450, employment: 1460, incomeTax: 5890, residentTax: 0 },
    deductionTotal: 52995,
    netPay: 239005,
  };
  const registered = { ...emp, standardMonthly: '280,000', dependents: 0, residentTaxOther: 0 };
  const result = verify({ ...client, shahoTiming: '翌月' }, registered, slip);
  const check = (key) => result.checks.find((row) => row.key === key);
  for (const [key, amount] of Object.entries({
    health: 16660, support: 322, pension: 25620, employment: 1460,
    incomeTax: 6000, deductionTotal: 50062, netPay: 241938,
  })) assert.equal(check(key).expected, amount, key);
  assert.equal(result.expected.afterSI, 247938);
  assert.match(check('health').basis, /社員登録の標準報酬月額を使用.*第21等級.*280,000円.*2026-11/);
  assert.match(check('pension').basis, /社員登録の標準報酬月額を使用.*第18等級.*280,000円/);

  const missing = verify(client, { ...registered, standardMonthly: null }, slip);
  for (const key of ['health', 'support', 'pension', 'incomeTax', 'deductionTotal', 'netPay']) {
    const row = missing.checks.find((entry) => entry.key === key);
    assert.equal(row.status, 'check', key);
    assert.equal(row.expected, null, key);
    if (key !== 'incomeTax') assert.match(row.basis, /等級未登録・要確認/);
  }
});

// ---- 支給日による税額表の自動選択・令和9年度の料率が未登録のときの扱い（架空データ） ----
const atPay = (payDate, incomeTax) => {
  const s = goodSlip();
  s.payDate = payDate;
  s.deductionTotal = s.deductionTotal - s.deductions.incomeTax + incomeTax;
  s.deductions.incomeTax = incomeTax;
  s.netPay = 268000 - s.deductionTotal;
  return s;
};
const byKey = (r, k) => r.checks.find((c) => c.key === k);

test('支給日で税額表を自動選択: 2026年12月支給は令和8年分、2027年1月支給は令和9年分', () => {
  const after = 216058; // 社会保険料等控除後（goodSlip と同じ）
  const r8 = monthlyTax(after, '甲', 1, 2026), r9 = monthlyTax(after, '甲', 1, 2027);
  assert.equal(r8, 3300);
  assert.notEqual(r8, r9);
  const dec = verify(client, emp, atPay('2026-12-25', r8));
  assert.equal(dec.status, 'ok', JSON.stringify(dec.checks.filter((c) => c.status !== 'ok'), null, 1));
  assert.match(byKey(dec, 'incomeTax').basis, /令和8年分/);
  const jan = verify(client, emp, atPay('2027-01-25', r9));
  assert.equal(jan.status, 'ok', JSON.stringify(jan.checks.filter((c) => c.status !== 'ok'), null, 1));
  assert.match(byKey(jan, 'incomeTax').basis, /令和9年分/);
  // 2027年1月支給なのに令和8年分の税額で控除していれば「要修正」
  const wrong = verify(client, emp, atPay('2027-01-25', r8));
  assert.equal(byKey(wrong, 'incomeTax').status, 'fix');
  assert.equal(byKey(wrong, 'incomeTax').diff, r9 - r8);
});

test('令和9年度の保険料額表・料率が未登録なら、古い料率で計算せず「要確認」（厚生年金は計算、源泉税は社保が確定しないため要確認）', () => {
  // 2027年4月25日支給：保険料は3月分（協会けんぽ令和9年度）、雇用保険は4月締め（令和9年度）
  const r = verify(client, emp, atPay('2027-04-25', monthlyTax(216058, '甲', 1, 2027)));
  for (const k of ['health', 'care', 'support', 'employment']) {
    const c = byKey(r, k);
    assert.equal(c.status, 'check', k);
    assert.equal(c.expected, null, k);
    assert.match(c.basis, /令和9年度.*未登録/, k);
    assert.equal(c.internal, true, k);
  }
  assert.equal(byKey(r, 'pension').status, 'ok');
  assert.equal(byKey(r, 'incomeTax').status, 'check');
  assert.match(byKey(r, 'incomeTax').basis, /社会保険料が確定しない/);
  // 2027年3月25日支給（2月分保険料・3月締め）は令和8年度の料率のまま計算できる
  const mar = verify(client, emp, atPay('2027-03-25', monthlyTax(216058, '甲', 1, 2027)));
  assert.equal(mar.status, 'ok', JSON.stringify(mar.checks.filter((c) => c.status !== 'ok'), null, 1));
});

test('令和9年分 月額表: 甲欄・乙欄・扶養0～8人の境界（±1円）', () => {
  // 境界の前後で税額表の行が切り替わること（111,000円・740,000円・1,720,000円）
  assert.equal(monthlyTax(110999, '乙', 0, 2027), Math.floor((110999 * 3063) / 100000));
  assert.equal(monthlyTax(111000, '甲', 0, 2027), 140);
  assert.equal(monthlyTax(111000, '乙', 0, 2027), 4000);
  assert.equal(monthlyTax(739999, '甲', 0, 2027), 70690);
  assert.equal(monthlyTax(740000, '甲', 0, 2027), 71000);
  assert.equal(monthlyTax(739999, '乙', 0, 2027), 257500);
  assert.equal(monthlyTax(740000, '乙', 0, 2027), 259000);
  assert.equal(monthlyTax(1719999, '乙', 0, 2027), 259000 + Math.floor((979999 * 40840) / 100000));
  assert.equal(monthlyTax(1720000, '乙', 0, 2027), 659300);
  assert.equal(monthlyTax(1720000, '甲', 7, 2027), 331940);
  for (const x of [740000, 1720000]) assert.equal(monthlyTax(x, '甲', 9, 2027), monthlyTax(x, '甲', 7, 2027) - 1610 * 2);
});

test('支給日の年の変わり目: 12月31日は令和8年分、1月1日は令和9年分、賞与も支給日で表を選び円未満切捨て、2028年分は未登録で要確認', () => {
  const after = 216058;
  const r8 = monthlyTax(after, '甲', 1, 2026), r9 = monthlyTax(after, '甲', 1, 2027);
  assert.match(byKey(verify(client, emp, atPay('2026-12-31', r8)), 'incomeTax').basis, /令和8年分/);
  assert.match(byKey(verify(client, emp, atPay('2027-01-01', r9)), 'incomeTax').basis, /令和9年分/);
  const bonus = (payDate) => verify(client, { ...emp, dependents: 2 }, {
    kind: 'bonus', payDate, earnings: [{ name: '賞与', amount: 554000, type: 'bonus' }], grossTotal: 554000,
    deductions: {}, otherDeductions: [],
  }, { prevMonthAfterSI: 196616 });
  const b8 = bonus('2026-12-10'), b9 = bonus('2027-01-15');
  const a8 = b8.expected.afterSI, a9 = b9.expected.afterSI;
  assert.equal(b8.expected.incomeTax, Math.floor((a8 * bonusRate(196616, '甲', 2, 2026)) / 100000));
  assert.equal(b9.expected.incomeTax, Math.floor((a9 * bonusRate(196616, '甲', 2, 2027)) / 100000));
  assert.match(byKey(b9, 'incomeTax').basis, /円未満切捨て/);
  const y28 = byKey(verify(client, emp, atPay('2028-01-25', r9)), 'incomeTax');
  assert.equal(y28.status, 'check');
  assert.equal(y28.expected, null);
});

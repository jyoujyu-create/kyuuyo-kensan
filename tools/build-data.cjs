// 国税庁・協会けんぽの公式Excelから、アプリ用の税額表データを作るスクリプト
// 使い方: node tools/build-data.cjs <年> <月額表xls> <賞与算出率xls> [協会けんぽ料額表xlsx]
//   例: node tools/build-data.cjs 2026 official/r8/01-07.xls official/r8/15-16.xls official/r8/kenpo-r8ippan3.xlsx
// 出力: app/data/tax-<年>.js （源泉所得税の月額表・賞与算出率表）
//       test/fixtures/kenpo-<年>.json （協会けんぽ公式料額表。テストの照合用）
const fs = require('fs');
const path = require('path');
const X = require('xlsx');

const [year, monthlyFile, bonusFile, kenpoFile] = process.argv.slice(2);
if (!year || !monthlyFile || !bonusFile) {
  console.error('使い方: node tools/build-data.cjs <年> <月額表xls> <賞与算出率xls> [協会けんぽxlsx]');
  process.exit(1);
}
const root = path.join(__dirname, '..');
const sheetRows = (file, name) => {
  const wb = X.readFile(file);
  return X.utils.sheet_to_json(wb.Sheets[name || wb.SheetNames[0]], { header: 1, defval: '' });
};
const yen = (v) => (typeof v === 'number' ? v : Number(String(v).replace(/[,円\s]/g, '')));

// ---- 月額表 ----
const m = sheetRows(monthlyFile);
const rows = m.filter((r) => typeof r[0] === 'number').map((r) => [r[1], r[2], ...r.slice(3, 11), r[11]]);
// 740,000円以上の各段階（「○○円」の行）: [金額, 甲0..7人, 乙(あれば)]
const steps = m
  .filter((r) => typeof r[0] !== 'number' && /^\d{1,3}(,\d{3})+円$/.test(String(r[1]).trim()) && typeof r[3] === 'number')
  .map((r) => ({ amount: yen(r[1]), kou: r.slice(3, 11), otsu: typeof r[11] === 'number' ? r[11] : null }));
// 各段階を超える部分に掛ける率（表の文言から読み取る）
const kouRates = [];
m.forEach((r) => {
  // 令和9年分の表は「…金額のう／ち740,000円を超える…」と文が2行に分かれるため、行頭の「ち」も許す
  const mm = String(r[3]).match(/(?:^|\s|ち)([\d,]+)円を超える金額の([\d.]+)％に相当する金額を加算した金額/);
  if (mm) kouRates.push({ over: yen(mm[1]), pct: mm[2] });
});
const otsuRules = [];
m.forEach((r) => {
  const mm = String(r[11]).match(/^([\d,]+)円に、.*うち([\d,]+)円を超える金額の([\d.]+)％/);
  if (mm) otsuRules.push({ base: yen(mm[1]), over: yen(mm[2]), pct: mm[3] });
});
const pctToPcm = (p) => Math.round(Number(p) * 1000); // 20.42% -> 20420 (10万分率)
const kouHigh = steps.map((s, i) => {
  const r = kouRates.find((k) => k.over === s.amount);
  if (!r) throw new Error('率が見つかりません: ' + s.amount);
  return { from: s.amount, to: steps[i + 1] ? steps[i + 1].amount : null, base: s.kou, pcm: pctToPcm(r.pct) };
});
const uniqOtsu = [...new Map(otsuRules.map((o) => [o.over, o])).values()]
  .sort((a, b) => a.over - b.over)
  .map((o) => ({ from: o.over, base: o.base, pcm: pctToPcm(o.pct) }));
const lowMatch = String(m.find((r) => r[2] === '円未満')[11]).match(/([\d.]+)％/);
const monthly = {
  zeroBelow: rows[0][0],
  otsuLowPcm: pctToPcm(lowMatch[1]),
  rows,
  kouHigh,
  otsuHigh: uniqOtsu,
  over7Deduction: 1610,
};

// ---- 賞与算出率表 ----
const b = sheetRows(bonusFile);
const bonus = { kou: [], otsu: [] };
b.forEach((r) => {
  if (typeof r[0] !== 'number') return;
  const pcm = pctToPcm(r[0]);
  const band = (lo, hi) => {
    if (lo === '') return null;
    if (hi === '千円未満') return [0, lo * 1000];
    if (hi === '千円以上') return [lo * 1000, null];
    return [lo * 1000, hi * 1000];
  };
  const kou = [];
  for (let d = 0; d < 8; d++) kou.push(band(r[2 + d * 2], r[3 + d * 2]));
  bonus.kou.push({ pcm, bands: kou });
  const o = band(r[18], r[19]);
  if (o) bonus.otsu.push({ pcm, band: o });
});

const out = { year: Number(year), source: '国税庁 給与所得の源泉徴収税額表（月額表）・賞与に対する源泉徴収税額の算出率の表', monthly, bonus };
const outFile = path.join(root, 'app', 'data', `tax-${year}.js`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `// 自動生成ファイル（tools/build-data.cjs）。手で編集しないでください。\nexport default ${JSON.stringify(out)};\n`);
console.log('月額表', rows.length, '行 / 高額段階', kouHigh.length, '/ 乙高額', uniqOtsu.length, '/ 賞与', bonus.kou.length, '行 ->', outFile);

// ---- 協会けんぽ 料額表（照合テスト用） ----
if (kenpoFile) {
  const wb = X.readFile(kenpoFile);
  const fixture = {};
  for (const pref of wb.SheetNames) {
    const r = X.utils.sheet_to_json(wb.Sheets[pref], { header: 1, defval: '' });
    const rate = r.find((x) => x[0] === '等級');
    fixture[pref] = {
      rates: { health: rate[5], healthCare: rate[7], support: rate[9], pension: rate[11] },
      grades: r
        .filter((x) => x[0] !== '' && typeof x[1] === 'number' && typeof x[5] === 'number')
        .map((x) => ({ grade: String(x[0]), standard: x[1], healthHalf: x[6], healthCareHalf: x[8], supportHalf: x[10], pensionHalf: x[12] === '' ? null : x[12] })),
    };
  }
  const fx = path.join(root, 'test', 'fixtures', `kenpo-${year}.json`);
  fs.mkdirSync(path.dirname(fx), { recursive: true });
  fs.writeFileSync(fx, JSON.stringify(fixture));
  console.log('協会けんぽ', Object.keys(fixture).length, '支部 ->', fx);

  // アプリ用：等級 → 標準報酬月額、支部ごとの折半額（健保・健保＋介護・支援金）
  const r2 = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : null);
  const any = Object.values(fixture)[0];
  const app = {
    year: Number(year),
    from: `${year}-03`, // 協会けんぽは3月分（4月納付分）から新年度の料率
    grades: any.grades.map((g) => [Number(String(g.grade).match(/^\d+/)[0]), g.standard]),
    prefectures: Object.fromEntries(Object.entries(fixture).map(([p, v]) => [p, v.grades.map((g) => [r2(g.healthHalf), r2(g.healthCareHalf), r2(g.supportHalf)])])),
  };
  const out = path.join(root, 'app', 'data', `kenpo-${year}.js`);
  fs.writeFileSync(out, `// 協会けんぽ 健康保険・厚生年金保険の保険料額表（令和${year - 2018}年度）から自動作成
// grades: [等級, 標準報酬月額]／prefectures: 支部ごとに等級順の [健康保険 折半額, 健保＋介護 折半額, 子ども・子育て支援金 折半額]
export default ${JSON.stringify(app)};
`);
  console.log('アプリ用 料額表 ->', out);
}

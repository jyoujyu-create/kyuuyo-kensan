// 給与一覧表（Excel／CSV）をAIなしで読むテスト（架空のデータ）
import test from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { parsePayrollGrid, sheetToGrid, toDate, toYen, toHoursVal, toMonth, applyPayRule, payRuleOf } from '../app/js/sheet.js';
import { parseCsv } from '../app/js/importer.js';

// 従業員が「列」に並ぶ一覧表
const COLS = [
  ['令和8年11月分 給与一覧表'],
  ['支給日', '令和8年11月25日'],
  ['氏名', '架空　一郎', '架空　花子', '', '合計'],
  ['勤務時間', '', '135:38', '', ''],
  ['時給', '', '1,380', '', ''],
  ['基本給', '200,000', '187,174', '0', '387,174'],
  ['職務手当', '10,000', '', '0', '10,000'],
  ['資格給', '3,000', '', '0', '3,000'],
  ['欠勤減額', '0', '', '0', '0'],
  ['通勤手当', '5,000', '', '0', '5,000'],
  ['総支給額', '218,000', '187,174', '0', '405,174'],
  ['健康保険', '10,000', '', '0', ''],
  ['子ども子育て支援金', '230', '', '0', ''],
  ['厚生年金', '18,300', '', '0', ''],
  ['雇用保険', '1,090', '935', '0', ''],
  ['社保合計', '29,620', '935', '0', ''],
  ['課税対象額', '183,380', '186,239', '0', ''],
  ['所得税', '3,000', '3,840', '0', ''],
  ['住民税', '5,000', '', '0', ''],
  ['互助会費', '500', '', '0', ''],
  ['控除合計', '38,120', '4,775', '0', ''],
  ['差引支給額', '179,880', '182,399', '0', ''],
];

test('従業員が列に並ぶ表（合計列・空の列は除く）', () => {
  const d = parsePayrollGrid(COLS);
  assert.equal(d.payDate, '2026-11-25');
  assert.equal(d.kind, 'salary');
  assert.deepEqual(d.employees.map((e) => e.name), ['架空　一郎', '架空　花子']);
  const [a, b] = d.employees;
  assert.deepEqual(a.earnings, [
    { name: '基本給', amount: 200000, type: 'basic' }, { name: '職務手当', amount: 10000, type: 'allowance' },
    { name: '資格給', amount: 3000, type: 'allowance' }, { name: '通勤手当', amount: 5000, type: 'commute' },
  ]);
  assert.equal(a.grossTotal, 218000);
  assert.deepEqual([a.health, a.care, a.support, a.pension, a.employment, a.incomeTax, a.residentTax], [10000, null, 230, 18300, 1090, 3000, 5000]);
  assert.deepEqual(a.otherDeductions, [{ name: '互助会費', amount: 500 }]);
  assert.equal(a.netPay, 179880);
  assert.ok(Math.abs(b.hours - 135.6333) < 0.001);
  assert.equal(b.hourlyWage, 1380);
  assert.equal(b.health, 0); // 行はあるが空欄 → 0円
  assert.equal(b.incomeTax, 3840);
  assert.ok(d.warnings.some((w) => w.includes('資格給')));
  assert.ok(d.warnings.some((w) => w.includes('社保合計')));
});

test('従業員が行に並ぶCSV（Excelファイル経由でも同じ）', () => {
  const csv = [
    '社員No,氏名,基本給,残業手当,総支給額,健康保険料,介護保険料,厚生年金,雇用保険料,所得税,住民税,控除計,差引支給額',
    '1,架空 一郎,"250,000",12000,262000,12800,2000,22875,1310,5000,8000,51985,210015',
    '2,架空 花子,180000,,180000,0,0,0,900,2000,0,2900,177100',
    ',合計,430000,12000,442000,12800,2000,22875,2210,7000,8000,54885,387115',
  ].join('\r\n');
  const d = parsePayrollGrid(parseCsv(csv));
  assert.equal(d.employees.length, 2);
  assert.equal(d.employees[0].name, '架空　一郎');
  assert.deepEqual(d.employees[0].earnings.map((x) => x.type), ['basic', 'overtime']);
  assert.equal(d.employees[0].care, 2000);
  assert.equal(d.employees[1].netPay, 177100);
  assert.equal(d.payDate, null);
  assert.ok(d.warnings.some((w) => w.startsWith('支給日')));

  // 同じ表を本物のExcelファイルにして読む
  const ws = XLSX.utils.aoa_to_sheet(parseCsv(csv).map((r) => r.map((v) => (/^\d+$/.test(v) ? Number(v) : v))));
  const wb = XLSX.read(XLSX.write({ SheetNames: ['S'], Sheets: { S: ws } }, { type: 'buffer', bookType: 'xlsx' }), { cellDates: true });
  const d2 = parsePayrollGrid(sheetToGrid(XLSX, wb.Sheets.S));
  assert.equal(d2.employees[0].grossTotal, 262000);
});

test('給与一覧表でない表は読まない', () => {
  assert.equal(parsePayrollGrid([['りんご', '100'], ['みかん', '200']]), null);
});

test('日付・金額・時間の書き方', () => {
  assert.equal(toDate('R8.12.10'), '2026-12-10');
  assert.equal(toDate('2026/4/1'), '2026-04-01');
  assert.equal(toYen('△1,610'), -1610);
  assert.equal(toYen('¥12,000'), 12000);
  assert.equal(toHoursVal('135時間38分').toFixed(4), '135.6333');
});

test('合計欄が空欄の表：各項目を合計して入れる／時間と分の2行／端数調整欄は読まない', () => {
  const g = [
    ['令和8年11月分'],
    ['氏名', '架空一郎', '架空花子', '', '合計'],
    ['基本給', '200,000', '150,000', '0'],
    ['職務手当', '10,000', '0'],
    ['欠勤減額', '0', '0'],
    ['総支給'],
    ['健康保険', '10,000', ''],
    ['雇用保険', '1,050', '750'],
    ['所得税', '3,000', '2,000'],
    ['住民税', '5,000', ''],
    ['控除合計'],
    ['差引支給'],
    ['時給', '', '1,000'],
    ['時間', '', '150'],
    ['分', '', '30'],
    ['＜端数調整＞'],
    ['雇用保険', '1,050.0', '750.9'],
  ];
  const d = parsePayrollGrid(g);
  const [a, b] = d.employees;
  assert.deepEqual([a.grossTotal, a.deductionTotal, a.netPay], [210000, 19050, 190950]);
  assert.deepEqual([b.grossTotal, b.deductionTotal, b.netPay], [150000, 2750, 147250]);
  assert.equal(b.employment, 750); // 端数調整欄の750.9は読まない
  assert.equal(b.hours, 150.5);
  assert.ok(d.warnings.some((w) => w.includes('空欄だったため')));
  assert.ok(!d.warnings.some((w) => w.includes('2回')));
});

test('支給日がなく「○月分」だけの表：顧問先の締め日・支給日から入れる', () => {
  assert.equal(toMonth('令和8年11月分'), '2026-11');
  assert.equal(toMonth('2026年12月分 給与'), '2026-12');
  const d = parsePayrollGrid([['氏名', '架空一郎'], ['基本給', '200,000'], ['総支給額', '200,000']], '令和8年11月分');
  assert.equal(d.month, '2026-11');
  applyPayRule(d, payRuleOf({})); // 登録がなければ 末日締め・翌月25日支給
  assert.deepEqual([d.payDate, d.closingDate], ['2026-12-25', '2026-11-30']);
  assert.ok(d.warnings[0].includes('末日締め・翌月25日支給'));
  assert.ok(!d.warnings.some((w) => w.startsWith('支給日が見つかり')));
  // 支給日だけ分かっているとき：締日を入れる（20日締め・当月末日支給）
  const e = applyPayRule({ kind: 'salary', payDate: '2027-02-28', closingDate: null, warnings: [] }, payRuleOf({ closeDay: '20', payMonth: '当月', payDay: '末日' }));
  assert.equal(e.closingDate, '2027-02-20');
  // 賞与には使わない
  assert.equal(applyPayRule({ kind: 'bonus', payDate: null, month: '2026-12', warnings: [] }, payRuleOf({})).payDate, null);
});

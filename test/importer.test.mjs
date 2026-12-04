// 社員情報一覧表CSV取込のテスト（架空のデータ）
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEmployeeCsv, mergeEmployees, normName } from '../app/js/importer.js';
import { shareRound } from '../app/js/calc.js';

const CSV = [
  '社員No,氏名,生年月日,入社年月日,退職年月日,税額表,世帯主氏名,世帯主続柄名,普通徴収,計,年少扶養,ひとり親',
  '1,髙橋　一郎,1970/1/2,2020/4/1,,甲欄,髙橋　一郎,本人,該当しない,2,0,0',
  '2,架空　花子,,2021/4/1,,甲欄,架空　次郎,本人,該当しない,1,1,1',
  '3,退職　三郎,1990/3/3,2019/4/1,2025/3/31,甲欄,,本人,該当しない,0,0,0',
  '4,乙欄　四郎,1995/4/4,2024/4/1,,乙欄,,本人,該当する,0,0,0',
].join('\r\n');

test('CSVから氏名・生年月日・甲乙・扶養人数を取り込む', () => {
  const { employees, warnings } = parseEmployeeCsv(CSV);
  assert.equal(employees.length, 3); // 退職者は除く
  assert.deepEqual(employees[0], { ...employees[0], name: '髙橋　一郎', birthDate: '1970-01-02', taxColumn: '甲', dependents: 2 });
  assert.equal(employees[2].taxColumn, '乙');
  assert.equal(employees[2].futsuChoshu, true);
  assert.ok(warnings.some((w) => w.includes('退職')));
  assert.ok(warnings.some((w) => w.startsWith('架空　花子：生年月日')));
  assert.ok(warnings.some((w) => w.includes('世帯主氏名が「架空　次郎」')));
});

test('既存の従業員は名前（異体字・空白を無視）で照合して更新、加入状況は推測しない', () => {
  const existing = [{ id: 'a', name: '高橋一郎', shaho: true, koyo: true, standardMonthly: 300000 }];
  const { employees } = parseEmployeeCsv(CSV);
  let n = 0;
  const r = mergeEmployees(existing, employees, () => `n${n++}`);
  assert.deepEqual(r, { added: 2, updated: 1 });
  assert.equal(existing[0].standardMonthly, 300000); // 取り込めない項目はそのまま
  assert.equal(existing[0].dependents, 2);
  const otsu = existing.find((e) => normName(e.name) === '乙欄四郎');
  assert.equal(otsu.shaho, null);
  assert.equal(otsu.residentTaxOther, 0); // 普通徴収
});

test('端数処理の方法（法定・四捨五入・切捨て・切上げ）', () => {
  // 190,000円 × 0.23% ÷ 2 = 218.5円
  assert.equal(shareRound(190000, 230, 2, '法定'), 218);
  assert.equal(shareRound(190000, 230, 2, '四捨五入'), 219);
  // 187,174円 × 0.5% = 935.87円
  assert.equal(shareRound(187174, 500, 1, '法定'), 936);
  assert.equal(shareRound(187174, 500, 1, '切捨て'), 935);
  assert.equal(shareRound(187000, 500, 1, '切上げ'), 935); // 端数なし
});

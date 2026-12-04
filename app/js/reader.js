// 給与資料の読み取り
// ・Excel/CSV は端末内でテキストに変換
// ・写真/PDF はそのまま AI（Claude）に送って読み取り
// ・AIは「読み取り」だけに使い、計算は calc.js で行います
import { b64 } from './store.js';

const API_URL = 'https://api.anthropic.com/v1/messages';

// ---------- ファイル → AIに渡す形 ----------
export async function fileToParts(file) {
  const name = file.name || 'ファイル';
  const lower = name.toLowerCase();
  if (file.type === 'application/pdf' || lower.endsWith('.pdf')) {
    return [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64(await file.arrayBuffer()) }, title: name }];
  }
  if (file.type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif)$/.test(lower)) {
    return [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await imageToJpeg(file) } }];
  }
  if (/\.(xlsx|xlsm|xls)$/.test(lower)) {
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const text = wb.SheetNames.map((n) => `## シート: ${n}\n${window.XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })}`).join('\n\n');
    return [{ type: 'text', text: `【Excelファイル ${name} の内容（CSV形式に変換）】\n${text}` }];
  }
  if (/\.(csv|txt|tsv)$/.test(lower) || file.type.startsWith('text/')) {
    return [{ type: 'text', text: `【CSVファイル ${name} の内容】\n${await readTextJa(file)}` }];
  }
  throw new Error(`${name} は対応していない形式です（写真・PDF・Excel・CSVに対応）`);
}

// 日本のCSVは Shift_JIS が多いので、文字化けしたら Shift_JIS で読み直す
async function readTextJa(file) {
  const buf = await file.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buf);
  if (!utf8.includes('�')) return utf8;
  return new TextDecoder('shift_jis').decode(buf);
}

// 写真を JPEG（長辺2000px以内）に変換。iPhoneのHEICもここで変換されます
function imageToJpeg(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.9).split(',')[1]);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name} を画像として開けませんでした`)); };
    img.src = url;
  });
}

// ---------- 読み取り結果の形（JSON Schema） ----------
const num = { anyOf: [{ type: 'integer' }, { type: 'null' }] };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['payDate', 'closingDate', 'kind', 'employees', 'warnings'],
  properties: {
    payDate: { anyOf: [{ type: 'string' }, { type: 'null' }], description: '支給日 YYYY-MM-DD。不明ならnull' },
    closingDate: { anyOf: [{ type: 'string' }, { type: 'null' }], description: '締日 YYYY-MM-DD。不明ならnull' },
    kind: { type: 'string', enum: ['salary', 'bonus'], description: '給与ならsalary、賞与ならbonus' },
    warnings: { type: 'array', items: { type: 'string' }, description: '読み取れなかった箇所・あいまいな箇所' },
    employees: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'hours', 'hourlyWage', 'earnings', 'grossTotal', 'health', 'care', 'support', 'pension', 'employment', 'incomeTax', 'residentTax', 'otherDeductions', 'deductionTotal', 'netPay'],
        properties: {
          name: { type: 'string' },
          hours: { anyOf: [{ type: 'number' }, { type: 'null' }], description: '時給者の勤務時間（10進数。7時間30分なら7.5）' },
          hourlyWage: num,
          earnings: {
            type: 'array',
            items: {
              type: 'object', additionalProperties: false, required: ['name', 'amount', 'type'],
              properties: {
                name: { type: 'string' },
                amount: { type: 'integer' },
                type: { type: 'string', enum: ['basic', 'allowance', 'overtime', 'commute', 'bonus', 'other'] },
              },
            },
          },
          grossTotal: num,
          health: { ...num, description: '健康保険料（介護保険料が同じ欄に含まれていればその金額）' },
          care: { ...num, description: '介護保険料が別欄にある場合のみ。なければnull' },
          support: { ...num, description: '子ども・子育て支援金が別欄にある場合のみ。なければnull' },
          pension: num, employment: num, incomeTax: num, residentTax: num,
          otherDeductions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'amount'], properties: { name: { type: 'string' }, amount: { type: 'integer' } } } },
          deductionTotal: num,
          netPay: num,
        },
      },
    },
  },
};

const SYSTEM = `あなたは日本の給与明細・給与台帳を正確に転記する担当者です。
資料に書かれている数字をそのまま読み取ってください。計算や補完はしません。
- 読めない・書かれていない項目は null にし、推測で埋めないでください。あいまいな箇所は warnings に書いてください。
- 金額は円単位の整数（カンマ・円記号なし）。
- 支給項目は earnings に1行ずつ。基本給は type=basic、残業・時間外は overtime、通勤手当は commute、賞与は bonus、その他手当は allowance。
- 健康保険と介護保険が1つの欄なら health にその金額を入れ care は null。子ども・子育て支援金が別欄ならsupportへ。
- 社会保険・税以外の控除（社宅、互助会など）は otherDeductions へ。
- 和暦は西暦に直してください（令和8年＝2026年）。
- 給与一覧表では、従業員が「列」、項目が「行」に並んでいることがあります。列ごとに1人分として読み取り、名前が空欄で金額がすべて0の列や「合計」列は含めないでください。
- 「社保合計」「課税所得」「端数調整」などの集計・補助の行は転記しません（控除合計・差引支給は転記します）。
- 時給者の勤務時間が「時間」と「分」に分かれている場合は、10進数の時間に直してください（135時間38分 → 135.6333）。
- 欠勤減額・遅刻早退控除が0以外なら、earnings にマイナスの金額（type=other）で入れてください。0や空欄の行は入れなくて構いません。
- 「○月分」と書かれていても支給日が書かれていなければ payDate は null にし、warnings に書いてください。手書きのメモは参考程度にし、日付と断定できない場合は使わないでください。`;

// 送信前に必ず呼ぶ：何を送るかを表示して承認をもらう
export function describeSend(files) {
  return files.map((f) => `・${f.name}（${Math.ceil(f.size / 1024)}KB）`).join('\n');
}

export async function readWithAI({ apiKey, model, files, clientName }) {
  if (!apiKey) throw new Error('AIのAPIキーが未設定です（設定画面で登録してください）');
  const content = [];
  for (const f of files) content.push(...(await fileToParts(f)));
  content.push({ type: 'text', text: `顧問先「${clientName}」の給与資料です。全従業員分を読み取ってください。` });

  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: model || 'claude-opus-5-5',
      max_tokens: 16000,
      fallbacks: 'default',
      system: SYSTEM,
      output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content }],
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || res.statusText;
    if (res.status === 401) throw new Error('APIキーが正しくありません。');
    if (res.status === 429) throw new Error('混雑しています。少し待ってから再実行してください。');
    throw new Error(`AI読み取りエラー（${res.status}）: ${msg}`);
  }
  if (body.stop_reason === 'refusal') throw new Error('AIが読み取りを辞退しました。手入力してください。');
  if (body.stop_reason === 'max_tokens') throw new Error('資料が大きすぎて読み切れませんでした。ページを分けて取り込んでください。');
  const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

// AIの読み取り結果 → 計算エンジン用の形
export function toSlip(doc, e) {
  return {
    kind: doc.kind,
    payDate: doc.payDate,
    closingDate: doc.closingDate || undefined,
    hours: e.hours ?? undefined,
    hourlyWage: e.hourlyWage ?? undefined,
    earnings: (e.earnings || []).map((x) => ({ ...x, taxable: x.type !== 'commute' })),
    grossTotal: e.grossTotal,
    deductions: { health: e.health, care: e.care, support: e.support, pension: e.pension, employment: e.employment, incomeTax: e.incomeTax, residentTax: e.residentTax },
    otherDeductions: e.otherDeductions || [],
    deductionTotal: e.deductionTotal,
    netPay: e.netPay,
  };
}

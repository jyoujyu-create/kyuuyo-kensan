// データ保存（この端末のブラウザ内に保存します）
const KEY = 'kyuuyo-kensan-data';

export let db = null;

// 写真などをAIに送るための変換（base64）
export const b64 = (buf) => {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

export function emptyDb() {
  return {
    clients: [
      {
        id: 'sample',
        name: 'サンプル歯科（名前を変えて使う）',
        prefecture: '北海道',
        kenpo: 'kyokai',
        shahoTiming: '翌月',
        koyoType: '一般',
        memo: '試作版の初期設定です。健康保険が歯科医師国保の場合は「国保組合等（定額）」に変更してください。',
        employees: [],
      },
    ],
    history: [],
    settings: { apiKey: '', model: 'claude-opus-5-5' },
  };
}

// 起動時に読み込む（なければ初期データ）
export function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    db = d && Array.isArray(d.clients) ? d : emptyDb();
  } catch { db = emptyDb(); }
}

export async function save() {
  localStorage.setItem(KEY, JSON.stringify(db));
}

// バックアップ（Google Driveに保存して別端末で読み込めます）
export const exportBackup = () => JSON.stringify(db);

export async function importBackup(text) {
  const d = JSON.parse(text);
  if (!d || !Array.isArray(d.clients)) throw new Error('バックアップファイルではありません');
  db = d;
  await save();
}

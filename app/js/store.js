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

// 他のタブで保存した変更も、検算の直前に読み込む。
export function refresh() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && Array.isArray(d.clients)) { db = d; return true; }
  } catch { /* 読めなければ初期データ */ }
  return false;
}

// 起動時に読み込む（なければ初期データ）
export function load() {
  const hadData = refresh();
  if (!hadData) db = emptyDb();
  return hadData;
}

export async function save() {
  db.settings.changedAt = new Date().toISOString();
  localStorage.setItem(KEY, JSON.stringify(db));
}

// バックアップ（Google Driveに保存して別端末で読み込めます）
export function exportBackup() {
  const text = JSON.stringify(db);
  db.settings.lastBackupAt = new Date().toISOString();
  localStorage.setItem(KEY, JSON.stringify(db));
  return text;
}
// 登録内容を変えたあと、まだバックアップしていなければ true
export const needsBackup = () => !!db.settings.changedAt && (!db.settings.lastBackupAt || db.settings.lastBackupAt < db.settings.changedAt);

export async function importBackup(text) {
  const d = JSON.parse(text);
  if (!d || !Array.isArray(d.clients)) throw new Error('バックアップファイルではありません');
  db = d;
  db.settings ||= {};
  await save();
  db.settings.lastBackupAt = db.settings.changedAt; // 読み込んだ直後はバックアップと同じ内容
  localStorage.setItem(KEY, JSON.stringify(db));
}

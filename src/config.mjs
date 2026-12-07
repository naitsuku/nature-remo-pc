// アクセストークンの保管。OS ごとの標準的な設定ディレクトリを使う。
// 優先順位: 環境変数 NATURE_REMO_TOKEN > 設定ファイル
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';

const APP = 'nature-remo-pc';

export function configDir() {
  // テストや可搬運用のために保存先を差し替えられるようにする
  const override = process.env.NATURE_REMO_CONFIG_DIR?.trim();
  if (override) return override;
  switch (platform()) {
    case 'darwin':
      return join(homedir(), 'Library', 'Application Support', APP);
    case 'win32':
      return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), APP);
    default:
      return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), APP);
  }
}

export const configPath = () => join(configDir(), 'config.json');

export function readConfig() {
  const p = configPath();
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return {};
  }
}

export function writeConfig(patch) {
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  const next = { ...readConfig(), ...patch };
  const p = configPath();
  writeFileSync(p, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  // 既存ファイルの権限も締め直す（Windows では no-op 扱い）
  try { chmodSync(p, 0o600); } catch {}
  return p;
}

export function getToken() {
  const fromEnv = process.env.NATURE_REMO_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const t = readConfig().token?.trim();
  if (t) return t;
  return null;
}

export function requireToken() {
  const t = getToken();
  if (!t) {
    throw new Error(
      'アクセストークンが未設定です。\n' +
      '  remo login <TOKEN>   で保存するか、環境変数 NATURE_REMO_TOKEN を設定してください。\n' +
      '  トークンは https://home.nature.global/ で発行できます。'
    );
  }
  return t;
}

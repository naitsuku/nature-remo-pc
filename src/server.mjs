// ローカル Web UI 用のサーバ。
// 静的ファイルを配信しつつ /api/* で Nature API を中継する。
// アクセストークンはこのプロセス内に留まり、ブラウザ側には一切渡さない。
// 後で Electron に載せ替える際は、この handler をそのまま main プロセスで使える。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RemoClient, RateLimitError, ApiError } from './remo-client.mjs';
import { getToken, writeConfig } from './config.mjs';

const WEB_DIR = fileURLToPath(new URL('../web/', import.meta.url));
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

export function createRemoServer({ client = new RemoClient() } = {}) {
  const send = (res, status, data, headers = {}) => {
    const body = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      // ローカル専用。外部からの読み込みを一切許さない。
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    });
    res.end(body);
  };

  const readJsonBody = (req) =>
    new Promise((resolve, reject) => {
      let buf = '';
      req.on('data', (c) => {
        buf += c;
        if (buf.length > 1e6) { reject(new Error('body too large')); req.destroy(); }
      });
      req.on('end', () => {
        if (!buf) return resolve({});
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
      req.on('error', reject);
    });

  return async function handler(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || HOST}`);
    const path = url.pathname;

    // --- DNS リバインディング対策: Host は localhost 系のみ許可 ---
    const host = (req.headers.host || '').split(':')[0];
    if (host && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
      return send(res, 403, { error: 'forbidden host' });
    }
    // --- CSRF 対策: クロスオリジンからの API 呼び出しを拒否 ---
    if (path.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin) {
        try {
          const oh = new URL(origin).hostname;
          if (!['127.0.0.1', 'localhost', '::1'].includes(oh)) {
            return send(res, 403, { error: 'forbidden origin' });
          }
        } catch { return send(res, 403, { error: 'bad origin' }); }
      }
    }

    try {
      // ---------------- API ----------------
      if (path === '/api/state' && req.method === 'GET') {
        if (!getToken()) return send(res, 200, { needsToken: true });
        const force = url.searchParams.get('force') === '1';
        const [devices, appliances] = await Promise.all([
          client.devices({ force }),
          client.appliances({ force }),
        ]);
        return send(res, 200, { devices, appliances, rate: client.rateStatus() });
      }

      if (path === '/api/token' && req.method === 'POST') {
        const { token } = await readJsonBody(req);
        if (!token || typeof token !== 'string') return send(res, 400, { error: 'token が必要です' });
        const probe = new RemoClient({ token: token.trim() });
        const me = await probe.me();           // 有効性を確認してから保存
        writeConfig({ token: token.trim() });
        client._token = token.trim();
        return send(res, 200, { ok: true, nickname: me.nickname });
      }

      let m;
      if ((m = path.match(/^\/api\/aircon\/([\w-]+)$/)) && req.method === 'POST') {
        const body = await readJsonBody(req);
        const settings = await client.setAircon(m[1], body);
        return send(res, 200, { settings, rate: client.rateStatus() });
      }

      if ((m = path.match(/^\/api\/light\/([\w-]+)$/)) && req.method === 'POST') {
        const { button } = await readJsonBody(req);
        if (!button) return send(res, 400, { error: 'button が必要です' });
        await client.sendLightButton(m[1], button);
        return send(res, 200, { ok: true, rate: client.rateStatus() });
      }

      if ((m = path.match(/^\/api\/signal\/([\w-]+)$/)) && req.method === 'POST') {
        await client.sendSignal(m[1]);
        return send(res, 200, { ok: true, rate: client.rateStatus() });
      }

      if (path.startsWith('/api/')) return send(res, 404, { error: 'not found' });

      // ---------------- 静的ファイル ----------------
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(res, 405, { error: 'method not allowed' });
      }
      const rel = path === '/' ? 'index.html' : normalize(path).replace(/^([/\\])+/, '');
      const file = join(WEB_DIR, rel);
      if (!file.startsWith(WEB_DIR)) return send(res, 403, { error: 'forbidden' });
      try {
        const buf = await readFile(file);
        return send(res, 200, buf, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
      } catch {
        return send(res, 404, 'Not Found', { 'Content-Type': 'text/plain; charset=utf-8' });
      }
    } catch (e) {
      if (e instanceof RateLimitError) {
        return send(res, 429, { error: e.message, retryAfterSec: e.retryAfterSec });
      }
      if (e instanceof ApiError) {
        return send(res, e.status === 401 ? 401 : 502, { error: e.message });
      }
      console.error(e);
      return send(res, 500, { error: e.message || 'internal error' });
    }
  };
}

export function startServer({ port = 7645 } = {}) {
  const server = createServer(createRemoServer());
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    // port 0 を渡すと OS が空きポートを割り当てるので、実際の値を読み直す
    server.listen(port, HOST, () => {
      const actual = server.address().port;
      resolve({ server, port: actual, url: `http://${HOST}:${actual}` });
    });
  });
}

// 直接実行された場合のみサーバを起動する
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 7645);
  const { url } = await startServer({ port });
  console.log(`\n  Nature Remo PC\n  ${url}\n`);
  if (!getToken()) console.log('  ※ トークン未設定です。ブラウザの画面から登録できます。\n');
  // 既定ブラウザで開く（--no-open で抑止）
  if (!process.argv.includes('--no-open')) {
    const { exec } = await import('node:child_process');
    const cmd = process.platform === 'darwin' ? 'open'
      : process.platform === 'win32' ? 'start ""' : 'xdg-open';
    exec(`${cmd} ${url}`);
  }
}

// ローカルサーバのテスト。ネットワークにも Nature API にも触れない。
// 設定ディレクトリを空の一時ディレクトリに向けることで、開発機にトークンが
// 保存されていても結果が変わらないようにする。
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';

const emptyConfig = mkdtempSync(join(tmpdir(), 'remo-test-'));
process.env.NATURE_REMO_CONFIG_DIR = emptyConfig;
delete process.env.NATURE_REMO_TOKEN;

const { startServer } = await import('../src/server.mjs');

let server, base;

// fetch() は Host を禁止ヘッダとして無視するので、Host を検証するときは
// 生の http.request を使う必要がある。
function rawRequest(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(base);
    const req = httpRequest(
      { host: url.hostname, port: url.port, path, method: 'GET', headers },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  const started = await startServer({ port: 0 });
  server = started.server;
  base = started.url;
});

after(() => {
  server?.close();
  rmSync(emptyConfig, { recursive: true, force: true });
});

describe('静的ファイルの配信', () => {
  test('ルートで index.html を返す', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(await res.text(), /Nature Remo/);
  });

  test('CSS と JS を正しい Content-Type で返す', async () => {
    for (const [path, type] of [['/style.css', /text\/css/], ['/app.js', /javascript/]]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200, `${path} が 200 を返さない`);
      assert.match(res.headers.get('content-type'), type);
    }
  });

  test('存在しないファイルは 404', async () => {
    assert.equal((await fetch(`${base}/nope.css`)).status, 404);
  });

  test('GET/HEAD 以外は 405', async () => {
    assert.equal((await fetch(`${base}/`, { method: 'PUT' })).status, 405);
  });
});

describe('パストラバーサルの防止', () => {
  // URL 正規化をすり抜ける書き方も含めて、web/ の外に出られないことを確かめる
  const attempts = [
    '/../package.json',
    '/../src/config.mjs',
    '/%2e%2e/package.json',
    '/..%2f..%2fpackage.json',
    '/....//package.json',
    '/web/../../package.json',
    '/..%5c..%5cpackage.json',
  ];
  for (const path of attempts) {
    test(`${path} は拒否される`, async () => {
      const res = await fetch(`${base}${path}`);
      assert.ok(res.status === 404 || res.status === 403, `${path} が ${res.status} を返した`);
      const body = await res.text();
      assert.doesNotMatch(body, /nature-remo-pc/, `${path} で package.json が漏れている`);
      assert.doesNotMatch(body, /NATURE_REMO_TOKEN/, `${path} で設定モジュールが漏れている`);
    });
  }
});

describe('DNS リバインディング対策', () => {
  test('localhost 以外の Host ヘッダを 403 で拒否', async () => {
    const res = await rawRequest('/api/state', { Host: 'evil.example.com' });
    assert.equal(res.status, 403);
  });

  test('攻撃者のドメインに向けた Host でも中身は漏れない', async () => {
    const res = await rawRequest('/api/state', { Host: 'attacker.test' });
    assert.equal(res.status, 403);
    assert.doesNotMatch(res.body, /needsToken|appliances/);
  });

  test('localhost 系の Host は通す', async () => {
    for (const h of ['localhost', '127.0.0.1']) {
      const res = await rawRequest('/api/state', { Host: h });
      assert.notEqual(res.status, 403, `Host: ${h} が拒否された`);
    }
  });
});

describe('CSRF 対策', () => {
  test('外部オリジンからの API 呼び出しを 403 で拒否', async () => {
    const res = await fetch(`${base}/api/state`, { headers: { Origin: 'https://evil.example.com' } });
    assert.equal(res.status, 403);
  });

  test('自分自身のオリジンは通す', async () => {
    const res = await fetch(`${base}/api/state`, { headers: { Origin: base } });
    assert.notEqual(res.status, 403);
  });
});

describe('API', () => {
  test('トークン未設定なら needsToken を返す（外部通信は発生しない）', async () => {
    const res = await fetch(`${base}/api/state`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { needsToken: true });
  });

  test('未知の API パスは 404', async () => {
    assert.equal((await fetch(`${base}/api/nope`)).status, 404);
  });

  test('照明の送信は button 必須', async () => {
    const res = await fetch(`${base}/api/light/abc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(res.status, 400);
  });
});

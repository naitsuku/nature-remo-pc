// レート制限の自衛ロジックのテスト。
// Nature API は 1アカウントあたり 5分で 30リクエストしか許さないため、
// ここが壊れると実機操作が 429 で弾かれる。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { RemoClient, MAX_IN_WINDOW } from '../src/remo-client.mjs';

const newClient = () => new RemoClient({ token: 'dummy-token-not-used' });

describe('滑走窓', () => {
  test('上限まではリクエストを許可する', () => {
    const c = newClient();
    for (let i = 0; i < MAX_IN_WINDOW; i++) {
      assert.ok(c.limiter.canSpend(), `${i + 1} 回目で拒否された`);
      c.limiter.note();
    }
  });

  test('上限を超えると拒否する', () => {
    const c = newClient();
    for (let i = 0; i < MAX_IN_WINDOW; i++) c.limiter.note();
    assert.equal(c.limiter.canSpend(), false);
  });

  test('予約枠のぶんだけ手前で読み取りを止める', () => {
    const c = newClient();
    // 残り3枠になるまで消費する
    for (let i = 0; i < MAX_IN_WINDOW - 3; i++) c.limiter.note();
    // 予約枠3を要求する読み取りはもう通らない
    assert.equal(c.limiter.canSpend({ reserve: 3 }), false);
    // 操作（予約なし）はまだ通る。これが予約枠の目的。
    assert.equal(c.limiter.canSpend({ reserve: 0 }), true);
  });

  test('窓から外れた古いリクエストは数えない', (t) => {
    const c = newClient();
    const realNow = Date.now;
    const base = realNow();
    try {
      // 6分前に上限まで使い切ったことにする
      Date.now = () => base - 6 * 60 * 1000;
      for (let i = 0; i < MAX_IN_WINDOW; i++) c.limiter.note();
      // 現在に戻すと、5分窓から外れているので再び使える
      Date.now = () => base;
      assert.equal(c.limiter.canSpend(), true);
      assert.equal(c.limiter.status().localUsed, 0);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('残量の報告', () => {
  test('消費数を数える', () => {
    const c = newClient();
    assert.equal(c.rateStatus().localUsed, 0);
    c.limiter.note();
    c.limiter.note();
    assert.equal(c.rateStatus().localUsed, 2);
    assert.equal(c.rateStatus().localLimit, MAX_IN_WINDOW);
  });

  test('上限到達時は次に空くまでの秒数を返す', () => {
    const c = newClient();
    for (let i = 0; i < MAX_IN_WINDOW; i++) c.limiter.note();
    const s = c.rateStatus();
    assert.ok(s.nextFreeInSec > 0 && s.nextFreeInSec <= 300, `想定外の値: ${s.nextFreeInSec}`);
  });

  test('余裕があるうちは待ち時間ゼロ', () => {
    const c = newClient();
    c.limiter.note();
    assert.equal(c.rateStatus().nextFreeInSec, 0);
  });
});

describe('キャッシュ', () => {
  test('同じ GET は TTL 内でリクエストを増やさない', async () => {
    const c = new RemoClient({ token: 'dummy', cacheTtlMs: 60000 });
    let calls = 0;
    c._request = async () => { calls++; return [{ id: 'x' }]; };
    await c.appliances();
    await c.appliances();
    await c.appliances();
    assert.equal(calls, 1, 'キャッシュが効いていない');
  });

  test('同時に飛んだ GET は 1 本にまとめる', async () => {
    const c = new RemoClient({ token: 'dummy', cacheTtlMs: 0 });
    let calls = 0;
    c._request = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return [{ id: 'x' }];
    };
    await Promise.all([c.devices(), c.devices(), c.devices()]);
    assert.equal(calls, 1, '同時リクエストが合流していない');
  });
});

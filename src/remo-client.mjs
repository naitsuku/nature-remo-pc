// Nature Remo Cloud API クライアント。
// 依存ゼロ（Node 18+ の fetch を使用）。CLI / ローカルサーバ / Electron main から共用する。
import { requireToken } from './config.mjs';

const BASE = 'https://api.nature.global';

// Nature の制限は「1アカウントあたり 5分で 30リクエスト」。
// それを超えると 429 になるので、クライアント側でも滑走窓で自衛する。
const WINDOW_MS = 5 * 60 * 1000;
const MAX_IN_WINDOW = 30;
const SAFETY_MARGIN = 3; // UI の操作用に数リクエスト分を常に残す

class RateLimiter {
  constructor() {
    this.hits = [];          // 直近の送信時刻
    this.serverRemaining = null; // サーバ申告の残数
    this.serverReset = null;     // epoch 秒
  }
  _prune() {
    const cutoff = Date.now() - WINDOW_MS;
    this.hits = this.hits.filter((t) => t > cutoff);
  }
  // 自衛用の残数。予約枠(reserve)を割り込むなら false。
  canSpend({ reserve = 0 } = {}) {
    this._prune();
    return this.hits.length + reserve < MAX_IN_WINDOW;
  }
  note() {
    this._prune();
    this.hits.push(Date.now());
  }
  fromHeaders(h) {
    const rem = h.get('x-rate-limit-remaining');
    const reset = h.get('x-rate-limit-reset');
    if (rem !== null) this.serverRemaining = Number(rem);
    if (reset !== null) this.serverReset = Number(reset);
  }
  status() {
    this._prune();
    return {
      localUsed: this.hits.length,
      localLimit: MAX_IN_WINDOW,
      serverRemaining: this.serverRemaining,
      serverReset: this.serverReset,
      // 次に1枠空くまでの秒数
      nextFreeInSec: this.hits.length >= MAX_IN_WINDOW
        ? Math.max(0, Math.ceil((this.hits[0] + WINDOW_MS - Date.now()) / 1000))
        : 0,
    };
  }
}

export class RateLimitError extends Error {
  constructor(msg, retryAfterSec) {
    super(msg);
    this.name = 'RateLimitError';
    this.retryAfterSec = retryAfterSec;
    this.status = 429;
  }
}

export class ApiError extends Error {
  constructor(msg, status, body) {
    super(msg);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export class RemoClient {
  constructor({ token, cacheTtlMs = 15000 } = {}) {
    this._token = token || null;
    this.limiter = new RateLimiter();
    this.cacheTtlMs = cacheTtlMs;
    this._cache = new Map();   // key -> { at, data }
    this._inflight = new Map(); // key -> Promise（同時リクエストの合流）
  }

  get token() {
    return this._token || requireToken();
  }

  async _request(method, path, { form, reserve = 0 } = {}) {
    if (!this.limiter.canSpend({ reserve })) {
      const s = this.limiter.status();
      throw new RateLimitError(
        `レート制限の自衛枠に達しました（5分あたり${MAX_IN_WINDOW}回）。約${s.nextFreeInSec}秒お待ちください。`,
        s.nextFreeInSec
      );
    }
    const headers = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json',
    };
    let body;
    if (form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    this.limiter.note();
    const res = await fetch(`${BASE}${path}`, { method, headers, body });
    this.limiter.fromHeaders(res.headers);

    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = text; } }

    if (res.status === 429) {
      const reset = Number(res.headers.get('x-rate-limit-reset') || 0);
      const wait = reset ? Math.max(0, reset - Math.floor(Date.now() / 1000)) : 60;
      throw new RateLimitError(`Nature API のレート制限に達しました。約${wait}秒後に再試行してください。`, wait);
    }
    if (!res.ok) {
      const detail = typeof data === 'object' && data ? JSON.stringify(data) : String(data ?? '');
      throw new ApiError(`API エラー ${res.status}: ${detail}`, res.status, data);
    }
    return data;
  }

  // GET はキャッシュ + 同時リクエスト合流でリクエスト数を節約する
  async _get(path, { force = false, reserve = SAFETY_MARGIN } = {}) {
    const hit = this._cache.get(path);
    if (!force && hit && Date.now() - hit.at < this.cacheTtlMs) return hit.data;
    if (this._inflight.has(path)) return this._inflight.get(path);

    const p = this._request('GET', path, { reserve })
      .then((data) => {
        this._cache.set(path, { at: Date.now(), data });
        return data;
      })
      .finally(() => this._inflight.delete(path));
    this._inflight.set(path, p);
    return p;
  }

  _patchApplianceCache(applianceId, settings) {
    const hit = this._cache.get('/1/appliances');
    if (!hit) return;
    const a = hit.data.find?.((x) => x.id === applianceId);
    if (a) a.settings = settings;
  }

  me(opts) { return this._get('/1/users/me', opts); }
  devices(opts) { return this._get('/1/devices', opts); }
  appliances(opts) { return this._get('/1/appliances', opts); }

  /**
   * エアコンの設定を送信する。
   * 指定したキーだけが変更され、未指定のキーは Remo 側の現在値が維持される。
   * @param {object} p { temperature, operation_mode, air_volume, air_direction, air_direction_h, button }
   */
  async setAircon(applianceId, p = {}) {
    const form = {};
    for (const k of ['temperature', 'operation_mode', 'air_volume', 'air_direction', 'air_direction_h', 'button']) {
      if (p[k] !== undefined && p[k] !== null) form[k] = String(p[k]);
    }
    // 制御は最優先なので reserve を効かせない
    const settings = await this._request('POST', `/1/appliances/${applianceId}/aircon_settings`, { form, reserve: 0 });
    this._patchApplianceCache(applianceId, settings);
    return settings;
  }

  powerOff(applianceId) { return this.setAircon(applianceId, { button: 'power-off' }); }
  powerOn(applianceId)  { return this.setAircon(applianceId, { button: '' }); }

  async sendLightButton(applianceId, button) {
    const r = await this._request('POST', `/1/appliances/${applianceId}/light`, { form: { button }, reserve: 0 });
    this._cache.delete('/1/appliances');
    return r;
  }

  async sendSignal(signalId) {
    return this._request('POST', `/1/signals/${signalId}/send`, { reserve: 0 });
  }

  signals(applianceId, opts) { return this._get(`/1/appliances/${applianceId}/signals`, opts); }

  rateStatus() { return this.limiter.status(); }
}

export { MAX_IN_WINDOW, WINDOW_MS };

// ローカル Web UI のフロント。バックエンド (/api/*) 経由でのみ Nature API に触る。
const $ = (id) => document.getElementById(id);

// Electron から ?chrome=hidden-inset で開かれた場合、ヘッダーを
// macOS の信号機ボタンに合わせて調整する（ブラウザ単体では何も起きない）。
{
  const chrome = new URLSearchParams(location.search).get('chrome');
  if (chrome) document.documentElement.dataset.chrome = chrome;
}

const MODE_JA  = { cool: '冷房', warm: '暖房', dry: '除湿', blow: '送風', auto: '自動' };
const MODE_ORDER = ['cool', 'warm', 'dry', 'blow', 'auto'];
const VOL_JA   = { '1': '1', '2': '2', '3': '3', '4': '4', auto: '自動' };
const LIGHT_JA = {
  on: '点灯', off: '消灯', 'on-100': '全灯', 'on-favorite': 'お気に入り', night: '常夜灯',
  'bright-up': '明るく', 'bright-down': '暗く', 'colortemp-up': '色温度 +', 'colortemp-down': '色温度 −',
};

// エアコンは「温度を変えずに済むモード」があるので、温度非対応かどうかを判定する
const hasTemp = (range) => Array.isArray(range?.temp) && range.temp.some((t) => t !== '');

const state = {
  appliances: [],
  devices: [],
  // 楽観更新中の値。サーバ応答が来るまで画面はこちらを優先する。
  pending: new Map(), // applianceId -> partial settings
  timers: new Map(),  // applianceId -> debounce timer
  polling: null,
};

// ---------------------------------------------------------------- API
async function api(path, options) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status, data });
  return data;
}

function banner(msg, kind = 'error') {
  const el = $('banner');
  if (!msg) { el.hidden = true; return; }
  el.textContent = msg;
  el.className = `banner ${kind === 'info' ? 'info' : ''}`;
  el.hidden = false;
}

function setConn(kind) {
  $('conn-dot').className = `dot ${kind}`;
}

// ---------------------------------------------------------------- 取得
async function load({ force = false, quiet = false } = {}) {
  try {
    if (!quiet) $('refresh').classList.add('spin');
    const data = await api(`/api/state${force ? '?force=1' : ''}`);
    if (data.needsToken) {
      $('setup').hidden = false;
      $('content').hidden = true;
      setConn('');
      return;
    }
    $('setup').hidden = true;
    $('content').hidden = false;
    state.devices = data.devices;
    state.appliances = data.appliances;
    setConn('live');
    banner(null);
    render();
    renderMeta(data.rate);
  } catch (e) {
    setConn('err');
    if (e.status === 401) {
      banner('トークンが無効です。再登録してください。');
      $('setup').hidden = false;
    } else if (e.status === 429) {
      banner(e.message);
    } else {
      banner(`取得に失敗しました: ${e.message}`);
    }
  } finally {
    setTimeout(() => $('refresh').classList.remove('spin'), 700);
  }
}

function renderMeta(rate) {
  if (rate) {
    const rem = rate.serverRemaining ?? (rate.localLimit - rate.localUsed);
    $('rate').textContent = `API残り ${rem}/30（5分あたり）`;
  }
  $('updated').textContent = `更新 ${new Date().toLocaleTimeString('ja-JP')}`;

  const te = state.devices.find((d) => d.newest_events?.te);
  const hu = state.devices.find((d) => d.newest_events?.hu);
  const bits = [];
  if (te) bits.push(`室温 <b>${te.newest_events.te.val}°C</b>`);
  if (hu) bits.push(`湿度 <b>${hu.newest_events.hu.val}%</b>`);
  $('room-temp').innerHTML = bits.join('　');
}

// ---------------------------------------------------------------- 送信
// 連打を 1 リクエストにまとめる（レート制限が 5分30回のため必須）
function queueAircon(ac, patch, { immediate = false } = {}) {
  const merged = { ...(state.pending.get(ac.id) || {}), ...patch };
  state.pending.set(ac.id, merged);
  render();

  clearTimeout(state.timers.get(ac.id));
  const fire = async () => {
    const body = state.pending.get(ac.id);
    if (!body) return;
    try {
      const { settings, rate } = await api(`/api/aircon/${ac.id}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const target = state.appliances.find((a) => a.id === ac.id);
      if (target) target.settings = settings;
      state.pending.delete(ac.id);
      banner(null);
      setConn('live');
      render();
      renderMeta(rate);
    } catch (e) {
      state.pending.delete(ac.id);
      setConn('err');
      banner(e.status === 429 ? e.message : `送信に失敗しました: ${e.message}`);
      render();
    }
  };
  state.timers.set(ac.id, setTimeout(fire, immediate ? 0 : 700));
}

// ---------------------------------------------------------------- 描画
function effective(ac) {
  return { ...ac.settings, ...(state.pending.get(ac.id) || {}) };
}

function render() {
  const root = $('content');
  root.replaceChildren();
  for (const ac of state.appliances.filter((a) => a.type === 'AC')) root.append(acCard(ac));
  for (const li of state.appliances.filter((a) => a.type === 'LIGHT')) root.append(lightCard(li));
}

function acCard(ac) {
  const s = effective(ac);
  // POST では temperature/button など API 名、GET では temp/button と名前が違う点に注意
  const mode = s.operation_mode || s.mode;
  const temp = s.temperature !== undefined ? s.temperature : s.temp;
  const vol  = s.air_volume !== undefined ? s.air_volume : s.vol;
  const dir  = s.air_direction !== undefined ? s.air_direction : s.dir;
  const isOff = (s.button ?? '') === 'power-off';
  const isPending = state.pending.has(ac.id);
  const range = ac.aircon.range.modes[mode] || {};
  const temps = (range.temp || []).filter((t) => t !== '');
  const canTemp = hasTemp(range);

  const card = el('section', `card mode-${mode}${isOff ? ' is-off' : ''}`);

  // --- ヘッダ + 電源 ---
  const head = el('div', 'card-head');
  const title = el('div');
  title.append(el('h2', '', ac.nickname));
  title.append(el('p', 'sub', ac.model?.name || 'エアコン'));
  const power = el('button', `power${isOff ? '' : ' on'}`);
  power.append(el('span', 'pdot'), document.createTextNode(isOff ? '停止中' : '運転中'));
  power.onclick = () => queueAircon(ac, { button: isOff ? '' : 'power-off' }, { immediate: true });
  head.append(title, power);
  card.append(head);

  // --- 温度 ---
  const block = el('div', 'temp-block');
  const minus = el('button', 'step', '−');
  const plus  = el('button', 'step', '+');
  const read  = el('div', 'temp-read');
  const val   = el('div', `temp-val${isPending ? ' pending' : ''}`);

  if (canTemp) {
    const idx = temps.indexOf(String(temp));
    const unit = ac.aircon.tempUnit === 'f' ? 'F' : 'C';
    // auto モードは絶対温度でなく「基準からのオフセット」
    const isOffset = mode === 'auto';
    val.innerHTML = isOffset
      ? `${Number(temp) > 0 ? '+' : ''}${temp}`
      : `${temp}<span class="unit">°${unit}</span>`;
    minus.disabled = idx <= 0;
    plus.disabled  = idx === -1 || idx >= temps.length - 1;
    minus.onclick = () => queueAircon(ac, { temperature: temps[Math.max(0, idx - 1)] });
    plus.onclick  = () => queueAircon(ac, { temperature: temps[Math.min(temps.length - 1, idx + 1)] });
    read.append(val);
    read.append(el('div', 'temp-note', isOffset ? '自動運転の温度補正' : `${temps[0]}〜${temps[temps.length - 1]}°${unit}`));
  } else {
    val.textContent = MODE_JA[mode] || mode;
    val.style.fontSize = '34px';
    minus.disabled = plus.disabled = true;
    read.append(val, el('div', 'temp-note', 'このモードでは温度設定はありません'));
  }
  block.append(minus, read, plus);
  card.append(block);

  // --- スライダー ---
  if (canTemp && temps.length > 1) {
    const wrap = el('div', 'slider-wrap');
    const range_ = document.createElement('input');
    range_.type = 'range';
    range_.min = 0; range_.max = temps.length - 1; range_.step = 1;
    const idx = Math.max(0, temps.indexOf(String(temp)));
    range_.value = idx;
    const pct = (idx / (temps.length - 1)) * 100;
    range_.style.setProperty('--pct', `${pct}%`);
    range_.style.color = `var(--${mode})`;
    range_.oninput = (e) => {
      const i = Number(e.target.value);
      e.target.style.setProperty('--pct', `${(i / (temps.length - 1)) * 100}%`);
      queueAircon(ac, { temperature: temps[i] });
    };
    const ticks = el('div', 'ticks');
    ticks.append(el('span', '', `${temps[0]}°`), el('span', '', `${temps[temps.length - 1]}°`));
    wrap.append(range_, ticks);
    card.append(wrap);
  }

  // --- モード ---
  const modes = MODE_ORDER.filter((m) => ac.aircon.range.modes[m]);
  card.append(fieldSeg('運転モード', modes.map((m) => ({
    label: MODE_JA[m] || m, active: m === mode,
    onClick: () => queueAircon(ac, { operation_mode: m }, { immediate: true }),
  }))));

  // --- 風量 ---
  const vols = (range.vol || []).filter((v) => v !== '');
  if (vols.length) {
    card.append(fieldSeg('風量', vols.map((v) => ({
      label: VOL_JA[v] || v, active: v === vol,
      onClick: () => queueAircon(ac, { air_volume: v }, { immediate: true }),
    }))));
  }

  // --- 風向 ---
  const dirs = (range.dir || []).filter((d) => d !== '');
  if (dirs.length > 1) {
    card.append(fieldSeg('風向', dirs.map((d) => ({
      label: d === 'swing' ? 'スイング' : '固定', active: d === dir,
      onClick: () => queueAircon(ac, { air_direction: d }, { immediate: true }),
    }))));
  }

  return card;
}

function lightCard(li) {
  const card = el('section', 'card');
  const head = el('div', 'card-head');
  const title = el('div');
  title.append(el('h2', '', li.nickname));
  title.append(el('p', 'sub', li.light.state.power === 'on' ? '点灯中' : '消灯中'));
  head.append(title);
  card.append(head);

  const grid = el('div', 'btn-grid');
  for (const b of li.light.buttons) {
    const btn = el('button', '', LIGHT_JA[b.name] || b.label || b.name);
    btn.onclick = async () => {
      try {
        const { rate } = await api(`/api/light/${li.id}`, {
          method: 'POST', body: JSON.stringify({ button: b.name }),
        });
        banner(null); renderMeta(rate);
        load({ force: true, quiet: true });
      } catch (e) { banner(`送信に失敗しました: ${e.message}`); }
    };
    grid.append(btn);
  }
  card.append(grid);
  return card;
}

// ---------------------------------------------------------------- 部品
function el(tag, cls = '', text = '') {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function fieldSeg(label, items) {
  const f = el('div', 'field');
  f.append(el('div', 'field-label', label));
  const seg = el('div', 'seg');
  for (const it of items) {
    const b = el('button', it.active ? 'active' : '', it.label);
    b.onclick = it.onClick;
    seg.append(b);
  }
  f.append(seg);
  return f;
}

// ---------------------------------------------------------------- 初期化
$('refresh').onclick = () => load({ force: true });

$('token-save').onclick = async () => {
  const token = $('token-input').value.trim();
  if (!token) return;
  try {
    const r = await api('/api/token', { method: 'POST', body: JSON.stringify({ token }) });
    $('token-input').value = '';
    banner(`${r.nickname} としてログインしました`, 'info');
    await load({ force: true });
  } catch (e) {
    banner(`トークンが無効です: ${e.message}`);
  }
};
$('token-input').onkeydown = (e) => { if (e.key === 'Enter') $('token-save').click(); };

// ポーリング。API は 5分30回の制限があり 1回の更新で 2 リクエスト使うため、
// 60 秒間隔かつ非表示タブでは停止する。
const POLL_MS = 60_000;
function startPolling() {
  stopPolling();
  state.polling = setInterval(() => load({ quiet: true }), POLL_MS);
}
function stopPolling() {
  if (state.polling) clearInterval(state.polling);
  state.polling = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPolling();
  else { load({ quiet: true }); startPolling(); }
});

await load();
startPolling();

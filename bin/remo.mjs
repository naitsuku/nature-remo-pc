#!/usr/bin/env node
// Nature Remo CLI
import { RemoClient, RateLimitError, ApiError } from '../src/remo-client.mjs';
import { writeConfig, configPath, getToken } from '../src/config.mjs';

const C = process.stdout.isTTY
  ? { dim: (s) => `\x1b[2m${s}\x1b[0m`, b: (s) => `\x1b[1m${s}\x1b[0m`,
      g: (s) => `\x1b[32m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`,
      c: (s) => `\x1b[36m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m` }
  : new Proxy({}, { get: () => (s) => s });

const MODE_JA = { cool: '冷房', warm: '暖房', dry: '除湿', blow: '送風', auto: '自動' };
const DIR_JA = { swing: 'スイング', still: '固定' };

function usage() {
  console.log(`
${C.b('remo')} — Nature Remo をコマンドラインから操作する

${C.b('セットアップ')}
  remo login <TOKEN>          アクセストークンを保存 (${configPath()})
  remo whoami                 アカウント確認

${C.b('状態')}
  remo status                 室温・エアコン設定・レート制限の残量を表示
  remo list                   登録家電の一覧（ID付き）
  remo raw <path>             任意の GET を叩く  例: remo raw /1/devices

${C.b('エアコン')}   ${C.dim('※ --ac <名前|ID> で対象指定。省略時は唯一のエアコンを自動選択')}
  remo temp <温度>            設定温度を変更          例: remo temp 26
  remo up [n] / remo down [n] 現在値から n 度上下(既定1) 例: remo up 2
  remo mode <cool|warm|dry|blow|auto>
  remo fan <1|2|3|4|auto>     風量
  remo swing <on|off>         風向スイング
  remo on / remo off          電源

${C.b('照明')}
  remo light <on|off|bright-up|bright-down|night|...>

${C.b('オプション')}
  --ac <名前|ID>   対象エアコンを指定
  --json           JSON で出力
`);
}

function fail(msg) { console.error(C.r('エラー: ') + msg); process.exit(1); }

// ---- 引数パース ----
const argv = process.argv.slice(2);
const opts = { json: false, ac: null };
const args = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--json') opts.json = true;
  else if (a === '--ac') opts.ac = argv[++i];
  else if (a === '-h' || a === '--help') { usage(); process.exit(0); }
  else args.push(a);
}
const cmd = args.shift();
if (!cmd) { usage(); process.exit(0); }

const client = new RemoClient();

async function pickAc() {
  const list = await client.appliances();
  const acs = list.filter((a) => a.type === 'AC');
  if (acs.length === 0) fail('エアコンが登録されていません。');
  if (opts.ac) {
    const q = opts.ac.toLowerCase();
    const hit = acs.find((a) => a.id === opts.ac || a.nickname.toLowerCase().includes(q));
    if (!hit) fail(`エアコン "${opts.ac}" が見つかりません。候補: ${acs.map((a) => a.nickname).join(', ')}`);
    return hit;
  }
  if (acs.length > 1) {
    fail(`エアコンが複数あります。--ac で指定してください: ${acs.map((a) => a.nickname).join(', ')}`);
  }
  return acs[0];
}

function showSettings(ac, s) {
  const power = s.button === 'power-off' ? C.dim('停止中') : C.g('運転中');
  const temp = s.temp === '' ? '—' : `${s.temp}°${s.temp_unit.toUpperCase()}`;
  console.log(`${C.b(ac.nickname)}  ${power}`);
  console.log(`  設定温度 : ${C.c(temp)}`);
  console.log(`  モード   : ${MODE_JA[s.mode] || s.mode}`);
  console.log(`  風量     : ${s.vol === 'auto' || s.vol === '' ? '自動' : s.vol}`);
  console.log(`  風向     : ${DIR_JA[s.dir] || s.dir || '自動'}`);
}

function rangeFor(ac, mode) {
  return ac.aircon?.range?.modes?.[mode] || null;
}

function assertInRange(ac, mode, key, value, label) {
  const r = rangeFor(ac, mode);
  if (!r || !Array.isArray(r[key])) return;
  if (!r[key].includes(String(value))) {
    fail(`${label} "${value}" は ${MODE_JA[mode] || mode} では指定できません。指定可能: ${r[key].filter(Boolean).join(', ') || '（なし）'}`);
  }
}

async function applyAndReport(ac, params) {
  const s = await client.setAircon(ac.id, params);
  if (opts.json) { console.log(JSON.stringify(s, null, 2)); return; }
  console.log(C.g('✓ 送信しました'));
  showSettings(ac, s);
}

try {
  switch (cmd) {
    case 'login': {
      const token = args[0];
      if (!token) fail('トークンを渡してください: remo login <TOKEN>');
      const probe = new RemoClient({ token });
      const me = await probe.me();
      const p = writeConfig({ token });
      console.log(C.g(`✓ ${me.nickname} としてログインしました`));
      console.log(C.dim(`  保存先: ${p} (権限 600)`));
      break;
    }

    case 'whoami': {
      const me = await client.me();
      console.log(opts.json ? JSON.stringify(me, null, 2) : `${me.nickname}  ${C.dim(me.id)}`);
      break;
    }

    case 'list': {
      const list = await client.appliances();
      if (opts.json) { console.log(JSON.stringify(list, null, 2)); break; }
      for (const a of list) {
        console.log(`${C.b(a.nickname.padEnd(12))} ${C.y(a.type.padEnd(6))} ${C.dim(a.id)}`);
        if (a.model?.name) console.log(`  ${C.dim(a.model.name)}`);
      }
      break;
    }

    case 'status': {
      const [devices, list] = await Promise.all([client.devices(), client.appliances()]);
      if (opts.json) {
        console.log(JSON.stringify({ devices, appliances: list, rate: client.rateStatus() }, null, 2));
        break;
      }
      for (const d of devices) {
        const e = d.newest_events || {};
        const parts = [];
        if (e.te) parts.push(`室温 ${C.c(e.te.val + '°C')}`);
        if (e.hu) parts.push(`湿度 ${e.hu.val}%`);
        if (e.il) parts.push(`照度 ${e.il.val}`);
        console.log(`${C.b(d.name)}  ${parts.join('  ')}  ${C.dim(d.firmware_version)}`);
      }
      console.log();
      for (const a of list.filter((x) => x.type === 'AC')) {
        showSettings(a, a.settings);
        console.log(C.dim(`  更新 ${a.settings.updated_at}`));
      }
      for (const a of list.filter((x) => x.type === 'LIGHT')) {
        console.log(`${C.b(a.nickname)}  ${a.light.state.power === 'on' ? C.g('点灯') : C.dim('消灯')}`);
      }
      const r = client.rateStatus();
      console.log();
      console.log(C.dim(`レート制限: サーバ申告 残り ${r.serverRemaining ?? '?'}/30 (5分窓)`));
      break;
    }

    case 'temp': {
      const t = args[0];
      if (t === undefined) fail('温度を指定してください: remo temp 26');
      const ac = await pickAc();
      assertInRange(ac, ac.settings.mode, 'temp', t, '温度');
      await applyAndReport(ac, { temperature: t });
      break;
    }

    case 'up':
    case 'down': {
      const step = Number(args[0] ?? 1);
      if (!Number.isFinite(step)) fail('数値を指定してください。');
      const ac = await pickAc();
      const cur = Number(ac.settings.temp);
      if (!Number.isFinite(cur)) fail(`現在のモード(${MODE_JA[ac.settings.mode] || ac.settings.mode})では温度を変更できません。`);
      const next = cmd === 'up' ? cur + step : cur - step;
      assertInRange(ac, ac.settings.mode, 'temp', next, '温度');
      await applyAndReport(ac, { temperature: String(next) });
      break;
    }

    case 'mode': {
      const m = args[0];
      if (!m) fail('モードを指定してください: cool | warm | dry | blow | auto');
      const ac = await pickAc();
      if (!rangeFor(ac, m)) {
        fail(`モード "${m}" は非対応です。指定可能: ${Object.keys(ac.aircon.range.modes).join(', ')}`);
      }
      await applyAndReport(ac, { operation_mode: m });
      break;
    }

    case 'fan': {
      const v = args[0];
      if (!v) fail('風量を指定してください: 1|2|3|4|auto');
      const ac = await pickAc();
      assertInRange(ac, ac.settings.mode, 'vol', v === 'auto' ? 'auto' : v, '風量');
      await applyAndReport(ac, { air_volume: v === 'auto' ? 'auto' : v });
      break;
    }

    case 'swing': {
      const v = args[0];
      if (!['on', 'off'].includes(v)) fail('remo swing <on|off>');
      const ac = await pickAc();
      await applyAndReport(ac, { air_direction: v === 'on' ? 'swing' : 'still' });
      break;
    }

    case 'on':
    case 'off': {
      const ac = await pickAc();
      await applyAndReport(ac, { button: cmd === 'off' ? 'power-off' : '' });
      break;
    }

    case 'light': {
      const button = args[0];
      const list = await client.appliances();
      const li = list.find((a) => a.type === 'LIGHT');
      if (!li) fail('照明が登録されていません。');
      if (!button) {
        console.log(`指定可能: ${li.light.buttons.map((b) => b.name).join(', ')}`);
        break;
      }
      await client.sendLightButton(li.id, button);
      console.log(C.g(`✓ ${li.nickname} に "${button}" を送信しました`));
      break;
    }

    case 'raw': {
      const path = args[0];
      if (!path) fail('パスを指定してください: remo raw /1/devices');
      const data = await client._get(path, { force: true });
      console.log(JSON.stringify(data, null, 2));
      break;
    }

    default:
      fail(`不明なコマンド "${cmd}"。remo --help を見てください。`);
  }
} catch (e) {
  if (e instanceof RateLimitError) fail(e.message);
  if (e instanceof ApiError && e.status === 401) {
    fail('認証に失敗しました。トークンが無効か失効しています。remo login <TOKEN> で再設定してください。');
  }
  fail(e.message);
}

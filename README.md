# Nature Remo PC

[![CI](https://github.com/naitsuku/nature-remo-pc/actions/workflows/ci.yml/badge.svg)](https://github.com/naitsuku/nature-remo-pc/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Nature Remo を PC から操作する。デスクトップアプリ / CLI / ローカル Web UI。
エアコンの温度制御が主目的。

アプリ本体は依存パッケージゼロ（Node.js 18+ の標準機能のみ）で、
macOS / Windows / Linux で同じコードが動く。Electron と electron-builder は
パッケージングのためだけの devDependency。

> [!IMPORTANT]
> **これは非公式のソフトウェアです。** Nature 株式会社とは一切関係がなく、
> 同社による承認・支援・保証を受けていません。「Nature Remo」は同社の製品名です。
> 公開されている [Nature Cloud API](https://developer.nature.global/) を
> 利用する、いち個人が作ったクライアントにすぎません。

---

**English** — An unofficial desktop app, CLI, and local web UI for controlling
[Nature Remo](https://nature.global/) smart remotes from a PC, focused on air
conditioner temperature control. Nature ships mobile apps but no desktop client,
so this drives the public Cloud API directly.

The app itself has **zero runtime dependencies** (Node.js 18+ built-ins only) and
the same code runs on macOS, Windows, and Linux; Electron is used only for
packaging. The Cloud API allows just 30 requests per 5 minutes per account, so
request budgeting — debounced controls, response-driven state updates, cached
reads, and paused polling — is the center of the design rather than an
afterthought. See [レート制限への対応](#レート制限への対応).

Not affiliated with, endorsed by, or supported by Nature Inc.
The UI is in Japanese, as is the rest of this README.

---

## セットアップ

```bash
node bin/remo.mjs login <アクセストークン>
```

トークンは https://home.nature.global/ にログインして「Generate access token」で発行する。
保存先は OS 標準の設定ディレクトリ（権限 600）:

| OS | 保存先 |
|---|---|
| macOS | `~/Library/Application Support/nature-remo-pc/config.json` |
| Windows | `%APPDATA%\nature-remo-pc\config.json` |
| Linux | `~/.config/nature-remo-pc/config.json` |

環境変数 `NATURE_REMO_TOKEN` でも指定でき、そちらが優先される。

## デスクトップアプリ（Electron）

```bash
npm start
```

ウィンドウのサイズと位置は終了時に保存され、次回復元される。多重起動すると既存の
ウィンドウが前面に出る。

## ローカル Web UI（ブラウザ版）

```bash
npm run serve
```

`http://127.0.0.1:7645` が既定ブラウザで開く。`--no-open` で自動起動を抑止、`PORT` で変更可能。
Electron 版とまったく同じ画面で、同じトークンを共有する。

## 配布パッケージのビルド

```bash
npm run dist:mac    # dmg + zip（arm64 / x64）
npm run dist:win    # NSIS インストーラ + zip + ポータブル
npm run dist        # 両方
npm run pack        # 未圧縮の .app / unpacked のみ（動作確認用）
```

macOS から Windows 版をビルドするには wine が必要（`brew install --cask wine-stable`）。

成果物名には OS 名を入れてある。`${productName}-${version}-${arch}.${ext}` のままだと
macOS の zip と Windows の zip が同名になり、後から生成した方が先のものを黙って
上書きする。NSIS とポータブルも同じ理由で `-setup` / `-portable` を付けている。

### Windows ARM64 では zip を使う

**electron-builder の `portable` ターゲットは arm64 で壊れた実行ファイルを吐く。**
ダブルクリックしても何も起きず、コマンドラインから起動すると `%TEMP%` への展開すら
行われないまま ExitCode 1 で即終了する。同じ設定の x64 ポータブルは正常に動くので、
arm64 固有の問題（Windows 11 ARM64 の x86 エミュレーション自体は正常で、無関係）。

そのため portable は x64 のみとし、ARM64 Windows には zip を配る。zip は Electron の
実行ファイルをそのまま固めたもので、展開して `Nature Remo PC.exe` を起動するだけ。
Windows 11 ARM64 (build 26200) で動作を確認済み。

x64 版のインストーラとポータブルは ARM64 Windows でもエミュレーションで動くが、
ネイティブの zip の方が速い。

**署名していない**ので、配布して他人の環境で開くと警告が出る。自分で使う分には、
macOS なら初回だけ右クリック →「開く」、Windows なら SmartScreen の
「詳細情報」→「実行」で起動できる。

## CLI

```bash
node bin/remo.mjs status        # 室温・エアコン設定・API残量
node bin/remo.mjs temp 26       # 設定温度
node bin/remo.mjs up 2          # 現在値から +2℃
node bin/remo.mjs mode warm     # cool | warm | dry | blow | auto
node bin/remo.mjs fan auto      # 1 | 2 | 3 | 4 | auto
node bin/remo.mjs swing on
node bin/remo.mjs off           # 電源オフ
node bin/remo.mjs light on
node bin/remo.mjs list          # 家電一覧（ID付き）
node bin/remo.mjs raw /1/devices
```

エアコンが複数ある場合は `--ac <名前の一部|ID>` で対象を指定する。`--json` で機械可読出力。

温度やモードは機種ごとの許容値を `GET /1/appliances` の `aircon.range` から取得して
**API を叩く前に**検証するので、無効値でレート制限を浪費しない。

## 構成

```
electron/main.js    Electron メインプロセス（サーバ起動・ウィンドウ・メニュー）
bin/remo.mjs        CLI
src/config.mjs      トークン保管（OS別パス、権限600）
src/remo-client.mjs Nature Cloud API クライアント（レート制限＋キャッシュ）
src/server.mjs      ローカル HTTP サーバ（静的配信 + /api/* 中継）
web/                フロントエンド（素の HTML/CSS/JS、ビルド不要）
build/              アプリアイコン（icon.svg が原本、png/icns はそこから生成）
```

Electron・ブラウザ・CLI の 3 つが `src/` を共有していて、フロントエンドは
どちらの入り口でも同じ `web/` を読む。Electron 版はサーバを子プロセスではなく
メインプロセス内で起動し、ポートは OS に割り当てさせる（固定ポートの衝突を避ける）。

ブラウザは `/api/*` としか通信しない。アクセストークンはサーバプロセス内に留まり、
ページ側には一切渡らない。

## レート制限への対応

Nature Cloud API は **1アカウントあたり 5分で 30リクエスト**。超過すると 429 になる。
この制限は緩くないので、設計の中心に据えている。

- **クライアント側の滑走窓** — 直近5分の送信数を自前で数え、上限に達する前に手前で止める。
  読み取り系には予約枠（3リクエスト分）を残し、操作系が制限で弾かれないようにする。
- **GET のキャッシュ（15秒）と同時リクエストの合流** — 複数タブを開いても実リクエストは増えない。
- **操作のデバウンス（700ms）** — 「+」を連打しても送信は1回。
  実測: 3クリック（25→22℃）で API リクエストは **1回**。
- **POST のレスポンスで状態を更新** — 送信後に再取得しないので1操作1リクエスト。
- **ポーリングは60秒間隔、非表示タブでは停止** — 1回の更新で2リクエスト使うため、
  60秒間隔で5分あたり10リクエスト。残り20を操作用に確保する。
- **残量の可視化** — 画面下部に `X-Rate-Limit-Remaining` の実値を表示。

## 仕様上の注意

- Remo は赤外線を一方的に送るだけなので、API が返す状態は
  **「Remo が最後に送った内容の記憶」**。純正リモコンを直接操作すると実機とズレる。
- `auto` モードの `temperature` は絶対温度ではなく**基準からのオフセット**（例: -2〜+2）。
  UI 側でオフセット表示に切り替えている。
- モードごとに温度・風量の許容値が異なる（`blow` は温度指定なし、`dry` は風量指定なしなど）。
- POST と GET でフィールド名が違う（送信 `temperature`/`operation_mode`/`air_volume` に対し、
  取得 `temp`/`mode`/`vol`）。

## Tauri に移る場合

フロントエンド（`web/`）はそのまま使えるが、`src/remo-client.mjs` 相当を Rust 側に
書き直して `invoke` で繋ぐ必要がある。バイナリは 90〜130MB から数MBまで小さくなる。
現状の Electron 版はバックエンドを一切書き直さずに済んでいるのが利点。

## セキュリティ

- サーバは `127.0.0.1` のみにバインドする（LAN に露出しない）。
- DNS リバインディング対策として `Host` ヘッダを localhost 系に限定。
- CSRF 対策としてクロスオリジンからの `/api/*` 呼び出しを拒否。
- 静的配信はパスを正規化したうえで `web/` 配下に収まることを確認する。
- 設定ファイルは権限 600 で保存し、`.gitignore` 済み。
- レンダラは `nodeIntegration: false` / `contextIsolation: true` / `sandbox: true`。
  ページに Node の権限を渡さず、バックエンドには HTTP 越しにしか触れない。
- 自分のオリジン以外への遷移を禁止し、外部リンクは既定ブラウザに投げる。

## 開発

```bash
npm test     # ネットワークにもトークンにも触れないテスト
npm run serve  # ブラウザ版で動かす（Electron のビルド不要）
npm start      # デスクトップアプリとして動かす
```

テストは静的配信・パストラバーサル拒否・DNS リバインディング対策・CSRF 対策・
レート制限の滑走窓・キャッシュの合流を検証する。Nature API には一切接続しないので、
トークンが無くても、CI でも同じように走る。

## 免責

作者はこのソフトウェアの使用によって生じたいかなる損害についても責任を負わない。
エアコンという実機を操作するソフトウェアなので、挙動を理解したうえで使うこと。

## ライセンス

[MIT](LICENSE)

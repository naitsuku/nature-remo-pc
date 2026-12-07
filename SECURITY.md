# セキュリティ

## アクセストークンの扱い

このアプリは Nature Cloud API のアクセストークンを 1 つ保持します。扱いは次のとおりです。

- **保存先** — OS 標準の設定ディレクトリに権限 600 で保存します。
  - macOS: `~/Library/Application Support/nature-remo-pc/config.json`
  - Windows: `%APPDATA%\nature-remo-pc\config.json`
  - Linux: `~/.config/nature-remo-pc/config.json`
  - 環境変数 `NATURE_REMO_TOKEN` でも指定でき、そちらが優先されます。
  - `NATURE_REMO_CONFIG_DIR` で保存先そのものを差し替えられます。
- **送信先** — `https://api.nature.global` のみです。他のどこにも送りません。
- **ブラウザには渡りません** — 画面は `/api/*` 経由でしか通信せず、トークンは
  サーバプロセス（Electron のメインプロセス）内に留まります。
- **収集していません** — このアプリに解析・計測・クラッシュレポートの類はありません。

トークンを失効させたいときは [home.nature.global](https://home.nature.global/) で再発行してください。
共用PCで試した場合は、上記の `config.json` を削除してください。

## ローカルサーバについて

画面は、アプリが起動するローカル HTTP サーバから配信されます。以下で保護しています。

- `127.0.0.1` のみにバインドし、OS が割り当てる空きポートを使います（LAN には出ません）。
- `Host` ヘッダを localhost 系に限定します（DNS リバインディング対策）。
- クロスオリジンからの `/api/*` 呼び出しを拒否します（CSRF 対策）。
- 静的配信はパスを正規化し、`web/` 配下に収まることを確認します。
- レンダラは `nodeIntegration: false` / `contextIsolation: true` / `sandbox: true` です。
- 自分のオリジン以外への遷移を禁止し、外部リンクは既定ブラウザに渡します。

これらは `npm test` で自動検証されます。

## 配布物に署名はありません

コード署名証明書を持たないため、配布しているバイナリは未署名です。
macOS では Gatekeeper、Windows では SmartScreen の警告が出ます。
不安な場合は、リポジトリを clone して自分でビルドしてください。

リリースに添付している `SHA256SUMS.txt` で、ダウンロードしたファイルが
GitHub Actions でビルドされたものと一致するか確認できます。

## 脆弱性の報告

セキュリティ上の問題を見つけた場合は、公開 Issue ではなく
[Security Advisory](https://github.com/naitsuku/nature-remo-pc/security/advisories/new)
から報告してください。個人開発のため即応はお約束できませんが、必ず目を通します。

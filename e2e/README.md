# E2E テスト

実際の mistl を使う通しのテストです。`npm test` と CI には含まれません。

## 実行状況

**2026-12-06 時点で、このディレクトリのテストは一度も実行していません。** 作成した環境では、コマンドの実行が承認されませんでした。通ったケースも失敗したケースもまだありません。下の「未確認の前提」はコードと記録から決めたもので、初回の実行で直す必要が出る可能性があります。

| ファイル | 内容 | 状況 |
| --- | --- | --- |
| `grants.e2e.mjs` | mistl 2台とモック AI。DID の許可なしの拒否、許可、1日と通算の回数上限、期限、取り消し | 未実行 |
| `chat.e2e.mjs` | ブラウザ2プロファイルで出品・申込み・承認し、mistai で mistl の提供者とチャット。allowlist ではブラウザからモデルに届かないこと | 未実行 |
| `mcp.e2e.mjs` | ペアリング済みの mistl の MCP から、出品と申込みの読み取りツールを呼ぶ | 未実行 |

## 前提

- Node.js 22.13 以降の 22 系か 24 以降。`npm ci` 済み。
- `mistl` が PATH にあること。別のバイナリは `MISTL_BIN` で指定します。
- シグナリングは mistl とアプリの既定のままです。localhost の relay がなければ公開 relay に接続するので、ネットワークが必要です。
- AI はテストが起動するローカルのモックです。外部の AI API は使いません。

`grants` と `chat` は、一時ディレクトリの state-dir と別インスタンス名で mistl を起動し、終了時に消します。普段使っているデーモンの設定や認可モードは変えません。ルーム名は毎回ランダムで、ルーム名とトークンは出力で伏せます。

## 実行

```sh
# DID ごとの許可（mistl だけで動く）
npm run test:e2e -- grants

# 契約とチャット（Playwright が追加で必要。package.json には入れていない）
npm install --no-save playwright
npx playwright install chromium
npm run test:e2e -- chat

# すべて
npm run test:e2e
```

インストール済みの Chromium を使う場合は `E2E_CHROMIUM` に実行ファイル、別の場所の Playwright を使う場合は `E2E_PLAYWRIGHT` にモジュールの場所を指定します。Playwright がないと `chat` は失敗します。`chat` はポート 5199 から順に空きを使って開発サーバーを起動します。

## MCP のシナリオ

`E2E_MCP_COMMAND` がないと skip になります。skip は「未実行」で、合格ではありません。ペアリングは CLI での承認が必要なため手で行います。このシナリオは普段の mistl を使います。

1. `npm run dev` で Guild を開き、自分の出品を1件作ります。別のブラウザプロファイルから申込みを1件送ります。
2. `mistl daemon start` と `mistl network on` を実行します。
3. Guild の「設定 → MCP」で MCP を有効にし（「書き込みツールを公開する」はオフ）、`mistl mcp pair` のコードを入力して CLI で承認します。タブは開いたままにします。
4. gateway につながる MCP の stdio サーバーの起動コマンドを、JSON 配列で指定して実行します。コマンドは、手元の mistl が MCP クライアント向けに案内しているものを使います。

```sh
E2E_MCP_COMMAND='["mistl","<サブコマンド>"]' npm run test:e2e -- mcp
```

書き込みツール（`offer.create`、`offer.update`、`request.approve`、`request.reject`）は操作ごとにブラウザでの確認が必要なので、このテストでは呼びません。[README.ja.md](../README.ja.md) の「実機確認: MCP Gateway」の手順 5、6 で確かめます。

## 未確認の前提

- mistl の CLI と出力の形は [poc/README.md](../poc/README.md)（mistl `a11c7b5` の dev ビルドで確認）に合わせています。インストール版との差は確かめていません。
- grant の `expires_at` は ISO 8601 の文字列で送ります。記録に形式がないため、拒否される場合は mistl の仕様に合わせて直します。
- 拒否は利用者側の HTTP 502 として判定します（同じ記録による）。
- MCP の公開ツール名は `tc-guild__offer.list` の形です（mistlib-mcp の `publicToolName`）。gateway が MCP の stdio 接続を提供するかは未確認です。
- `mock-model` を共有する mistl の提供者と、ブラウザの mistai が接続できることは、まだ確かめていません。

## 共有 DID の互換性の確認（2026-12-28）

同じオリジンで動く tc-linkai と共有 DID の記録を安全に共用できるかを、実ブラウザ（Chromium）で確かめた記録です。このディレクトリのテストには含まれません。対象は、tc-guild（`fd7279c`）と tc-linkai の同日時点の develop をそれぞれ本番用にビルドしたものです。一つのローカルサーバーに並べ、外部への通信は遮断しました。

各場面で「Guild → linkai」と「linkai → Guild」の両方の起動順を試し、すべて合格しました。

| 場面 | 結果 |
| --- | --- |
| 初回 | 先に起動したアプリが作った DID を、もう一方も使う |
| 既存の KV 記録（控えあり、控えなし、控えとポインターなし） | DID は変わらない |
| 旧 CID 形式の記録（Guild の旧版、linkai の旧版が作成） | DID を保って KV に移り、旧ブロックは消える |
| KV の読み取り失敗（控えあり、控えなし） | 保存内容は変わらず、新しい DID も作らない。読めるようになると元の DID に戻る |
| KV の記録の破損（控えなし） | 同上 |
| 旧 CID 形式の記録の読み取り失敗（控えなし） | 同上。その後 KV に移る |

- 新版は、どの場面でもポインターに CID を書かず、KV 以外の端末内ファイルに秘密鍵を残しませんでした。
- 対照として修正前の linkai を KV の記録がある状態で起動すると、別の DID を作って旧形式で保存しました。古い版が残っている間は、この上書きが起こり得ます。
- 読み取り失敗は、ブラウザのファイル読み取りに `NotReadableError` を返させて再現しました。実機の故障や、Chromium 以外のブラウザでは確かめていません。

## 既知の制限（tc-guild の外）

ブラウザから mistai で直接ルームに入ると、提供側に見えるのは一時的な node ID で、DID は確かめられません。そのため DID ごとの grant はブラウザからのチャットに適用できません。これは mistl の認可と mistai の接続の仕組みによるもので、tc-guild では回避していません。

- 記録: [poc/README.md](../poc/README.md) の「結果」。コードから判断した内容で、実機では未確認です。
- 再現手順: `chat.e2e.mjs` と同じ構成で契約後に、提供側で `mistl authz mode ai allowlist` を実行し、利用者の DID を `PUT /service/v1/grants/ai/<DID>` で許可してから、ブラウザでチャットを送ります。拒否される想定です。

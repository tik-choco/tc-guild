# TC Guild

AI Network の提供者がモデルと利用条件を公開し、利用者が契約を申し込んでチャットを試せる C2C マーケットです。Phase 1 は出品、両当事者の署名、締結後の Room ID 配送、mistai チャット試用までを扱います。出品は承認不要です。

## 起動

Node.js 22.13 以降の 22 系、または 24 以降と npm を使います。

```sh
npm ci
npm run dev
```

Vite が表示する `http://localhost:5173` を開きます。同一オリジンの共有 Ed25519 DID があれば引き継ぎ、なければ初回起動で生成します。別端末からアクセスする場合は、Web Crypto と WebRTC が使える HTTPS を用意してください。シグナリングは mistseed 既定の tik-choco 共通名前空間を使い、mistlib はローカルリレーを優先します。

## 2 プロファイルで試す

1. AI Network の提供側で、既知の Room ID とチャット用のモデル ID を用意します。チャットまで試すには AI の提供プロセスを起動しておきます。
2. 別ブラウザ、または同じブラウザの独立した 2 プロファイルで起動 URL を開きます。「プロフィール」で DID が異なることを確認します。
3. 提供者は「出品する」でタイトル、説明、モデル ID、日数、1 日あたりの回数、タグを入力します。「提供する AI Network の Room ID」に接続先を入れて保存します。
4. 利用者は「出品一覧」で出品を開き、「契約を申し込む」を押します。「マイ契約」が「承認待ち」になります。この時点で利用者は通信が切れても申込みを端末に保持します。
5. 提供者は「受信した申込み」で条件を確認し、「承認して署名」を押します。利用者の「マイ契約」が「締結済み」になり、Room ID が表示されます。「拒否」を押した場合は「拒否済み」になります。
6. 利用者はモデルを選び「チャットで試す」を押します。短いメッセージを送信し、応答が返ることを確認します。提供側の既定モデルを使うこともできます。
7. オフライン再送を確かめるには、出品の同期後に提供者の画面を閉じ、利用者から申し込みます。同じ提供者プロファイルで開き直すと、ピア接続の確立後に保留中の申込みが届きます。

一覧への出品の反映と契約配送には、相手の発見と WebRTC 接続の確立が必要です。フッターの接続状態とピア数を確認できます。接続後は約 12 秒ごとにも同期を試みます。

## MCP Gateway

1. 「設定 → MCP」で「MCP を有効にする」を選びます。
2. `mistl daemon start` でデーモンを起動し、外部ネットワーク接続が無効なら `mistl network on` で有効にします。
3. `mistl mcp pair` で発行したワンタイムコードを Guild に入力します。CLI で接続元と `tc-guild` の公開ツールを確認し、承認します。

| リスク | ツール |
| --- | --- |
| 読み取り | `offer.list`（キーワード・タグ検索）、`offer.get`、`agreement.list`、`request.list` |
| 書き込み | `offer.create`、`offer.update` |
| 高リスク | `request.approve`、`request.reject` |

書き込みと高リスクのツールは初期状態で無効です。公開するには「書き込みツールを公開する」を選び、CLI で変更後のツール一覧と権限（`--write`、承認・拒否にはさらに `--destructive`）を承認します。Guild は操作ごとに確認を表示します。出品更新には現在のリビジョンが必要です。新規出品の Room ID は Guild の編集画面で設定します。

## 構成とデータ

- Preact + Vite + TypeScript で構成します。mistseed がページのノードとルームを管理し、Guild が公開ルーム `tc-guild-v1` への再参加、出品の再送、未配送契約の再送を管理します。
- 本人のプロフィールは署名済み `tc:profile` v2 です。同一オリジンでは共有バスの `user-profile` トピックで CID を共有し、公開ルームでは署名済みレコードを同期します。出品一覧と詳細では、検証済みの現在の表示名を優先します。画像はプロフィール画像 API で処理します。
- プロフィールの mistl ペアリングは任意です。有効な委譲があれば root DID を確認済み本人として表示します。出品の作者、契約署名、個別配送では共有 leaf DID を使います。
- 公開出品は Signed Envelope v2 の `tc-guild:offer` レコードです。提供者 DID と出品 UUID の組で作者を確認し、署名済みの `op: "delete"` を記録します。削除後は新しい ID で出品できます。Envelope v2 の上限は record が 56 KiB、peer が 7,800 バイトで、Guild の出品は署名込みで 10,000 バイトまでです。
- 申込み時点の署名済み出品の正規化 JSON 全体を `recordDigest` でハッシュし、mistsign の subject と条件に記録します。mistsign v1 の `purpose` は `com.tik-choco.tc-guild:rental-v1`、`terms` 内の用途は `tc-guild/rental-v1` です。両者の直接署名と `formation: all` を使い、期待する合意 ID・当事者・用途を束の検証時に指定します。
- Peer Envelope v2 で、公開ルームのピア ID、宛先、接続時のチャレンジ、一時 ECDH 公開鍵を leaf DID に結び付けます。申込み、承認・拒否、証拠束、Room ID は、送信者と宛先 DID を署名で固定し、P-256 ECDH／HKDF で共有した鍵で AES-GCM 暗号化して `MistNode.sendMessage(peerId, …)` で個別送信します。証拠束を運ぶ暗号化フレームは既存の 48,000 バイト上限を使います。
- 提供者が設定した Room ID は端末の localStorage に保存します。承認時点の Room ID が契約にひもづき、`formed` を検証した利用者だけが受け取れます。Room ID の配送と試用で公開レコード、共有バス、共有 LLM 設定への書き込みは発生しません。
- `src/ui` に共通ヘッダー、初回ガイドとサンプル、マーケット画面、一般・AI 接続・MCP の設定を置きます。`src/styles.css` でテーマとモーションを揃えます。
- AI 接続タブは mistai の `LlmSettings` で `tc-shared-llm-config-v1` を共有し、接続先・タスク・提供を設定します。契約の試用は専用のモデル選択と mistai `ConsumerClient` を使い、接続状態・モデル発見・会話履歴は試用セッション内に保持します。
- `src/lib/agent-tools` が mistseed のノードを mistlib-mcp に接続します。MCP は公開出品と契約の必要項目だけを返し、Room ID、署名済み証拠束、共有 AI の認証情報は返しません。
- `tc-app-manifest:tc-guild` に連携情報を自己申告します。PWA の起動 URL とスコープは配信ディレクトリに追従します。

同一オリジンで別の対応アプリを開き、leaf DID が一致すること、表示名・画像の更新が Guild に反映されること、AI 接続設定が共有されることを確認できます。別人同士の契約を試す場合は、上記の手順どおり独立したブラウザプロファイルを使います。

## 既知の制限

- Room ID を知っている人は直接接続できます。期間と回数は表示用の条件です。Phase 2 では mistl grant を使い、接続権限・期限・利用上限を提供側で強制する予定です。
- 支払い・課金機能と信用スコアは Phase 1 の範囲外です。信用スコアは Phase 3 の対象です。
- 中央ストアやオフライン中継はありません。相手と同時にオンラインになれること、シグナリングと P2P 接続が機能することが配送の前提です。公開一覧のキャッシュは端末間で一時的に異なる場合があります。
- DID の鍵・契約・Room ID はブラウザのローカルデータです。消去すると復元できません。バックアップと端末間同期は未実装です。Vault は次工程です。契約の操作は各プロファイルで 1 タブを使用してください。出品を編集しても締結済み契約の条件や Room ID は更新されません。

## 検証

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Vitest では署名付き出品の更新・削除と作者の検証、2 者の締結・拒否、改ざん・誤配送の拒否を検証します。模擬ピアでは提供者オフライン時の保留、再接続後の個別配送、保存からの復元、試用時の共有 AI 設定の隔離を検証します。MCP では SDK のツール一覧・呼び出しを通じて、検索と結果の範囲、Room ID の非開示、書き込みの既定無効と操作ごとの確認を検証します。チャット試用は、メモリー内の通信路で mistai のルーム提供とモック LLM につないで応答を検証します。

次の 2 つは実際の mistl とネットワークが必要で、`npm test` の対象外です。`npm run test:e2e` 用の通しのテストと実行状況は [e2e/README.md](e2e/README.md) にあります。

### 実機確認: MCP Gateway

1. `npm run dev` で開き、自分の出品を 1 件と、別プロファイルからの申込みを 1 件用意します。
2. 「MCP Gateway」の手順でペアリングします。「書き込みツールを公開する」はオフのままにします。
3. Gateway に接続した MCP クライアントのツール一覧が読み取りの 4 件だけであることを確かめます。
4. `offer.list`（`query`、`tag`）、`offer.get`、`agreement.list`、`request.list` を呼び、結果の範囲が画面と一致すること、Room ID、署名済み証拠束、AI の接続情報が含まれないことを確かめます。
5. 「書き込みツールを公開する」をオンにし、CLI で変更後の一覧と権限を承認します。`offer.update` と `request.reject` を呼ぶたびに確認が出ること、「許可しない」で何も変わらないことを確かめます。確認は 30 秒以内に操作します。時間を過ぎた呼び出しは失敗します。
6. Room ID を設定した出品への申込みを `request.approve` で承認し、利用者側が「締結済み」になることを確かめます。

### 実機確認: 実際の提供者とのチャット

1. [poc/README.md](poc/README.md) の「再実行」に沿って、モック LLM、提供者 A のデーモン、A の `ai.providers`（ランダムなルーム名で `mock-model` を提供）まで準備します。認可モードは初期状態の open のままにします。
2. ブラウザの提供者で、モデル `mock-model` と手順 1 のルーム名を Room ID にして出品します。
3. 別プロファイルから申し込み、承認後に「チャットで試す」でメッセージを送ります。
4. 応答 `ok` が表示され、`curl 127.0.0.1:18999/count` の値が増えることを確かめます。

## 配信（FTPS）

`just deploy` には `just` と `guru` が必要です。

1. `.env.example` を `.env` にコピーし、`FTPS_HOST` と `FTPS_USER` を設定します。配信先ディレクトリ `FTPS_REMOTE_DIR` と、それが配信される URL パス `FTPS_BASE_PATH`（例 `/guild/`）も設定します。
2. 端末ごとに一度 `just ftps-login` を実行してパスワードを保存します。Windows は DPAPI で暗号化して `%APPDATA%\tc-guild\ftps.cred` に保存します。Linux / macOS は各プロジェクトで `$XDG_CONFIG_HOME/tik-choco/ftps.cred`（既定は `~/.config/tik-choco/ftps.cred`）を共有します。`systemd-creds` があれば暗号化し、なければ平文ファイルに保存します（いずれも mode 600）。保存先は `FTPS_CRED_FILE` で変更でき、実行時は環境変数 `FTPS_PASSWORD` が優先されます。
3. 変更をコミットした `develop` ブランチで `just deploy` を実行します。`guru merge main` が `main` にマージ・push して `develop` に戻り、`FTPS_BASE_PATH` 向けにビルドした `dist/` を FTPS で配信します。サーバー側の `.deploy-manifest.json` を使って変更を判定します。

`just deploy --dry` はアップロード予定を表示します。この場合も `main` へのマージ・push と FTPS 接続が行われます。配信ビルドだけを確認するには `FTPS_BASE_PATH=/guild/ npm run build` を使います。`--verify`、`--full`、`--prune`、`--verbose` の説明は `node scripts/ftps-upload.mjs --help` で表示できます。

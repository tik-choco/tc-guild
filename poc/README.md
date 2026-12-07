# Phase 0 PoC: mistl の DID 単位 AI 推論許可

2026-12-05 に実機で確認（mistl `a11c7b5`、dev ビルド `target/debug/mistl`、mistlib 0.8.0-beta.6）。
提供者 A と利用者 B を、別の state-dir と別インスタンスで同じマシンに起動した。上流 LLM はローカルのモック（`mock.mjs`）。シグナリングは既定の公開リレーを使い、ルーム名はランダム。

## 結果

| 確認したこと | 結果 |
|---|---|
| B の `/v1/rooms/<R>/chat/completions` から A のモデルを呼ぶ（初期状態の open モード） | 成功（200） |
| A で `authz mode ai allowlist` → grant のない B | 拒否（B の HTTP は 502 `upstream backend error`、モックに届かない） |
| `PUT /service/v1/grants/ai/<B の DID>` `{}` | B は再接続なしで通る（200） |
| `limits.max_requests`（`day`、`total`） | 上限に達すると 502、モックに届かない |
| `expires_at`（15 秒後） | 期限前は 200、期限後は 502 |
| `DELETE /service/v1/grants/ai/<DID>` | 直後から 502 |

コードから判断したこと（実機では未確認）:
- 許可は、署名付き DID hello で確かめた**接続元の DID** と照合する。root DID に許可しても、委任先の leaf で接続すると通らない。
- ブラウザが mistai で直接ルームに入ると、A に見えるのは一時的な node ID で、DID は確かめられていない。ブラウザから直接つなぐ場合、DID 単位の許可は使えない。

## Phase 2 への注意

- **契約の当事者 DID = 利用者のローカル mistl の DID** にする。利用者はローカル mistl 経由で接続する。ブラウザは mistl から委任した鍵で、代わりに契約へ署名する。
- **利用回数は、その期間の上限を設定している間しか数えられない**（実測）。`total` の上限を入れた時点の回数は 0 から。`day` の上限がない間の利用は `day` の回数に入らない。契約の上限は、契約の開始時から入れておく。
- `PUT` は丸ごと置き換える。`{}` を送ると期限も上限もない許可になる。再試行しても期限が延びないよう、`expires_at` には契約の終了時刻をそのまま送る。
- 拒否されたとき、利用者側の HTTP は 502 の汎用エラーだけ。理由を出すには、提供者側の `/usage`、`/grants` を見る必要がある。
- 許可は、提供ノードの AI 全体に対する DID 単位のもの。モデルやルームごとには分けられない（Phase 4）。
- manage トークンは提供者側だけで持つ。Service API は CORS がなく、ブラウザから直接は呼べない。

## 再実行

リポジトリのルートから `poc/` に移動します。既定では隣の `mistl` チェックアウトの `target/debug/mistl` を使います。別のバイナリを使う場合は `MISTL_BIN` を設定します。

```bash
cd poc
. ./env.sh                                   # a / b 関数（state-dir と instance を固定）
node mock.mjs &                              # 127.0.0.1:18999、/count で到達回数
a daemon run > a.log 2>&1 &  b daemon run > b.log 2>&1 &
a network on; b network on
R=poc$(openssl rand -hex 6); echo $R > room.txt
a config set ai.providers '[{"id":"mock","label":"mock","base_url":"http://127.0.0.1:18999/v1","api_key":"","enabled":true,"models":["mock-model"]},{"id":"room","label":"room","base_url":"mist-network://'$R'","api_key":"","enabled":true,"provide":true,"shared":[{"provider_id":"mock","model":"mock-model"}]}]'
b config set ai.providers '[{"id":"room","label":"room","base_url":"mist-network://'$R'","api_key":"","enabled":true}]'
b ai serve start                             # 表示された openai_base_url から export B_API=127.0.0.1:<port>
bash call.sh                                 # 200 になるまで数回（P2P の接続待ち）
a authz mode ai allowlist; bash call.sh      # 502
TOKEN=$(a authz token create poc --scope manage --json | tr -d '"[:space:]')
BASE=$(a daemon status | grep -o 'http://127.0.0.1:[0-9]*' | head -1)
ENC=$(node -e 'console.log(encodeURIComponent(process.argv[1]))' "$(b key did | grep -o 'did:key:[A-Za-z0-9]*')")
curl -X PUT "$BASE/service/v1/grants/ai/$ENC" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"limits":{"period":"total","max_requests":1}}'
bash call.sh; bash call.sh                   # 200 → 502
b daemon stop; a daemon stop; kill %1        # 片付け
```

`state/`、`room.txt`、`*.log` は Git の追跡対象外です。

## Phase 2 の通し確認（未実行）

提供者の連携役が、契約から grant の作成、回数の集計、解約までを通すことを実機で確かめる手順です。Vitest では MISTL の Service API v1 の仕様に沿った応答で検証しました。実機ではまだ実行していません。

1. 上の「再実行」を `b ai serve start` まで進め、利用者側のポートを `B_API` に設定します。リポジトリのルートで `npm run agent:build` を実行します。
2. B のペアリング: `b key pair` で発行したコードを、ブラウザの利用者プロファイルの「mistl ペアリング」に入力します。契約の当事者は、この B の DID です。
3. 別のターミナルで `GUILD_AGENT_ORIGIN` に Guild の origin を設定し、`PROVIDER_DID` に提供者の Guild の DID を指定して `bash enforce.sh` を実行します。A を allowlist にし、manage トークンを `state/` に保存して連携役を起動し、ブリッジのトークンを `state/agent-bridge.token` に保存します。Guild の設定には、このファイルの中身を貼り付けます。
4. 提供者の Guild で「設定 → 提供者の連携」に `http://127.0.0.1:18787` と表示されたトークンを保存します。モデル `mock-model` とルーム名 `room.txt` の Room ID で出品します。
5. 利用者の Guild から申し込み、提供者が承認します。確かめること:
   - `bash call.sh` が 200 になる（grant が入った）。承認前は 502。
   - A の `/service/v1/grants` に B の DID があり、`expires_at` が締結から出品の日数後、`limits` が出品の 1 日あたりの回数と一致する。
6. 承認後の確認で成功した呼び出しの回数を控えます。`bash enforce-check.sh 3` で 3 回とも成功し、連携役の `used` が 3 増え、両者の「マイ契約」に同じ回数が出ることを確かめます。出品の上限まで送り、上限の次の呼び出しが 502 になることも確かめます。
7. 提供者の「契約を終了する」を押し、直後の `bash call.sh` が 502 になり、利用者の画面が「解約されました」になることを確かめます。
8. 連携役を止めて同じ状態ファイルで再起動し、集計が 0 に戻らず、同じ契約の grant が再度 PUT されないことを確かめます。

片付け: 連携役を Ctrl-C で止め、`state/agent-*.token` と `state/agent-state.json` を消します（`state/` は Git の追跡対象外です）。

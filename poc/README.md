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

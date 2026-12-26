# シャッターシュート — 開発の引き継ぎ

スマホのカメラ越しに撃ち合う1対1のWeb ARゲーム。遊び方・起動・ファイル構成・制限は [README.md](README.md) を先に読むこと。ここには、コードだけでは分からない経緯と注意点を書く。

## 現在の状態（2026-12-27）

- 公開中: https://ar-shooter.shiome.workers.dev （Cloudflare Workers + Durable Objects、無料プラン）
- 2人対戦は実機で遊んで好評。練習モード（敵ロボット）は、PCのChromeでのみ確認済みで、**スマホの傾きセンサーでの動作は未確認**。

## 作業のしかた

- Node 22（`nvm use`）。`npm install` → `node test.js`（ルールとAPIの通しテスト）→ `npm run dev:cloudflare`（手元で本番と同じ環境）→ `npm run deploy`。
- `npm run deploy` は、ログイン中のCloudflareアカウントへ公開する。**今のURLを更新するには、これまでと同じアカウントで `npx wrangler login` する。** 別のアカウントだと、別のURLに2つ目のゲームができる。
- 公開は外部に影響し、対戦中のルームも消えるので、実行前にユーザーへ確認する。
- 文言は日本語。見た目はカメラのファインダー風で統一している。

## 変えると壊れやすい決定

- **MediaPipeは 0.10.21 に固定。** 1.x系は利用状況の計測データをGoogleへ送るため、「映像は送信しない」という方針に合わせて避けた。
- **通信はロングポーリング（普通のPOSTだけ）。** SSEはCloudflareのQuick Tunnelが非対応、WebSocketは自己署名証明書のiOS Safariで失敗しやすい、という理由。Cloudflare版だけにするならWebSocketに替えてもよい。
- **HP・残弾・勝敗はサーバー（`game.js`）が決める。** 命中したかどうかだけは撃った側の端末が判定する。
- **全ルームを1つのDurable Objectのメモリに置く。** 個人規模なら無料枠に収まる。保存はしていない。
- **CSPは `public/_headers` が唯一の定義**で、`server.js` もそこを読む。外部の読み込み先を増やすときはここを変える。
- `public/` にファイルを足したら、`server.js` の `FILES` にも足す（Cloudflare版は自動で配信される）。
- iOSの傾きセンサーの許可は、ボタンを押した直後に求める必要がある（`enter()` の最初で `startMotion()` を呼ぶ理由）。
- カメラはHTTPSか `localhost` でしか動かない。

## 既存のウェブサイトに載せる方法

1. **リンクを張る（最も確実）**: 上の公開URLへのリンクかボタンを置く。サイト側の作業はこれだけ。
2. **ページに埋め込む**: 許可の指定がないとカメラが動かない。スマホでは画面が狭くなるので、全画面に近い大きさにする。iOS Safariの埋め込みでカメラと傾きセンサーが動くかは未確認なので、実機で試す。

       <iframe src="https://ar-shooter.shiome.workers.dev"
               allow="camera; accelerometer; gyroscope; autoplay; screen-wake-lock; web-share; clipboard-write"
               style="width:100%;height:100dvh;border:0"></iframe>

3. **独自ドメインで動かす**: ドメインがWorkerと同じCloudflareアカウントにあれば、`wrangler.jsonc` に次を足して公開する。

       "routes": [{ "pattern": "game.example.com", "custom_domain": true }]

`public/` だけを静的ホスティングに置いても動かない（対戦も練習モードも `/api/` を同じドメインで必要とする）。`/some-path/` のような下の階層に置くのも、ファイルの参照が `/` 始まりなので不可。

## 計測済みの性質

- 日本の固定回線からでも、Cloudflareの入口が米国になることがあり、その場合はダメージの反映が約0.25秒遅れる（合計約0.6秒）。
- 気になる場合の改善案: 撃った側の画面だけ、サーバーの返事を待たずに火花を出す。

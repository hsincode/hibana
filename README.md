# Hibana

Discord AI bot・設定API・WebダッシュボードをまとめたBun / TypeScriptモノレポ。

| パス              | 内容                                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- |
| `apps/bot`        | Discord gateway、LLM / ツールループ、履歴・再開、Docker sandbox、スキル、通話                                         |
| `apps/api`        | Elysia、Discord OAuth、ロール管理、Postgres（本番は Supabase。[docs/database.md](docs/database.md)）、botとの設定同期 |
| `apps/web`        | React / Viteの設定ダッシュボード                                                                                      |
| `packages/shared` | 設定スキーマ・モデルカタログ・トリガー                                                                                |

Advisor、旧来の自動モデルRouter、品質検証（verify）、速度優先（fast）は削除済みです。モデルは明示的な選択（ユーザー → サーバー → 移行済み既定値 / 環境変数）で決まります。例外は Anthropic プロバイダーの「Anthropic / Auto (Jev)」プリセットで、これを選んだときだけ Jev が難易度に応じて Haiku 5.5 / Sonnet 5.5 / Opus 5.5 と effort を決めます（[docs/jev.md](docs/jev.md#anthropic-の-auto-routing)）。OpenRouterプロバイダー、サブエージェント、Reactの画面遷移は引き続き利用できます。

プロバイダー「Anthropic Workspace」（`anthropic_workspace`）のターンは、Claude Managed Agents のセッションで動きます。ループ・会話・作業領域（チャンネルごとのクラウドのコンテナ）は Anthropic 側にあり、Hibana はプロンプトと、Discord・設定のツールを渡します。モデルは Anthropic と同じ Haiku 5.5・Sonnet 5.5・Sonnet 5.6・Opus 5.5・Opus 5.6（Auto は無し）で、Haiku 5.5 で ultra を選んだときだけ、公式 API の dynamic workflows を使います（Haiku Ultra）。専用の鍵 `ANTHROPIC_WORKSPACE_API_KEY` が要り、プリセットは最初は非公開です（公開は Web の `/models` から。`WEB_API_URL` を空にした bot だけの構成では公開できず、使えるのは `PROVIDER=anthropic_workspace` を既定にしたときだけです）。1 ターン・1 日・月の金額、1 ターンの時間、同時ターン数に上限があります。`/clear` は、会話に加えてクラウドの作業ファイルも消します（workflow run が開いたままのセッションは、削除が拒否されて残ることがあります）。**実際の API では、手元から Haiku 5.5 で確かめただけです**（2026-10-12。`main` に載せ替える前のコードで、Ultra なしの全項目と、Haiku Ultra のターン 1 回）。判断記録 #76、[ADR-0011](docs/adr/0011-add-anthropic-workspace-provider.md)、[docs/anthropic-workspace.md](docs/anthropic-workspace.md)。

## 開発

Bun 1.4.4以降、Docker（sandboxを使う場合）が必要です。

```sh
bun install --frozen-lockfile
cp apps/bot/.env.example apps/bot/.env
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
# .envのトークン・OAuth・APIキーを設定
bun run dev:api
bun run dev:web  # 別ターミナル
bun run dev:bot  # 別ターミナル
```

botだけなら `WEB_API_URL` を空にして起動できます。APIの `DATABASE_URL` が空の場合はメモリ保存です。本番ではPostgres接続を設定してください。botとAPIの `WEB_INTERNAL_TOKEN` は同じ値にします。

Discord Developer PortalでMessage Content Intentを有効にしてください。メンバー検索にはServer Members Intent、通話にはVoice関連のBot権限も必要です。自動アクション（[docs/automations.md](docs/automations.md)）でロールを変えるには、botに「ロールの管理」権限を付け、botのロールを対象のロールより上に置きます。

```sh
make fmt                 # bun fmt で整形（プロンプトとスキルは .prettierignore で除外）
make ci                  # 整形の検査・型検査・テスト・bot / Webビルド
bun run test:ui          # Chromiumによる画面テスト
make sandbox-image      # amd64。言語処理系・ブラウザ・メディア処理を含む大きなイメージ
make sandbox-smoke      # Docker隔離・ファイル操作の確認
```

## 主な機能

- メンション、Hibana / ひばな / ヒバナ / 火花、旧トリガー、スレッド・フォーラム名で応答。ダッシュボードで選んだチャンネル（複数可）では、人の発言すべてに応答。
- `/switch`、`/temperature`、`/exa`、`/verify`、`/fast`、`/clear`、`/context`、`/retry`。
- 会話履歴と Auto Routing の経路は `HIBANA_DATA_DIR/conversations.db`（SQLite）に保存し、bot の再起動（デプロイ）をまたいで続ける。`/clear`・モデルの変更・guild の設定変更で消える（#59、[ADR-0008](docs/adr/0008-keep-conversations-across-restarts.md)）。
- `/usage`: Anthropic API の推計利用額を、当日・当月・モデル別・直近7日で表示。応答の `usage` に `packages/shared` の単価表を掛けた推計で、請求額とは一致しない。日付は UTC。集計は `HIBANA_DATA_DIR/anthropic_usage.json` に約400日分を保存（#44）。Anthropic Workspace の分はこの推計に入らず、別の行で、セッションが報告する list cost（公開単価での額）の合計を出す。集計は `HIBANA_DATA_DIR/anthropic_workspace_usage.json`（#76）。だれでも実行できる（2026-10-15 まで owner のみ。#85）。
- Web の `/analytics`（ログインした全員。2026-10-15 まで administrator のみ、#85）: Anthropic の Admin API の cost report から、日毎の利用料を表示。1日の目安（月 $200 ÷ その月の日数）を超えた日と、予算の残りが分かる。月の集計は、クレジットが付与される毎月5日から翌月4日まで（#81）。請求ベースで組織全体が対象。API の環境変数 `ANTHROPIC_ADMIN_API_KEY`（Admin API キーなど、cost report を読めるキー）が必要で、未設定ならページにその旨を表示する。日付は UTC（#48）。進行中の日（UTC）は cost report に載らないので、Admin API の usage report のトークン数に単価表を掛けた「今日の推計」を出し、1 分ごとに読み直す（#85）。
- Web の `/settings`（全体の設定、#161）: temperature・exa・スレッド履歴と要約・MCP サーバー URL・通話の設定と、予算が少ないときのモデルと閾値。すべてのサーバーと DM に共通の値で、ログインした全員が見られ、Moderator と Administrator が変えられる。使えるサーバーを選んで外部 MCP サーバーを登録するのもここ（[docs/mcp.md](docs/mcp.md)）。
- `/analytics` の「利用状況」（Administrator だけ、#110）: 同じ月の、bot が応答したターン数（失敗を含む）、使った Discord ユーザーの人数（Administrator を除いた人数も）、公開サイトの数（今公開中の数と、その月に作られた数）、日ごと・モデル別の内訳。bot がターンごとに送る `/internal/logs` から API が数える（会話ログの保存 `WEB_LOGS_ENABLED` が無効でも数える）。保存するのは日・ユーザー ID の鍵つきハッシュ・プロバイダー・モデル・成否の件数だけで、400 日で消す。インデックスと保存の仕方は #111 の計測で決めた。記録の始まりからの累計も出す。#112 の配信より前の利用は、残っていたログと Discord の履歴から一度だけ足した（#116。2026-10-11 より前は推定）。
- Chat Completions / Responses / Anthropic Messages / Claude Managed Agents（Anthropic Workspace、#76）。プロバイダーの認証情報を分離。
- [Jev 判定と行動選択モード](docs/jev.md)。根拠照合・分類と、Jev がファイル操作・検索などの各行動を選ぶ実行モードを別々に ON / OFF。
- Discord操作、ファイル編集・配信、Exa検索、[外部MCP](docs/mcp.md)、スキルCRUD、静的サイト公開。
- 制限付きDockerでのbash・メディア処理・ブラウザ・動画レンダリング。Python製の既存メディアスキルは資産として引き継ぎ。Anthropic Workspace のターンは Docker を使わず、Anthropic のコンテナで動く（スキル・サイトの公開・画像生成・VPN などは使えない）。
- GitHub device login、Surfshark / VPN Gate、xAI STT / S2S通話（オプトイン）。
- 会議の録音と文字起こし（`/recording start|stop`、#118）: ボイスチャンネルの発言を xAI の Speech to Text で文字にし、全員が抜けるか止めると、サーバーの Text Generation Model（既定 Claude Haiku 5.5 / medium、Anthropic API のモデルから選ぶ）で要約して、要約と全文のファイルをコマンドを送ったチャンネルに送る。最長 3 時間・同時 2 件。通話と同じ `VOICE_ENABLED` と `XAI_API_KEY` が要る。**実際の Discord・xAI ではまだ動かしていない**。[docs/recording.md](docs/recording.md)。
- サーバー／個人の設定、OAuth・ロール・利用停止、成果物・スキル管理のWeb画面。

## 本番の構成

設定 API の DB は Supabase（東京）の Postgres で、API の関数は Vercel の `hnd1`（東京）で動きます（2026-10-21 の `a796753` から。#93、[ADR-0012](docs/adr/0012-move-api-database-to-supabase.md)）。

```mermaid
flowchart LR
  browser["利用者・管理者<br>ブラウザ"]

  subgraph vercel["Vercel"]
    web("hibana-web<br>bot.hsincode.com<br>静的な SPA")
    api("hibana-api<br>api.bot.hsincode.com<br>Elysia・Bun の関数<br>hnd1（東京）")
  end

  subgraph supabase["Supabase（ap-northeast-1、東京）"]
    pooler["Supavisor<br>transaction モード :6543"]
    db[("Postgres 17・Free プラン（NANO）<br>全テーブルで RLS を有効<br>Data API は公開しない")]
  end

  admin["Anthropic Admin API<br>cost report・usage report"]
  discord["Discord<br>Gateway・REST API・OAuth2"]

  subgraph vps["VPS（東京）"]
    bot("bot<br>hibana.service・Bun")
    snap[("runtime_state.json<br>受け取った設定の写し")]
  end

  client["利用者<br>Discord のクライアント"]

  browser -- "HTTPS" --> web
  browser -- "HTTPS /api/*<br>セッションの cookie" --> api
  api -- "TCP・TLS（Bun の SQL）<br>プール 最大 5 本<br>アイドル 5 秒" --> pooler
  pooler --> db
  api -- "HTTPS（1 分キャッシュ）" --> admin
  api -- "OAuth2 のトークンの交換<br>ユーザー・サーバー一覧" --> discord
  bot -- "HTTPS /internal/snapshot 30 秒ごと（ETag）<br>/internal/budget 2 分ごと<br>/internal/logs ターンごと（利用状況）<br>起動時・変更時の報告" --> api
  bot -- "受け取った設定を保存<br>起動時に読み戻す" --> snap
  bot -- "Gateway（WebSocket）・REST" --> discord
  client --> discord
```

角の丸い四角は Hibana のプロセス、円柱はデータの保存先、四角は外部のサービスと利用者、外側の枠は事業者とリージョンです。矢印は接続を始める側から受ける側へ向き、ラベルは経路と頻度です。DNS と TLS の終端（Cloudflare）、relay と CI/CD、sandbox・公開サイト、LLM のプロバイダー、bot の会話の保存先（SQLite）は省いています。省いたものの詳細と、Neon から移した経緯の図は [docs/architecture.md](docs/architecture.md) にあります。

## 運用・移行

稼働先・更新手順は[本番環境](docs/production.md)を参照してください。

[移行手順](docs/migration.md)に、Git履歴・旧データの扱い、Vercel / systemd設定と検証範囲を記載しています。

リポジトリ: <https://github.com/hsincode/hibana>

MIT。元リポジトリの著作権表示と履歴を保持しています。

設定画面のサブエージェントは off（無効）/ on（明示的な委譲要求時）/ ultra（Claude Code の Ultracode：xhigh とワークフローの常時編成）/ multi（役割分担・並列の Multi-Agent）から選択できます。Anthropic Workspace では、Haiku 5.5 で ultra を選んだときだけ委譲（Managed Agents の workflow run）が働き、それ以外は委譲なしで動きます。この ultra は Ultracode とは別の仕組みで、xhigh に固定せず、キーワード `ultracode` も効きません（#76）。保存済みの effort・Jev 判定とは独立しています（ultra の間だけ xhigh で動きます）。既存の Ultra 設定はそのまま ultra として引き継ぎ、Ultracode として動きます。on / ultra / multi ではメッセージにキーワード `ultracode` を書くと、その回だけワークフローで実行します。multi では Jev 行動選択モードを使いません。保存済みの個人設定はサーバー設定から独立します。仕組みと Claude Code との違いは [Ultra（Claude Code の Ultracode）](docs/ultracode.md) を参照してください。
Service Tier は auto / default / priority / flex / ultrafast を設定でき、OpenAI・Codex Plus/Pro・ChatGPT の親・子エージェントのリクエストに適用します。auto はフィールドを省略して接続先の既定値を使い、他プロバイダーには送信しません。モデル・接続先・アカウントによって利用可否や料金が異なります。ultrafast は対応モデルと権限のあるアカウント（API の対象顧客、Codex では Enterprise / Pro 500 など）に限られ、API 料金は標準の約 6 倍です。権限がない場合はエラーにならず、レスポンスの `service_tier` が default などに落ちることがあります。旧 fast フラグは復活させません。
送信値は [OpenAI API Reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/) に準拠しています。設定保存・HTTPリクエスト生成・子への継承は自動テスト対象ですが、各ゲートウェイやChatGPTでの全Tierの受付・速度・課金は実測していません。
協調ツール、サブエージェントのモデル・effort 設定、履歴継承と検証範囲は
[Multi-Agent V2](docs/multi-agent.md) を参照してください。

Anthropic API のターンのシステムプロンプト・effort の推奨値・途中経過の表示は [anthropic-prompt.md](docs/anthropic-prompt.md) を参照してください。

PCの画像生成連携とサービス操作は [local-image-generation.md](docs/local-image-generation.md) を参照してください。

# Anthropic API のターンのプロンプト

プロバイダー `anthropic` のターンが送るシステムプロンプト・effort・途中経過の設定（判断記録 [#224](https://github.com/hsincode/hibana/issues/224)、返信の長さは [#226](https://github.com/hsincode/hibana/issues/226)）。Anthropic Workspace は別の経路で、[anthropic-workspace.md](anthropic-workspace.md) を参照。

## システムプロンプト

| プロバイダー                       | システムプロンプト                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `anthropic`（Auto を含む）         | `apps/bot/prompts/harness/anthropic.md` だけ                                               |
| `anthropic_workspace`              | `apps/bot/prompts/harness/workspace.md`（Haiku Ultra は `workspace-ultra.md` を足す）      |
| ほかのすべて（GPT・DeepSeek など） | `apps/bot/prompts/harness/codex.md` と、`harness.ts` が足す Environment の節と返信の決まり |

- 選ぶのは `apps/bot/src/harness.ts` の `systemPrompt`。ターンのプロバイダーだけで決まる
- ペルソナ・運用プロンプト（`apps/bot/prompt.md`）・コンテキスト・スキル・MCP の一覧は、どのプロバイダーでも同じ `# AGENTS.md instructions` の user メッセージで送る。`anthropic.md` は、そのメッセージに従うよう書いてある
- ツールの名前と定義は、ほかのプロバイダーと同じ（`shell_command`・`apply_patch`・`update_plan`・`view_image` と `mcp__` 名の統合ツール）。`anthropic.md` は、ツールの定義に無い Hibana の挙動だけを説明する（コマンドごとに新しいコンテナになる、時間の上限、計画は利用者に見えない、など）
- 別のプロバイダーの親が起動した `anthropic` の子エージェントには、親のシステムプロンプト（`codex.md`）を引き継ぐ。`anthropic` のターン自体は子を起動しない（#35）
- 配信で `anthropic.md` が変わると、続いている会話の次のリクエストで、それより前の thinking ブロックが捨てられる。会話は続く（`drop_block`。[prompt-cache.md](prompt-cache.md#残る編集と-drop_block)）

`codex.md` との主な違い:

- Codex CLI のエージェントという前提と、見出しの語数・箇条書きの行数・語調の細かい規則が無い
- 返信の最後に次の作業を提案するよう求めない
- 手順の多い作業では、最初のツール呼び出しの前に、何をするかを 1 行で書くよう求める。1〜2 回の調べもので済むときは書かない（#226）

返信の長さ（#226）:

- 短めを基本にし、チャットで読まれるという理由を添える。長くするのは、詳しさを頼まれたときか、詳細が相手の判断を変えるとき
- 答えか結果を先に書き、それだけ読んで分かるようにする。頼まれていない詳細は省く。失敗したことと確かめられなかったことは省かない
- 文は崩さない（きちんとした文で書く）
- 途中経過の回数の上限は、`anthropic.md` には書かない。`prompt.md` には、どのプロバイダーにも共通の目安（1 ターンに 3 回ほど）がある
- #224 で分けたときは、`codex.md` にあった簡潔さの指示が抜けていた。`anthropic-prompt.test.ts` が、長さの指示が残っていることを確かめる

## effort の推奨値

モデルだけを選んで effort を指定しないときの値。どのプロバイダーのモデルも `medium`。`medium` の無いモデルは、次に強い段階にする（DeepSeek と Refuseless は `high`）。

モデルごとに選べる段階は `packages/shared/src/catalog.ts` の `MODEL_EFFORTS` が唯一の表で、画面の選択肢・推奨値・bot が送る値（`apps/bot/src/llm.ts` の `wireEffort`）が同じ表を使う。保存済みの effort がモデルに無い段階のときは、次に強い段階、それも無ければ最も強い段階で送る。

- モデルを選んだときに保存する値と、画面の初期値: `packages/shared/src/settings.ts` の `modelEffort`
- 保存された effort が無いとき、`LLM_EFFORT` が無いときの既定、子エージェントのモデルを変えたとき: `apps/bot/src/config.ts` の `recommendedEffort`

2 つは同じ値にそろえる（`anthropic-prompt.test.ts` が確かめる）。Anthropic Workspace も同じ値になる。すでに保存されている effort は書き換えない。

## 途中経過

ツール呼び出しの間にモデルが書く文は、短ければ `text` ブロック、長ければ thinking ブロックで届く。thinking ブロックの方は、頼まない限り中身が空になる。

- `anthropic` の、公式の対応表にあるモデル（Fable 5.2・5.1・5、Mythos 5.2・5.1、Opus 5.6・5.5、Sonnet 5.6・5.5）へのリクエストに、`thinking.display: "updates"` と beta `thinking-display-updates-2026-08-18` を付ける（`apps/bot/src/llm.ts` の `PROGRESS_UPDATES`）。Haiku 5.5 と、表に無いモデルには付けない
- 中身のある thinking ブロックと `text` ブロックを、届いた順に Discord の進捗へ出す。推論のブロックは、この設定でも空のまま届くので、出ない
- 頼んでいないリクエストの thinking ブロックは、中身があっても出さない（その場合の中身は推論の要約のため）
- 途中経過は返信の本文には入らない。thinking ブロックは、受け取ったまま次のリクエストに送り返す

## 出所

文面はこのリポジトリのために書いたもので、Claude Code のプロンプトの本文と、公開文書の例文は写していない。取得日は 2026-12-22（返信の長さの分は 2026-12-23）。

| 対象                                                                                                        | 参照した公開文書                                                                                           |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `anthropic.md` の「How a turn works」「Replies in Discord」「Doing the work」「Actions that affect others」 | `workspace.md` の自作の文が土台（出所は [anthropic-workspace.md](anthropic-workspace.md)）                 |
| 最初に何をするかを書く、大きな区切りで知らせる、古い文体の規則を入れない、effort は `medium` から           | <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6>       |
| 短い簡潔さの指示を入れる（effort では返信は確実には短くならない）                                           | <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5>         |
| 簡単な質問では予定を書かせない                                                                              | <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6>     |
| 要点を先に、それだけ読んで分かるように書き、不要な詳細を省く                                                | <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2>      |
| 理由を添える、「〜する」で書く、途中経過を抑える指示を足さない                                              | <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices> |
| `display: "updates"`、対応するモデル、ブロックの返し方                                                      | <https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates>                          |
| 「Where your instructions come from」「Tools」「The workspace」                                             | Hibana のコード（`harness.ts`・`agent.ts`・`tools/sandbox.ts`・`tools/index.ts`）の挙動                    |

ガイドにあって入れていないもの: 不要な確認を減らす文（ほかの指示に従いにくくなる副作用がある）、調べすぎを防ぐ文（コーディングには勧められていない）、字数の上限・計算・箇条書きの字下げ・文書の詳しさの文（該当する問題を確認していない）。

## 実 API で確かめたこと（2026-12-22、commit 4ab5221）

`LlmClient` が組み立てたリクエスト（`anthropic.md`、ツール 113 件、effort medium、短いテスト文 1 つ）から `max_tokens`・`stream`・`cache_control` を外し、`/v1/messages/count_tokens`（無料）に送った。

- Opus 5.6・Opus 5.5・Sonnet 5.6・Sonnet 5.5・Fable 5.2: `display: "updates"` と `block_binding` を同時に付けて 200。入力は 12,846〜12,847 トークン
- Haiku 5.5: `display` なし（この bot が送る形）で 200。入力は 9,350 トークン
- 対照として、Opus 5.6 のリクエストから beta `thinking-display-updates-2026-08-18` だけを外すと 400（`thinking.adaptive.display: Input should be 'summarized', 'omitted'`）。`count_tokens` がこの項目を検査していることの確認

## 確かめていないこと

- 実 API の `/v1/messages`。途中経過が実際に thinking ブロックで届き、進捗に出ること
- 新しいシステムプロンプトでの応答の質・トークン数・費用。返信の長さの指示（#226）で実際に短くなるか
- 実際の Discord での途中経過の見え方

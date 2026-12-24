import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Agent } from "../agent";
import { loadConfig, recommendedEffort } from "../config";
import { promptSections } from "../harness";
import { LlmClient } from "../llm";
import { Runtime } from "../runtime";
import { type Context, type Json, type ToolDef } from "../types";
import { emptyGuild, modelEffort } from "@hibana/shared/settings";
import { MODEL_PRESETS } from "@hibana/shared/catalog";

// Decision record: #224. What a turn on Anthropic's own API sends for Claude:
// its own system prompt, the recommended effort and the progress updates.

const prompts = join(import.meta.dir, "../../prompts/harness");
const context = (): Context => ({
  guildId: "1",
  channelId: "10",
  userId: "20",
  botId: "30",
  thread: false,
  depth: 0,
  delivered: false,
});
const systemOf = async (provider: string, model: string) => {
  const runtime = new Runtime(
    loadConfig({
      HIBANA_DATA_DIR: "/tmp/hibana-tests",
      RUNTIME_STATE_PATH: "",
      ANTHROPIC_API_KEY: "fixture",
    }),
  );
  runtime.snapshot.guilds["1"] = {
    ...emptyGuild(),
    selection: { provider, model, effort: "medium" },
  };
  expect(runtime.resolve("1", "20").selection.provider).toBe(provider);
  return (await promptSections(runtime, context(), "")).system;
};

test("an Anthropic turn gets its own system prompt, whatever the model and with auto routing", async () => {
  const own = await readFile(join(prompts, "anthropic.md"), "utf8");
  for (const model of ["claude-opus-5-6", "claude-haiku-5-5", "auto"]) {
    const system = await systemOf("anthropic", model);
    expect(system).toBe(own);
    expect(system).not.toContain("Codex");
  }
});

test("the Anthropic prompt says how long a reply is, and asks for an opening line on longer work only", async () => {
  // #226: splitting the prompt off (#224) dropped the shared prompt's
  // conciseness rules without anything noticing.
  const own = await readFile(join(prompts, "anthropic.md"), "utf8");
  expect(own).toContain("Keep replies short by default");
  expect(own).toContain("leave out details they did not ask for");
  expect(own).not.toContain("include everything");
  expect(own).toContain("When the work will take several steps");
  expect(own).not.toContain("Before your first tool call of a turn");
});

test("every other provider keeps the shared system prompt, byte for byte", async () => {
  const shared = await readFile(join(prompts, "codex.md"), "utf8");
  const others = [
    ...new Map(MODEL_PRESETS.map((p) => [p.provider, p.model])),
  ].filter(
    ([provider]) => !["anthropic", "anthropic_workspace"].includes(provider),
  );
  expect(others.map(([provider]) => provider)).toContain("claude_max");
  const sent = new Set<string>();
  for (const [provider, model] of others)
    sent.add(await systemOf(provider, model));
  expect(sent.size).toBe(1);
  const [system] = [...sent];
  expect(
    system!.startsWith(`${shared}\n\n# Environment\nCWD: /workspace\n`),
  ).toBe(true);
  // Recorded on main 0dab486, before the Anthropic prompt was split off. A
  // deliberate change to the shared prompt updates it.
  expect(new Bun.CryptoHasher("sha256").update(system!).digest("hex")).toBe(
    "fde58be75905436944e421175d2e466d83dfe7168bcaf5549db2a0a1068e6944",
  );
});

test("Opus 5.6 is recommended medium effort where a model is picked and where none is stored; other models keep theirs", () => {
  for (const [model, effort] of [
    ["claude-opus-5-6", "medium"],
    ["claude-fable-5-2", "medium"],
    ["claude-opus-5-5", "high"],
    ["claude-sonnet-5-6", "high"],
    ["claude-haiku-5-5", "high"],
    ["gpt-6-luna", "max"],
    ["deepseek-flash", "max"],
  ] as const) {
    expect(modelEffort(model)).toBe(effort);
    expect(recommendedEffort(model, "anthropic")).toBe(effort);
  }
});

const tool: ToolDef = {
  type: "function",
  function: {
    name: "lookup",
    description: "Look something up.",
    parameters: { type: "object", properties: {} },
  },
};
const call = (id: string) => ({
  type: "tool_use",
  id,
  name: "lookup",
  input: {},
});
const note = (thinking: string) => ({
  type: "thinking",
  thinking,
  signature: "sig",
});
/** A client that answers with `replies` in turn and keeps what it was sent. */
function client(replies: Json[]) {
  const sent: { headers: Record<string, string>; body: Json }[] = [];
  const llm = new LlmClient(
    loadConfig({ ANTHROPIC_API_KEY: "fixture", CLAUDE_MAX_API_KEY: "fixture" }),
    async (_url, init) => {
      sent.push({
        headers: init?.headers as Record<string, string>,
        body: JSON.parse(String(init?.body)),
      });
      return Response.json({
        usage: { input_tokens: 1, output_tokens: 1 },
        ...replies.shift()!,
      });
    },
  );
  return { llm, sent };
}
const DONE = {
  content: [{ type: "text", text: "done" }],
  stop_reason: "end_turn",
};
const UPDATES = "thinking-display-updates-2026-08-18";

test("progress updates are asked for only on Anthropic's API, with a model that has them", async () => {
  for (const [provider, model, updates] of [
    ["anthropic", "claude-opus-5-6", true],
    ["anthropic", "claude-opus-5-5", true],
    ["anthropic", "claude-sonnet-5-6", true],
    ["anthropic", "claude-sonnet-5-5", true],
    ["anthropic", "claude-fable-5-2", true],
    // Not in the documentation's table: Haiku, and an unreleased id.
    ["anthropic", "claude-haiku-5-5", false],
    ["anthropic", "claude-fable-5-5", false],
    ["claude_max", "claude-opus-5-5", false],
  ] as const) {
    const { llm, sent } = client([DONE]);
    await llm.complete(
      { provider, model, effort: "medium" },
      [{ role: "user", content: "Hi" }],
      [tool],
    );
    const { headers, body } = sent[0]!;
    expect((body.thinking as Json).display).toBe(
      updates ? "updates" : undefined,
    );
    expect((headers["anthropic-beta"] ?? "").includes(UPDATES)).toBe(updates);
    // The header carries both betas; the binding control is still there.
    if (provider === "anthropic")
      expect(headers["anthropic-beta"]).toContain(
        "thinking-binding-controls-2026-08-01",
      );
  }
});

async function run(replies: Json[], model = "claude-opus-5-6") {
  const { llm, sent } = client(replies);
  const shown: string[] = [];
  const result = await new Agent(llm).run({
    selection: { provider: "anthropic", model, effort: "medium" },
    messages: [{ role: "user", content: "Go" }],
    tools: [tool],
    context: {
      ...context(),
      progress: async (text) => {
        shown.push(text);
      },
    },
    maxRounds: 5,
    temperature: 1,
    nativeSearch: false,
    execute: async () => ({ ok: true }),
  });
  return { result, shown, sent };
}

test("an update in a thinking block is shown as progress and goes back unchanged, but is no part of the reply", async () => {
  const content = [
    note(""),
    note("設定を読みました。次に書き込みを直します。"),
    call("a"),
  ];
  const { result, shown, sent } = await run([
    { content, stop_reason: "tool_use" },
    DONE,
  ]);
  expect(shown).toEqual(["設定を読みました。次に書き込みを直します。"]);
  expect(result.text).toBe("done");
  const assistant = (sent[1]!.body.messages as Json[]).find(
    (m) => m.role === "assistant",
  )!;
  expect(assistant.content).toEqual(content);
  expect(
    result.messages.filter((m) => m.role === "assistant").map((m) => m.content),
  ).toEqual(["", "done"]);
});

test("updates and text are shown in the order they came; text alone is shown as before; nothing written shows nothing", async () => {
  const { shown } = await run([
    {
      content: [
        note("原因は時刻の比較でした。"),
        { type: "text", text: "直します。" },
        call("a"),
      ],
      stop_reason: "tool_use",
    },
    {
      content: [note(""), { type: "text", text: "確かめます。" }, call("b")],
      stop_reason: "tool_use",
    },
    { content: [note(""), call("c")], stop_reason: "tool_use" },
    DONE,
  ]);
  // The third identical call is refused, not the request.
  expect(shown).toEqual([
    "原因は時刻の比較でした。\n直します。",
    "確かめます。",
  ]);
});

test("a thinking block is never shown when updates were not asked for", async () => {
  // Without `display: "updates"` text in a thinking block is reasoning.
  const { shown } = await run(
    [
      { content: [note("reasoning"), call("a")], stop_reason: "tool_use" },
      DONE,
    ],
    "claude-haiku-5-5",
  );
  expect(shown).toEqual([]);
});

test("a paused response keeps the updates of both halves", async () => {
  const { shown } = await run([
    { content: [note("検索しています。")], stop_reason: "pause_turn" },
    { content: [note("見つかりました。"), call("a")], stop_reason: "tool_use" },
    DONE,
  ]);
  expect(shown).toEqual(["検索しています。\n見つかりました。"]);
});

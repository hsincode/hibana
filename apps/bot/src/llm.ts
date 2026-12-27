import type { ServiceTier } from "@hibana/shared/settings";
import type { Config, Selection } from "./config";
import { recommendedEffort } from "./config";
import {
  addUsage,
  type Json,
  type Message,
  type ToolCall,
  type ToolDef,
  type Usage,
} from "./types";
import { apiFailure, ProviderError, thinkingMismatch } from "./llm-errors";
import { concreteSelection, routedEffort } from "./auto-route";
import {
  deferTools,
  toolSearchFor,
  withDeclaredReferences,
} from "./tool-search";
import { readCompletion } from "./llm-stream";
import {
  requestCompletion,
  type RequestHooks,
  type RetryNotice,
} from "./llm-request";
import {
  PrefixAudit,
  type PrefixReport,
  type RequestTrace,
} from "./prefix-audit";
import { downloadPublic } from "./network";
export { retryDelay } from "./llm-request";

// Claude Opus 5.5 / 5.6, Sonnet 5.5 / 5.6 and the Fable / Mythos 5 line reject a
// fixed `budget_tokens`, `thinking.type=disabled` and sampling parameters with
// HTTP 400. Depth is set only through `output_config.effort`. (Sonnet 5.5's own
// thinking-off mode, `between_tools`, is not used, and Opus 5.6 and Sonnet 5.6
// reject it; effort none maps to low.)
export const adaptiveOnlyClaude = (model: string) =>
  /claude-(opus-5-[56]|sonnet-5-[56]|fable-5|mythos-5)/.test(model);
// Every Claude 5-series model rejects `budget_tokens` and sampling parameters;
// Opus 5 and Sonnet 5 still accept `thinking.type=disabled`.
const claude5 = (model: string) =>
  /claude-(opus|sonnet|fable|mythos)-5/.test(model);
export function wireEffort(
  model: string,
  effort?: string | null,
): string | undefined {
  if (!effort) return undefined;
  // Ultra is a local multi-agent mode, not a provider effort. Start from the
  // strongest normal rung and let the existing model clamps choose its wire value.
  if (effort === "ultra") effort = "max";
  // These models cannot switch thinking off; the cheapest valid rung is low.
  if (adaptiveOnlyClaude(model) && effort === "none") return "low";
  if (model.includes("muse-spark"))
    return effort === "none" ? "minimal" : effort === "max" ? "xhigh" : effort;
  if (model.includes("ox-alpha") && model.startsWith("stealth/"))
    return effort === "none" ? "minimal" : effort;
  if (/gemini|grok-4\.5/.test(model))
    return ["max", "xhigh"].includes(effort) ? "high" : effort;
  if (/grok-4\.[67]/.test(model)) return effort === "max" ? "xhigh" : effort;
  if (effort === "medium" && !/gpt-|grok|claude|gemini/.test(model))
    return "high";
  if (effort === "xhigh" && !/gpt-|claude/.test(model)) return "max";
  return effort;
}
export function protocolFor(
  selection: Selection,
  nativeSearch = false,
): "chat" | "responses" | "anthropic" {
  if (["claude_max", "anthropic"].includes(selection.provider))
    return "anthropic";
  if (selection.provider === "deepseek" && nativeSearch) return "responses";
  if (selection.provider === "chatgpt") return "responses";
  if (selection.provider === "openai" && /^gpt-6/.test(selection.model))
    return "responses";
  return "chat";
}
// exa modes (#46): auto = the provider's own web search where it has one,
// else Exa; on = Exa only; off = no web search at all. Claude Max stays on Exa
// under auto: its gateway is not verified to pass server tools.
export function nativeSearchFor(s: Selection, mode: string, enabled: boolean) {
  return (
    enabled && mode === "auto" && ["deepseek", "anthropic"].includes(s.provider)
  );
}
// Anthropic server tools: the `_20260209` variants (dynamic filtering) need
// Opus/Sonnet 4.6+; other models get the basic variants. Each is capped at 10
// uses per request (#46) because every search is billed.
export function anthropicWebTools(model: string, taken: Set<string>): Json[] {
  const dynamic = /claude-(opus|sonnet|fable|mythos)-(5|4-[6-9])/.test(model);
  return [
    {
      type: dynamic ? "web_search_20260209" : "web_search_20250305",
      name: "web_search",
      max_uses: 10,
    },
    {
      type: dynamic ? "web_fetch_20260209" : "web_fetch_20250910",
      name: "web_fetch",
      max_uses: 10,
    },
  ].filter((t) => !taken.has(t.name)); // A same-named client tool would be a 400.
}
/** True for an Anthropic assistant turn that called a client tool beside a
 *  server tool (web search, web fetch, their code execution) whose result is
 *  not in the turn. The API stops with `tool_use` before running the server
 *  tool and runs it on the next request, whose user turn may then hold only
 *  `tool_result` blocks: any text or image there is a 400 that names the
 *  server tool use (#103). Other providers have no `server_tool_use` blocks. */
export function awaitsServerTool(message: Message | undefined): boolean {
  if (message?.role !== "assistant" || !message.tool_calls?.length)
    return false;
  const blocks = (message.providerBlocks ?? []) as Json[];
  const answered = new Set(
    blocks
      .filter((b) => /_tool_result$/.test(String(b.type)))
      .map((b) => b.tool_use_id),
  );
  return blocks.some(
    (b) => b.type === "server_tool_use" && !answered.has(b.id),
  );
}
// The server-side tool loop stops after a fixed number of iterations with
// `pause_turn`; resending the paused turn continues it. Bounded so a stuck
// loop cannot keep spending.
const MAX_PAUSE_RESUMES = 3;
export function outputBudget(
  model: string,
  effort: string | undefined,
  configured: number,
) {
  // Thinking counts toward max_tokens and cannot be switched off on these
  // models; a thinking-off sized limit cuts agentic replies short.
  if (adaptiveOnlyClaude(model)) return 65536;
  const top =
    effort === "max" ||
    effort === "xhigh" ||
    (effort === "high" && /grok-4\.5|gemini|stealth\/ox-alpha/.test(model));
  return Math.min(
    65536,
    Math.max(
      configured,
      top
        ? 32768
        : effort === "high" || effort === "medium"
          ? 16384
          : effort === "low"
            ? 8192
            : 0,
    ),
  );
}
export function toChat(m: Message, supportsDeveloper = false): Json {
  const {
    images,
    providerBlocks,
    turnStart,
    internal,
    sticky,
    promptUpdate,
    ...rest
  } = m;
  const out: Json = {
    ...rest,
    // OpenAI's newer GPT chat models accept `developer`; older compatible APIs
    // get the same authority through `system` instead of rejecting the request.
    role: m.role === "developer" && !supportsDeveloper ? "system" : m.role,
    content: images?.length
      ? [
          ...(m.content ? [{ type: "text", text: m.content }] : []),
          ...images.map((url) => ({ type: "image_url", image_url: { url } })),
        ]
      : m.content,
  };
  // DeepSeek thinking (and other OpenAI-compat providers) 400 when `tool_calls`
  // is present but empty: they treat it as a tool round with no matching tool
  // results. Final answers from a previous turn must omit the field entirely.
  if (!Array.isArray(out.tool_calls) || out.tool_calls.length === 0)
    delete out.tool_calls;
  return out;
}
export function toChatMessages(
  messages: Message[],
  supportsDeveloper = false,
): Json[] {
  if (supportsDeveloper) return messages.map((m) => toChat(m, true));
  // Agent mode policy is appended at planning boundaries. Consolidate it in
  // the system prefix for compatible APIs without a native developer role,
  // preserving user/tool adjacency when a checkpoint is resumed.
  const policy = messages.filter(
    (m) => m.role === "system" || m.role === "developer",
  );
  return [
    ...(policy.length
      ? [{ role: "system", content: policy.map((m) => m.content).join("\n\n") }]
      : []),
    ...messages
      .filter((m) => m.role !== "system" && m.role !== "developer")
      .map((m) => toChat(m)),
  ];
}
export function toResponses(messages: Message[]): {
  instructions: string;
  input: unknown[];
} {
  const instructions = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const input: unknown[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: m.tool_call_id,
        output: m.content || "",
      });
      continue;
    }
    if (m.role === "assistant" && m.providerBlocks?.length) {
      input.push(...m.providerBlocks);
      continue;
    }
    if (m.content || m.images?.length)
      input.push({
        role: m.role,
        content: m.images?.length
          ? [
              { type: "input_text", text: m.content || "" },
              ...m.images.map((url) => ({
                type: "input_image",
                image_url: url,
              })),
            ]
          : m.content,
      });
    for (const tc of m.tool_calls ?? [])
      input.push({
        type: "function_call",
        call_id: tc.id,
        name: tc.function.name,
        arguments: tc.function.arguments,
      });
  }
  return { instructions, input };
}
// Models that accept `role: "system"` inside `messages`. Sonnet 5 and the
// pre-4.8 models return HTTP 400 for it, so they keep every instruction in the
// top-level `system` as before.
export const midConversationSystem = (model: string) =>
  /claude-(opus-5|opus-4-8|fable-5|mythos-5|sonnet-5-[56])/.test(model);
export function toAnthropic(
  messages: Message[],
  midSystem = true,
): {
  system: string;
  messages: { role: string; content: Json[] }[];
} {
  const out: { role: string; content: Json[] }[] = [];
  const push = (role: string, blocks: Json[]) => {
    if (!blocks.length) return;
    const last = out.at(-1);
    if (last?.role === role && role !== "system") last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  const system: string[] = [];
  for (const m of messages) {
    if (m.role === "system" || m.role === "developer") {
      // Only the leading policy is the top-level `system`. A later developer
      // note (review revision, "subagents still active", triage) stays where it
      // was appended: hoisting it rewrote `system` mid-session, which drops the
      // cached prefix and invalidates every earlier thinking block (Opus 5.5 /
      // Fable 5.1 preserved thinking).
      if (midSystem && out.length)
        push("system", [{ type: "text", text: m.content || "" }]);
      else system.push(m.content || "");
      continue;
    }
    if (m.role === "tool") {
      push("user", [
        {
          type: "tool_result",
          tool_use_id: m.tool_call_id,
          content: m.content || "",
        },
      ]);
      continue;
    }
    const blocks: Json[] = [];
    if (m.role === "assistant" && m.providerBlocks?.length) {
      push("assistant", m.providerBlocks as Json[]);
      continue;
    }
    if (m.content) blocks.push({ type: "text", text: m.content });
    for (const url of m.images ?? []) {
      const data = /^data:([^;]+);base64,(.+)$/.exec(url);
      blocks.push({
        type: "image",
        source: data
          ? { type: "base64", media_type: data[1], data: data[2] }
          : { type: "url", url },
      });
    }
    for (const tc of m.tool_calls ?? [])
      blocks.push({
        type: "tool_use",
        id: tc.id,
        name: tc.function.name,
        input: JSON.parse(tc.function.arguments),
      });
    push(m.role, blocks);
  }
  // A mid-conversation system message must follow a user turn and be last or
  // followed by an assistant turn; otherwise keep its text in the user turn.
  const turns: typeof out = [];
  out.forEach((m, i) => {
    const valid =
      m.role !== "system" ||
      (turns.at(-1)?.role === "user" &&
        (out[i + 1]?.role ?? "assistant") === "assistant");
    const role = valid ? m.role : "user";
    const last = turns.at(-1);
    if (last?.role === role && role !== "system")
      last.content.push(...m.content);
    else turns.push({ role, content: [...m.content] });
  });
  return { system: system.join("\n\n"), messages: turns };
}
export type Completion = {
  message: Message;
  usage: Usage;
  incomplete: boolean;
  /** Anthropic `pause_turn`: the server tool loop stopped and can be resumed. */
  paused?: boolean;
  /** Anthropic with progress updates (#224): what the model wrote for the
   *  person watching, its updates and its text in the order they came.
   *  Absent when it wrote nothing, or when updates were not asked for. */
  progress?: string;
  /** Ids of tool calls whose arguments the output limit cut off (#144). They
   *  carry `{}` and must be answered with an error, never run. */
  truncatedToolCalls?: string[];
};
export function normalizeUsage(raw: Json = {}): Usage {
  const cacheRead = Number(
      (raw.prompt_tokens_details as Json)?.cached_tokens ??
        (raw.input_tokens_details as Json)?.cached_tokens ??
        raw.prompt_cache_hit_tokens ??
        raw.cache_read_input_tokens ??
        0,
    ),
    cacheWrite = Number(raw.cache_creation_input_tokens ?? 0),
    byTtl = raw.cache_creation as Json | undefined,
    // Anthropic's `input_tokens` counts only the uncached tail; cache reads and
    // writes are reported beside it. OpenAI-style `prompt_tokens` already
    // includes cached tokens, so only the Anthropic shape is summed here.
    prompt =
      raw.prompt_tokens !== undefined
        ? Number(raw.prompt_tokens)
        : Number(raw.input_tokens ?? 0) +
          (raw.cache_read_input_tokens !== undefined ? cacheRead : 0) +
          cacheWrite,
    completion = Number(raw.completion_tokens ?? raw.output_tokens ?? 0);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: Number(raw.total_tokens ?? prompt + completion),
    cached_tokens: cacheRead,
    cache_write_tokens: cacheWrite,
    ...(byTtl && {
      cache_write_5m_tokens: Number(byTtl.ephemeral_5m_input_tokens ?? 0),
      cache_write_1h_tokens: Number(byTtl.ephemeral_1h_input_tokens ?? 0),
    }),
  };
}
const normalizeCall = (call: Json): ToolCall => {
  const f = (call.function ?? call) as Json;
  return {
    id: String(call.call_id ?? call.id ?? crypto.randomUUID()),
    type: "function",
    function: {
      name: String(f.name),
      arguments:
        typeof f.arguments === "string"
          ? f.arguments
          : JSON.stringify(f.arguments ?? f.input ?? {}),
    },
  };
};
function optionalToolCalls(raw: unknown): ToolCall[] | undefined {
  const calls = (Array.isArray(raw) ? (raw as Json[]) : []).map(normalizeCall);
  // Persist absence, not `[]`, so replay through toChat stays valid.
  return calls.length ? calls : undefined;
}
export function parseCompletion(
  data: Json,
  protocol: "chat" | "responses" | "anthropic",
): Completion {
  if (data.error) throw apiFailure(data.error);
  if (protocol === "responses" && data.status === "failed")
    throw apiFailure(data.error);
  if (
    protocol === "responses" &&
    (!Array.isArray(data.output) ||
      (data.status &&
        !["completed", "incomplete"].includes(String(data.status))))
  )
    throw new ProviderError("transient", true);
  if (protocol === "anthropic" && !Array.isArray(data.content))
    throw new ProviderError("transient", true);
  if (protocol === "responses") {
    const output = (data.output ?? []) as Json[];
    const text = output
      .filter((x) => x.type === "message")
      .flatMap((x) => (x.content as Json[]) ?? [])
      .filter((x) => x.type === "output_text")
      .map((x) => x.text)
      .join("\n");
    return {
      message: {
        role: "assistant",
        content: text,
        tool_calls: optionalToolCalls(
          output.filter((x) => x.type === "function_call"),
        ),
        providerBlocks: output,
      },
      usage: normalizeUsage(data.usage as Json),
      incomplete: data.status === "incomplete",
    };
  }
  if (protocol === "anthropic") {
    // HTTP 200 with stop_reason "refusal" is a classifier decline, not an
    // empty answer. Retrying the same request would decline again.
    if (data.stop_reason === "refusal")
      throw new ProviderError("refusal", false);
    const content = (data.content ?? []) as Json[];
    return {
      message: {
        role: "assistant",
        content: content
          .filter((x) => x.type === "text")
          .map((x) => x.text)
          .join("\n"),
        tool_calls: optionalToolCalls(
          content
            .filter((x) => x.type === "tool_use")
            .map((x) => ({ ...x, arguments: x.input })),
        ),
        providerBlocks: content,
      },
      usage: normalizeUsage(data.usage as Json),
      incomplete: data.stop_reason === "max_tokens",
      paused: data.stop_reason === "pause_turn",
      ...(Array.isArray(data.truncated_tool_use_ids) && {
        truncatedToolCalls: data.truncated_tool_use_ids.map(String),
      }),
    };
  }
  const choice = (data.choices as Json[])?.[0];
  if (!choice?.message) throw new ProviderError("transient", true);
  const m = choice.message as Json;
  return {
    message: {
      role: "assistant",
      content: typeof m.content === "string" ? m.content : null,
      reasoning_content:
        typeof (m.reasoning_content ?? m.reasoning) === "string"
          ? String(m.reasoning_content ?? m.reasoning)
          : undefined,
      tool_calls: optionalToolCalls(m.tool_calls),
    },
    usage: normalizeUsage(data.usage as Json),
    incomplete: choice.finish_reason === "length",
  };
}
/** One key per channel: a child agent's requests stay on the machines that
 *  hold its root's prefix. A digest keeps Discord ids out of provider requests. */
export const promptCacheKey = (channel: string) =>
  new Bun.CryptoHasher("sha256")
    .update(`hibana:${channel}`)
    .digest("hex")
    .slice(0, 32);
/** One completed provider request. It carries counts and sizes only, so it
 *  can be logged without exposing prompts. */
export type RequestRecord = {
  provider: string;
  model: string;
  protocol: "chat" | "responses" | "anthropic";
  channel?: string;
  agent?: string;
  round?: number;
  usage: Usage;
  /** False when the provider sent no usage: the zeros are then unknown, not free. */
  usage_reported: boolean;
  /** Whole call, including reconnect backoff and credential lookup. */
  latency_ms: number;
  prefix?: PrefixReport;
  /** Anthropic API (#177): how many thinking blocks of the history the API
   *  left out of this request because what preceded them had changed
   *  (`input_transformations`), and the reasons it gave. Zero says the check
   *  ran and kept every block; absent, that the response did not say. */
  thinking_dropped?: number;
  thinking_drop_reasons?: string;
  /** The API's diagnosis of the first change, when it sent one. */
  thinking_mismatch?: string;
  /** Anthropic: references of earlier tool search results left out because
   *  this request does not send the tool they name (tool-search.ts
   *  `withDeclaredReferences`). Absent when none was. */
  tool_references_removed?: number;
};
/** Claude Fable 5.2 binds a thinking block to the `system`, `tools` and
 *  `messages` that preceded it, and answers HTTP 400 when the block comes back
 *  after anything else; the same request fails again however often it is
 *  retried. With this beta the API leaves such a block out and answers (#177).
 *  The conversation keeps its settings in place (harness.ts `promptUpdates`),
 *  and this covers what still changes: the tool list, a deploy, a summary, a
 *  trim, a resumed checkpoint and conversations stored before. */
const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";
/** The notes these models write between tool calls (#224). Longer than a
 *  sentence or two, they come as thinking blocks, which are empty unless the
 *  request asks for them; the blocks that hold reasoning stay empty either
 *  way. The models are those of the documentation's table (checked
 *  2026-12-22), so Haiku and unreleased ids are left out.
 *  Source: https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates */
const PROGRESS_UPDATES_BETA = "thinking-display-updates-2026-08-18";
const PROGRESS_UPDATES =
  /^claude-(fable-5(-[12])?|mythos-5-[12]|opus-5-[56]|sonnet-5-[56])(-\d{8})?$/;
/** Only for a response to a request that asked for updates: without that, text
 *  in a thinking block is reasoning. */
const progressText = (content: unknown) =>
  (Array.isArray(content) ? (content as Json[]) : [])
    .map((b) =>
      b.type === "thinking" ? b.thinking : b.type === "text" ? b.text : "",
    )
    .filter((t): t is string => typeof t === "string" && !!t.trim())
    .join("\n");
/** `input_transformations`: one entry per block. Types and reasons the API
 *  adds later are not counted. */
function thinkingDrops(
  raw: unknown,
): { thinking_dropped: number; thinking_drop_reasons?: string } | undefined {
  if (!Array.isArray(raw)) return undefined;
  const dropped = (raw as Json[]).filter((e) => e?.type === "thinking_dropped");
  const reasons = [
    ...new Set(
      dropped
        .map((e) => e.reason)
        .filter(
          (r): r is string => typeof r === "string" && /^[a-z_]{1,64}$/.test(r),
        ),
    ),
  ].sort();
  return {
    thinking_dropped: dropped.length,
    ...(reasons.length && { thinking_drop_reasons: reasons.join(",") }),
  };
}
export type LlmHooks = RequestHooks & {
  onCompletion?: (record: RequestRecord) => void;
};
// Refuseless rejects remote image URLs on /v1/chat/completions with HTTP 400
// ("Remote image URLs are not supported. Send images inline as base64 data:
// URLs"). Inline remote attachment URLs for this provider only (#189).
const REFUSELESS_IMAGE_TYPES = /^image\/(png|jpeg|gif|webp)$/;
// Matches view_image's 8 MiB bound (tools/index.ts); verified up to 3.88 MiB GIF.
const REFUSELESS_IMAGE_BYTES = 8 * 1024 * 1024;
const REFUSELESS_IMAGE_CACHE_MAX_ENTRIES = 16;
const REFUSELESS_IMAGE_CACHE_MAX_CHARS = 32 * 1024 * 1024;

export class LlmClient {
  private audit = new PrefixAudit();
  private inlineImageCache = new Map<string, string>();
  private inlineImageCacheChars = 0;
  constructor(
    private config: Config,
    private fetcher: (
      input: string,
      init?: RequestInit,
    ) => Promise<Response> = fetch,
    private hooks: LlmHooks = {},
    private imageDownloader: (
      url: string,
      signal?: AbortSignal,
      limit?: number,
    ) => Promise<Response> = downloadPublic,
  ) {}
  private cacheInlineImage(url: string, dataUrl: string) {
    if (dataUrl.length > REFUSELESS_IMAGE_CACHE_MAX_CHARS) return;
    const prev = this.inlineImageCache.get(url);
    if (prev !== undefined) {
      this.inlineImageCacheChars -= prev.length;
      this.inlineImageCache.delete(url);
    }
    while (
      this.inlineImageCache.size >= REFUSELESS_IMAGE_CACHE_MAX_ENTRIES ||
      this.inlineImageCacheChars + dataUrl.length >
        REFUSELESS_IMAGE_CACHE_MAX_CHARS
    ) {
      const oldest = this.inlineImageCache.keys().next().value;
      if (oldest === undefined) break;
      this.inlineImageCacheChars -= this.inlineImageCache.get(oldest)!.length;
      this.inlineImageCache.delete(oldest);
    }
    this.inlineImageCache.set(url, dataUrl);
    this.inlineImageCacheChars += dataUrl.length;
  }
  private async inlineImageUrl(
    url: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (url.startsWith("data:")) return url;
    const cached = this.inlineImageCache.get(url);
    if (cached !== undefined) {
      // Refresh insertion order so active turn images stay warm across rounds.
      this.inlineImageCache.delete(url);
      this.inlineImageCache.set(url, cached);
      return cached;
    }
    try {
      const response = await this.imageDownloader(
        url,
        signal,
        REFUSELESS_IMAGE_BYTES,
      );
      const rawType =
        response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() ?? "";
      const type = rawType === "image/jpg" ? "image/jpeg" : rawType;
      if (!response.ok || !REFUSELESS_IMAGE_TYPES.test(type)) {
        await response.body?.cancel();
        return undefined;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > REFUSELESS_IMAGE_BYTES)
        return undefined;
      const dataUrl = `data:${type};base64,${bytes.toString("base64")}`;
      this.cacheInlineImage(url, dataUrl);
      return dataUrl;
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
  }
  private async inlineRemoteImages(
    messages: Message[],
    signal?: AbortSignal,
  ): Promise<Message[]> {
    if (!messages.some((m) => m.images?.some((u) => !u.startsWith("data:"))))
      return messages;
    const out: Message[] = [];
    for (const m of messages) {
      if (!m.images?.some((u) => !u.startsWith("data:"))) {
        out.push(m);
        continue;
      }
      const images: string[] = [];
      let skipped = 0;
      for (const url of m.images) {
        const inlined = await this.inlineImageUrl(url, signal);
        if (inlined) images.push(inlined);
        else skipped++;
      }
      const note = skipped
        ? `[${skipped} attached image${skipped === 1 ? "" : "s"} could not be shown to you: larger than ${Math.floor(REFUSELESS_IMAGE_BYTES / (1024 * 1024))} MB, not png/jpeg/gif/webp, or no longer downloadable. Save the attachment into the workspace to work on it.]`
        : "";
      out.push({
        ...m,
        content: note
          ? [m.content, note].filter(Boolean).join("\n")
          : m.content,
        images: images.length ? images : undefined,
      });
    }
    return out;
  }
  async complete(
    selection: Selection,
    messages: Message[],
    tools: ToolDef[],
    options: {
      serviceTier?: ServiceTier;
      temperature?: number;
      nativeSearch?: boolean;
      signal?: AbortSignal;
      /** Internal: how many `pause_turn` resumes this call already made. */
      resumes?: number;
      onRetry?: (notice: RetryNotice) => Promise<void> | void;
      trace?: RequestTrace;
      /** `false` sends no cache breakpoints: for a one-off request whose
       *  prefix no later request repeats, a cache write is never read (#109). */
      cache?: boolean;
    } = {},
  ): Promise<Completion> {
    selection = concreteSelection(selection);
    const isChatgpt = selection.provider === "chatgpt";
    // This provider only uses registered master credentials. Never reuse an
    // environment API key or a configurable endpoint for ChatGPT OAuth tokens.
    const endpoint = isChatgpt
      ? {
          baseUrl: "https://chatgpt.com/backend-api/codex",
          apiKey: "master-account",
        }
      : this.config.endpoints[selection.provider];
    if (!endpoint?.apiKey)
      throw new Error(`Missing API key for ${selection.provider}`);
    const protocol = protocolFor(selection, options.nativeSearch);
    const stored =
      selection.effort ??
      recommendedEffort(selection.model, selection.provider);
    // Auto routing forbids max, also for a child that inherited the route and
    // was given max by a subagent effort policy.
    const effort = wireEffort(
      selection.model,
      selection.routed ? routedEffort(stored) : stored,
    );
    let max = outputBudget(selection.model, effort, this.config.maxTokens);
    const temperature = selection.model.startsWith("stealth/ox-alpha")
      ? Math.round(
          Math.min(1, options.temperature ?? this.config.temperature) * 100,
        ) / 100
      : (options.temperature ?? this.config.temperature);
    let body: Json;
    let path: string;
    let referencesRemoved = 0;
    let updates = false;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${endpoint.apiKey}`,
    };
    if (protocol === "responses") {
      path = "/responses";
      body = {
        model: selection.model,
        ...toResponses(messages),
        store: false,
        stream: true,
        max_output_tokens: max,
        tools: tools.map((t) => ({
          ...t.function,
          type: "function",
          strict: false,
        })),
      };
      if (tools.length) body.parallel_tool_calls = true;
      if (effort) body.reasoning = { effort };
      if (options.nativeSearch)
        (body.tools as unknown[]).push({ type: "web_search" });
      if (selection.provider === "openai")
        body.include = ["reasoning.encrypted_content"];
      if (isChatgpt) {
        // Codex's subscription endpoint rejects max_output_tokens and needs
        // encrypted reasoning returned for subsequent tool rounds.
        delete body.max_output_tokens;
        body.include = ["reasoning.encrypted_content"];
      }
      // Without a key OpenAI routes by the first tokens only, which every
      // Hibana conversation shares, so consecutive requests of one channel can
      // land on machines that never saw its prefix. Other Responses-compatible
      // gateways may reject the field.
      if (options.trace && (isChatgpt || selection.provider === "openai"))
        body.prompt_cache_key = promptCacheKey(options.trace.channel);
    } else if (protocol === "anthropic") {
      path = "/messages";
      const { system: leading, messages: turns } = toAnthropic(
        messages,
        midConversationSystem(selection.model),
      );
      const declared: Json[] = tools.map((t) => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
      }));
      // Rarely used tools load on demand (#126). The note goes at the end of
      // the leading system text, which stays the same while the tool set does.
      const search = toolSearchFor(selection)
        ? deferTools(declared)
        : { tools: declared, note: undefined };
      const system = [leading, search.note].filter(Boolean).join("\n\n");
      body = {
        model: selection.model,
        // Explicit 1h breakpoint on the stable tools + system prefix, so it
        // survives history trimming that moves the rolling breakpoint below,
        // and the pauses between turns and channels that share it.
        ...(system && {
          system: [
            {
              type: "text",
              text: system,
              ...(options.cache !== false && {
                cache_control: { type: "ephemeral", ttl: "1h" },
              }),
            },
          ],
        }),
        messages: turns,
        max_tokens: max,
        stream: true,
        tools: search.tools,
      };
      headers["anthropic-version"] = "2023-06-01";
      headers["x-api-key"] = endpoint.apiKey;
      // Anthropic's own API reads a Bearer token as OAuth; the gateway behind
      // Claude Max accepts either header.
      if (selection.provider === "anthropic") delete headers.Authorization;
      if (options.nativeSearch && selection.provider === "anthropic")
        (body.tools as Json[]).push(
          ...anthropicWebTools(
            selection.model,
            new Set(tools.map((t) => t.function.name)),
          ),
        );
      // A search result of an earlier turn may name a tool this request does
      // not send, such as an administrator's tool on another member's turn:
      // Anthropic rejects the whole request for it (tool-search.ts).
      const referenced = withDeclaredReferences(
        turns,
        new Set((body.tools as Json[]).map((t) => String(t.name))),
      );
      body.messages = referenced.turns;
      referencesRemoved = referenced.removed;
      // Claude Max serves only 4.7+ models, which reject `budget_tokens` and
      // sampling parameters; adaptive thinking plus effort is the only shape.
      if (effort === "none") body.thinking = { type: "disabled" };
      else {
        body.thinking = { type: "adaptive" };
        if (effort) body.output_config = { effort };
        // Anthropic's own API only: the gateway behind Claude Max has not
        // been checked for the header or the field. `disabled` rejects it.
        if (selection.provider === "anthropic") {
          updates = PROGRESS_UPDATES.test(selection.model);
          headers["anthropic-beta"] = [
            THINKING_BINDING_BETA,
            ...(updates ? [PROGRESS_UPDATES_BETA] : []),
          ].join(",");
          Object.assign(body.thinking as Json, {
            block_binding: { prefix_mismatch_behavior: "drop_block" },
            ...(updates && { display: "updates" }),
          });
        }
      }
      // Top-level automatic caching moves a second breakpoint to the last
      // cacheable block each request, so tool loops reuse the previous prefix.
      // Five minutes, the default TTL: the next request of a tool loop or a
      // quick reply starts within it, and a five-minute write costs 1.25x
      // input against 2x for an hour. The one-hour system breakpoint above
      // must stay before it; a longer TTL may not follow a shorter one (#109).
      if (options.cache !== false) body.cache_control = { type: "ephemeral" };
    } else {
      path = "/chat/completions";
      const chatMessages =
        selection.provider === "refuseless"
          ? await this.inlineRemoteImages(messages, options.signal)
          : messages;
      body = {
        model: selection.model,
        messages: toChatMessages(chatMessages, /^gpt-/.test(selection.model)),
        max_tokens: max,
        // Claude 5-series models reject sampling parameters with HTTP 400.
        ...(!claude5(selection.model) && { temperature }),
        stream: true,
      };
      if (selection.provider !== "custom")
        body.stream_options = { include_usage: true };
      if (tools.length) {
        body.tools = tools;
        body.parallel_tool_calls = true;
      }
      if (effort && claude5(selection.model)) {
        // The Kiro gateway maps `reasoning_effort` to a fixed thinking budget,
        // which every Claude 5-series model rejects with HTTP 400. It forwards
        // Anthropic's adaptive fields unchanged (verified against claude-opus-5-5).
        body.thinking = { type: effort === "none" ? "disabled" : "adaptive" };
        if (effort !== "none") body.output_config = { effort };
      } else if (effort && selection.provider === "refuseless") {
        // Refuseless takes `reasoning_effort` off (or none) / low / high / max
        // and answers 400 to anything else; `wireEffort` already turned medium
        // into high and xhigh into max. Its GLM and Kimi models cannot turn
        // reasoning off (400 as well), so none runs them at low, the cheapest
        // they take; DeepSeek and Qwen can.
        // No `thinking` field: the effort alone sets the reasoning there.
        body.reasoning_effort =
          effort === "none" && !/deepseek|qwen/.test(selection.model)
            ? "low"
            : effort;
      } else if (effort) {
        if (effort !== "none" || /^gpt-/.test(selection.model))
          body.reasoning_effort = effort;
        if (
          /deepseek|grok/.test(selection.model) ||
          ["codex_plus", "codex_pro"].includes(selection.provider)
        )
          body.thinking = { type: effort === "none" ? "disabled" : "enabled" };
      }
      if (options.nativeSearch) body.tools = [...tools, { type: "web_search" }];
    }
    // Other compatible providers can reject OpenAI-specific scheduling fields.
    // Omit auto to preserve existing endpoint/project defaults. Never silently
    // retry a requested tier as a different one: that can change billing.
    if (
      options.serviceTier &&
      options.serviceTier !== "auto" &&
      ["openai", "codex_plus", "codex_pro", "chatgpt"].includes(
        selection.provider,
      )
    ) {
      body.service_tier = options.serviceTier;
    }
    const started = Date.now();
    const audit =
      this.hooks.onCompletion && options.trace
        ? this.audit.observe(options.trace, body)
        : undefined;
    let usageReported = false;
    let drops: ReturnType<typeof thinkingDrops>;
    let mismatch: string | undefined;
    let completion: Completion;
    try {
      completion = await requestCompletion({
        fetch: async (signal) => {
          const requestHeaders = { ...headers };
          if (isChatgpt) {
            if (!this.config.webApiUrl || !this.config.internalToken)
              throw new Error("ChatGPT requires the settings API");
            const auth = await this.fetcher(
              this.config.webApiUrl + "/internal/chatgpt/credential",
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${this.config.internalToken}`,
                },
                signal,
                redirect: "error",
              },
            );
            if (!auth.ok)
              throw new Error(
                `ChatGPT master account unavailable (HTTP ${auth.status})`,
              );
            const credential = (await auth.json()) as {
              access_token: string;
              account_id: string;
            };
            if (!credential.access_token || !credential.account_id)
              throw new Error("Invalid ChatGPT credentials");
            requestHeaders.Authorization = `Bearer ${credential.access_token}`;
            requestHeaders["ChatGPT-Account-ID"] = credential.account_id;
            requestHeaders.originator = "codex_cli_rs";
          }
          const response = await this.fetcher(endpoint.baseUrl + path, {
            method: "POST",
            headers: requestHeaders,
            body: JSON.stringify(body),
            signal,
            redirect: "error",
          });
          if (response.ok) audit?.commit();
          if (protocol === "anthropic")
            mismatch = thinkingMismatch(response.headers);
          // The subscription endpoint may omit Content-Type despite returning
          // SSE. We explicitly requested streaming; preserve error envelopes.
          if (
            isChatgpt &&
            response.ok &&
            !response.headers.get("content-type")
          ) {
            const headers = new Headers(response.headers);
            headers.set("content-type", "text/event-stream");
            return new Response(response.body, {
              status: response.status,
              headers,
            });
          }
          return response;
        },
        read: async (response, signal, activity) => {
          const data = await readCompletion(
            response,
            protocol,
            signal,
            activity,
          );
          usageReported = Object.keys((data.usage ?? {}) as Json).length > 0;
          if (protocol === "anthropic")
            drops = thinkingDrops(data.input_transformations);
          const parsed = parseCompletion(data, protocol);
          const progress = updates && progressText(data.content);
          return progress ? { ...parsed, progress } : parsed;
        },
        signal: options.signal,
        requestRetries: this.config.llmRequestRetries,
        streamRetries: this.config.llmStreamRetries,
        idleMs: this.config.llmStreamIdleMs,
        hooks: {
          ...this.hooks,
          onRetry: (notice) =>
            this.hooks.onRetry?.({
              ...notice,
              provider: selection.provider,
              model: selection.model,
            }),
        },
        onRetry: options.onRetry,
      });
      try {
        this.hooks.onCompletion?.({
          provider: selection.provider,
          model: selection.model,
          protocol,
          channel: options.trace?.channel,
          agent: options.trace?.agent,
          round: options.trace?.round,
          usage: completion.usage,
          usage_reported: usageReported,
          latency_ms: Date.now() - started,
          prefix: audit?.report,
          ...drops,
          ...(mismatch && { thinking_mismatch: mismatch }),
          ...(referencesRemoved && {
            tool_references_removed: referencesRemoved,
          }),
        });
      } catch {
        // Measurement must never discard a completion the provider already billed.
      }
    } catch (error) {
      if (error instanceof ProviderError) {
        error.diagnostics = {
          ...error.diagnostics,
          provider: selection.provider,
          model: selection.model,
        };
        error.message = `LLM ${selection.provider}: ${error.message}`;
      }
      throw error;
    }
    if (completion.paused && (options.resumes ?? 0) < MAX_PAUSE_RESUMES) {
      // Resend with the paused assistant blocks last; the API sees the
      // trailing server tool use and continues the same turn.
      const next = await this.complete(
        selection,
        [...messages, completion.message],
        tools,
        {
          ...options,
          resumes: (options.resumes ?? 0) + 1,
        },
      );
      const usage = { ...completion.usage };
      addUsage(usage, next.usage);
      const progress = [completion.progress, next.progress]
        .filter(Boolean)
        .join("\n");
      return {
        ...next,
        usage,
        ...(progress && { progress }),
        message: {
          ...next.message,
          content: [completion.message.content, next.message.content]
            .filter(Boolean)
            .join("\n"),
          providerBlocks: [
            ...(completion.message.providerBlocks ?? []),
            ...(next.message.providerBlocks ?? []),
          ],
        },
      };
    }
    return completion;
  }
}

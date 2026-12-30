/**
 * Shared model catalogs.
 * Imported by both the bot and settings API.
 * `model` is the wire id, `name` the model's display name, and `label` the
 * account and that name, which tells presets of one model apart.
 */
export const MODEL_PRESETS = [
  {
    id: "ds-deepseek-flash",
    provider: "deepseek",
    model: "deepseek-flash",
    name: "DeepSeek V4.1 Flash",
    label: "DeepSeek official / DeepSeek V4.1 Flash",
  },
  {
    id: "grok-4.5",
    provider: "grok_free",
    model: "grok-4.5",
    name: "Grok 4.5",
    label: "Grok Free / Grok 4.5",
  },
  {
    id: "grok-4.5-heavy",
    provider: "grok_heavy",
    model: "grok-4.5",
    name: "Grok 4.5",
    label: "Grok Heavy / Grok 4.5",
  },
  {
    id: "grok-4.6",
    provider: "grok_free",
    model: "grok-4.6",
    name: "Grok 4.6",
    label: "Grok Free / Grok 4.6",
  },
  {
    id: "grok-4.6-heavy",
    provider: "grok_heavy",
    model: "grok-4.6",
    name: "Grok 4.6",
    label: "Grok Heavy / Grok 4.6",
  },
  // Unreleased SKU. Catalog id is wired so flipping `published` on the
  // admin screen is enough at launch — no code deploy. Default unpublished.
  {
    id: "grok-4.7-heavy",
    provider: "grok_heavy",
    model: "grok-4.7",
    name: "Grok 4.7",
    label: "Grok Heavy / Grok 4.7",
    published: false,
  },
  // Anthropic's own API (`ANTHROPIC_API_KEY`), billed per token. A Premium /
  // Moderator / Administrator picks it; every member of a server then uses
  // the server's pick, as with any preset (decision records: #35, #208).
  {
    id: "anthropic-auto",
    provider: "anthropic",
    model: "auto",
    name: "Auto (Jev)",
    label: "Anthropic / Auto (Jev)",
    min_role: "premium",
  },
  {
    id: "anthropic-haiku-5-5",
    provider: "anthropic",
    model: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    label: "Anthropic / Claude Haiku 5.5",
    min_role: "premium",
  },
  {
    id: "anthropic-sonnet-5-5",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    label: "Anthropic / Claude Sonnet 5.5",
    min_role: "premium",
  },
  {
    id: "anthropic-sonnet-5-6",
    provider: "anthropic",
    model: "claude-sonnet-5-6",
    name: "Claude Sonnet 5.6",
    label: "Anthropic / Claude Sonnet 5.6",
    min_role: "premium",
  },
  {
    id: "anthropic-opus-5-5",
    provider: "anthropic",
    model: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    label: "Anthropic / Claude Opus 5.5",
    min_role: "premium",
  },
  {
    id: "anthropic-fable-5-2",
    provider: "anthropic",
    model: "claude-fable-5-2",
    name: "Claude Fable 5.2",
    label: "Anthropic / Claude Fable 5.2",
    min_role: "premium",
  },
  // Wired ahead of launch (#79) and released by Anthropic on 2026-12-21 under
  // this id. The catalog default stays unpublished; the admin screen's setting
  // decides.
  {
    id: "anthropic-opus-5-6",
    provider: "anthropic",
    model: "claude-opus-5-6",
    name: "Claude Opus 5.6",
    label: "Anthropic / Claude Opus 5.6",
    min_role: "premium",
    published: false,
  },
  // Unreleased SKU (#79). The wire id follows Anthropic's naming and is not
  // confirmed. Unpublished, so flipping `published` on the admin screen is
  // enough at launch if the id holds. `ANTHROPIC_PRICES` has no row for it, so
  // its requests are counted as unpriced until a price is added by hand.
  {
    id: "anthropic-fable-5-5",
    provider: "anthropic",
    model: "claude-fable-5-5",
    name: "Claude Fable 5.5",
    label: "Anthropic / Claude Fable 5.5",
    min_role: "premium",
    published: false,
  },
  // Anthropic Workspace (`ANTHROPIC_WORKSPACE_API_KEY`, decision record: #76):
  // the models `anthropic` has, as Claude Managed Agents sessions, whose files and
  // commands live in Anthropic's cloud container instead of the bot's sandbox.
  // Unpublished until the owner has set the key and publishes them on the
  // admin screen. Haiku comes first because `PROVIDER=anthropic_workspace`
  // seeds a provider's first preset. There is no auto preset: Jev's routing
  // stays on `anthropic` (#35).
  {
    id: "anthropic-workspace-haiku-5-5",
    provider: "anthropic_workspace",
    model: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    label: "Anthropic Workspace / Claude Haiku 5.5",
    min_role: "premium",
    published: false,
  },
  {
    id: "anthropic-workspace-sonnet-5-5",
    provider: "anthropic_workspace",
    model: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    label: "Anthropic Workspace / Claude Sonnet 5.5",
    min_role: "premium",
    published: false,
  },
  {
    id: "anthropic-workspace-sonnet-5-6",
    provider: "anthropic_workspace",
    model: "claude-sonnet-5-6",
    name: "Claude Sonnet 5.6",
    label: "Anthropic Workspace / Claude Sonnet 5.6",
    min_role: "premium",
    published: false,
  },
  {
    id: "anthropic-workspace-opus-5-5",
    provider: "anthropic_workspace",
    model: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    label: "Anthropic Workspace / Claude Opus 5.5",
    min_role: "premium",
    published: false,
  },
  // The same models as `anthropic-opus-5-6` (released) and
  // `anthropic-fable-5-5` (unreleased, unconfirmed wire id) above (#79). They
  // run without delegation: Ultra stays Haiku 5.5 only.
  {
    id: "anthropic-workspace-opus-5-6",
    provider: "anthropic_workspace",
    model: "claude-opus-5-6",
    name: "Claude Opus 5.6",
    label: "Anthropic Workspace / Claude Opus 5.6",
    min_role: "premium",
    published: false,
  },
  {
    id: "anthropic-workspace-fable-5-5",
    provider: "anthropic_workspace",
    model: "claude-fable-5-5",
    name: "Claude Fable 5.5",
    label: "Anthropic Workspace / Claude Fable 5.5",
    min_role: "premium",
    published: false,
  },
  {
    id: "gemini-3.7-flash",
    provider: "codex_gemini",
    model: "gemini-3.7-flash",
    name: "Gemini 3.7 Flash",
    label: "Gemini / Gemini 3.7 Flash",
  },
  // Official wire id is `gemini-3.8-flash` (no bare `gemini-3.8` SKU).
  // Default unpublished; leftover dashboard PATCHes alias via PRESET_ALIASES.
  {
    id: "gemini-3.8-flash",
    provider: "codex_gemini",
    model: "gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    label: "Gemini / Gemini 3.8 Flash",
    published: false,
  },
  // The released Gemini 4 family. Ids and names are Google's
  // (https://ai.google.dev/gemini-api/docs/models, read 2026-12-30); Helium's
  // id has no "4". Unpublished until the gateway is known to serve them.
  {
    id: "gemini-4-carbon",
    provider: "codex_gemini",
    model: "gemini-4-carbon",
    name: "Gemini Carbon",
    label: "Gemini / Gemini Carbon",
    published: false,
  },
  {
    id: "gemini-4-neon",
    provider: "codex_gemini",
    model: "gemini-4-neon",
    name: "Gemini Neon",
    label: "Gemini / Gemini Neon",
    published: false,
  },
  {
    id: "gemini-helium",
    provider: "codex_gemini",
    model: "gemini-helium",
    name: "Gemini Helium",
    label: "Gemini / Gemini Helium",
    published: false,
  },
  {
    id: "gemini-4-hydrogen",
    provider: "codex_gemini",
    model: "gemini-4-hydrogen",
    name: "Gemini Hydrogen",
    label: "Gemini / Gemini Hydrogen",
    published: false,
  },
  // GPT-5.6 Sol / Luna are retired. Sol now points at GPT-6.1 Sol and Luna at
  // GPT-6 Luna. The old `plus-6-*` / `pro-6-*` / `chatgpt-6-*` ids alias here
  // so a saved preset still resolves. Reads rewrite `gpt-5.6-sol` /
  // `gpt-6-sol` / `gpt-5.6-luna` on Codex Plus, Codex Pro, and ChatGPT.
  {
    id: "sol",
    provider: "codex_plus",
    model: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    label: "Codex Plus / GPT-6.1 Sol",
  },
  {
    id: "plus-luna",
    provider: "codex_plus",
    model: "gpt-6-luna",
    name: "GPT-6 Luna",
    label: "Codex Plus / GPT-6 Luna",
  },
  // GPT-6.1 Terra (2026-10-26, #132): the mid-tier between Luna and Sol, on
  // all three GPT accounts. Listed after Luna so no provider's first preset,
  // and so no default model, changes.
  {
    id: "plus-terra",
    provider: "codex_plus",
    model: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    label: "Codex Plus / GPT-6.1 Terra",
  },
  // GPT-6.3 Astra (2026-12-11, #206): the flagship, on all three GPT accounts. The
  // `*-astra` ids were wired unpublished for an unreleased `gpt-6-astra`; they
  // now point at `gpt-6.3-astra`, and reads rewrite the old wire id. Listed
  // after Terra so no provider's first preset, and so no default model, changes.
  {
    id: "plus-astra",
    provider: "codex_plus",
    model: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    label: "Codex Plus / GPT-6.3 Astra",
  },
  // Codex Pro: the same GPT models as Codex Plus on a second account
  // (own key / quota), so the id has to say which one a turn is billed to.
  {
    id: "pro-sol",
    provider: "codex_pro",
    model: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    label: "Codex Pro / GPT-6.1 Sol",
  },
  {
    id: "pro-luna",
    provider: "codex_pro",
    model: "gpt-6-luna",
    name: "GPT-6 Luna",
    label: "Codex Pro / GPT-6 Luna",
  },
  {
    id: "pro-terra",
    provider: "codex_pro",
    model: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    label: "Codex Pro / GPT-6.1 Terra",
  },
  {
    id: "pro-astra",
    provider: "codex_pro",
    model: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    label: "Codex Pro / GPT-6.3 Astra",
  },
  // Match Codex Pro's model and publication defaults, with independent
  // credentials. Public models are usable by Free users after staff login.
  {
    id: "chatgpt-sol",
    provider: "chatgpt",
    model: "gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    label: "ChatGPT / GPT-6.1 Sol",
  },
  {
    id: "chatgpt-luna",
    provider: "chatgpt",
    model: "gpt-6-luna",
    name: "GPT-6 Luna",
    label: "ChatGPT / GPT-6 Luna",
  },
  {
    id: "chatgpt-terra",
    provider: "chatgpt",
    model: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    label: "ChatGPT / GPT-6.1 Terra",
  },
  {
    id: "chatgpt-astra",
    provider: "chatgpt",
    model: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    label: "ChatGPT / GPT-6.3 Astra",
  },
  // Refuseless (`REFUSELESS_API_KEY`), an OpenAI-compatible Chat Completions
  // endpoint. The wire ids are the ones its `GET /v1/models` listed on
  // 2026-10-23 (the Abliterated Fast one on 2026-11-24; GLM 5.4, Kimi and Qwen
  // on 2026-12-27). Its `reasoning_effort` takes only off (none) / low / high /
  // max, and the GLM and Kimi models cannot turn reasoning off: `llm.ts` maps
  // the stored effort onto that set.
  {
    id: "refuseless-glm-5.3",
    provider: "refuseless",
    model: "glm-5.3-abliterated",
    name: "GLM 5.3 Abliterated",
    label: "Refuseless / GLM 5.3 Abliterated",
  },
  {
    id: "refuseless-glm-5.3-flash",
    provider: "refuseless",
    model: "glm-5.3-flash-abliterated",
    name: "GLM 5.3 Flash Abliterated",
    label: "Refuseless / GLM 5.3 Flash Abliterated",
  },
  {
    id: "refuseless-deepseek-v4.1-flash",
    provider: "refuseless",
    model: "deepseek-v4.1-flash-abliterated",
    name: "DeepSeek V4.1 Flash Abliterated",
    label: "Refuseless / DeepSeek V4.1 Flash Abliterated",
  },
  {
    id: "refuseless-deepseek-v4.1-flash-fast",
    provider: "refuseless",
    model: "deepseek-v4.1-flash-abliterated-fast",
    name: "DeepSeek V4.1 Flash Abliterated Fast",
    label: "Refuseless / DeepSeek V4.1 Flash Abliterated Fast",
  },
  {
    id: "refuseless-glm-5.4",
    provider: "refuseless",
    model: "glm-5.4-abliterated",
    name: "GLM 5.4 Abliterated",
    label: "Refuseless / GLM 5.4 Abliterated",
  },
  {
    id: "refuseless-kimi-k3.1-pro",
    provider: "refuseless",
    model: "kimi-k3.1-pro-abliterated",
    name: "Kimi K3.1 Pro Abliterated",
    label: "Refuseless / Kimi K3.1 Pro Abliterated",
  },
  {
    id: "refuseless-qwen4-35b",
    provider: "refuseless",
    model: "qwen4-35b-abliterated",
    name: "Qwen4 35B Abliterated",
    label: "Refuseless / Qwen4 35B Abliterated",
  },
] as const;

/** The display name of a model ("claude-opus-5-5" → "Claude Opus 5.5"), for
 *  screens and notices. A model this catalog does not have under that provider
 *  (custom endpoints, OpenRouter, retired ids) is shown as its wire id. Without
 *  a provider, any preset of the model names it. */
export function modelName(selection: {
  provider?: string | null;
  model: string;
}): string {
  return (
    MODEL_PRESETS.find(
      (p) =>
        p.model === selection.model &&
        (!selection.provider || p.provider === selection.provider),
    )?.name ?? selection.model
  );
}

/** Retired DeepSeek preset ids → current catalog id. Dashboard PATCH + leftover rows. */
export const PRESET_ALIASES: Record<string, string> = {
  "ds-v4-flash": "ds-deepseek-flash",
  "ds-v4-pro": "ds-deepseek-flash",
  "ds-v4.1-flash": "ds-deepseek-flash",
  "ds-flash": "ds-deepseek-flash",
  "ds-pro": "ds-deepseek-flash",
  "gemini-3.8": "gemini-3.8-flash",
  // Separate ids only existed so GPT-6 could sit beside GPT-5.6.
  "plus-6-sol": "sol",
  "plus-6-luna": "plus-luna",
  "pro-6-sol": "pro-sol",
  "pro-6-luna": "pro-luna",
  "chatgpt-6-sol": "chatgpt-sol",
  "chatgpt-6-luna": "chatgpt-luna",
};

export function canonicalPresetId(raw: string): string {
  return PRESET_ALIASES[raw] ?? raw;
}

/** Retired wire ids on the accounts that shipped them. Custom and OpenRouter
 *  keep a literal model string — those endpoints are not this catalog. */
const MODEL_WIRE_ALIASES: Record<
  string,
  { model: string; providers: readonly string[] }
> = {
  "gpt-5.6-sol": {
    model: "gpt-6.1-sol",
    providers: ["codex_plus", "codex_pro", "chatgpt"],
  },
  "gpt-6-sol": {
    model: "gpt-6.1-sol",
    providers: ["codex_plus", "codex_pro", "chatgpt"],
  },
  "gpt-5.6-luna": {
    model: "gpt-6-luna",
    providers: ["codex_plus", "codex_pro", "chatgpt"],
  },
  "gpt-6-astra": {
    model: "gpt-6.3-astra",
    providers: ["codex_plus", "codex_pro", "chatgpt"],
  },
};

export function canonicalModel(provider: string, model: string): string {
  const alias = MODEL_WIRE_ALIASES[model];
  return alias && alias.providers.includes(provider) ? alias.model : model;
}

/** Providers and models removed from the catalog. A selection saved with one
 *  is read as none, so the default (or the server's choice) applies. */
const RETIRED_PROVIDERS: readonly string[] = [
  "codex_sale",
  "opencode_go",
  "claude_kiro",
  "claude_max",
];
const RETIRED_MODELS: Record<string, readonly string[]> = {
  codex_gemini: ["gemini-4-pro", "gemini-4-flash"],
};

export function isRetiredSelection(selection: {
  provider: string;
  model: string;
}): boolean {
  return (
    RETIRED_PROVIDERS.includes(selection.provider) ||
    (RETIRED_MODELS[selection.provider]?.includes(selection.model) ?? false)
  );
}

/** Not a wire id: Jev picks one of `AUTO_ROUTE_LEVELS` for the conversation. */
export const AUTO_ROUTE_PROVIDER = "anthropic";
export const AUTO_ROUTE_MODEL = "auto";

/** Easiest to hardest (#35). `max` never appears. Since 2026-10-10 the
 *  difficulty alone never picks Sonnet: the middle of the scale runs on Haiku
 *  and the two top levels on Opus. */
export const AUTO_ROUTE_LEVELS = [
  { model: "claude-haiku-5-5", effort: "medium" },
  { model: "claude-haiku-5-5", effort: "high" },
  { model: "claude-haiku-5-5", effort: "xhigh" },
  { model: "claude-opus-5-5", effort: "medium" },
  { model: "claude-opus-5-5", effort: "high" },
] as const;

/** Reached only when the message asks for the model by name (#35). `level` is
 *  the difficulty each one stands for when the nearest effort is picked. */
export const AUTO_ROUTE_REQUEST_ONLY = [
  { model: "claude-sonnet-5-5", effort: "medium", level: 2 },
  { model: "claude-sonnet-5-5", effort: "high", level: 3 },
] as const;

/** Used whenever Jev cannot classify the request. */
export const AUTO_ROUTE_FALLBACK = {
  model: "claude-haiku-5-5",
  effort: "high",
} as const;

/** Anthropic turns, auto included, run without subagents (#35). */
export function subagentsUnsupported(provider: string | undefined): boolean {
  return provider === AUTO_ROUTE_PROVIDER;
}

/** Anthropic Workspace (#76): a turn is a Claude Managed Agents session in
 *  Anthropic's cloud container. None of Hibana's own delegation (the Workflow
 *  tool, the collaboration tools) is offered there. */
export const WORKSPACE_PROVIDER = "anthropic_workspace";
/** The one Workspace model a stored Ultra applies to ("Haiku Ultra"): its
 *  session runs with Managed Agents' dynamic workflows enabled. */
export const WORKSPACE_ULTRA_MODEL = "claude-haiku-5-5";

/** Whether a stored Ultra takes effect as Ultra for this provider and model.
 *  On Workspace only Haiku 5.5 does, and every other mode runs without
 *  delegation. An `anthropic` turn runs without subagents (#35), so nothing
 *  does there. The dashboard and the bot's `resolve` both ask this, through
 *  `effectiveSubagentMode`. */
export function ultraSupported(selection: {
  provider: string;
  model: string;
}): boolean {
  return selection.provider === WORKSPACE_PROVIDER
    ? selection.model === WORKSPACE_ULTRA_MODEL
    : !subagentsUnsupported(selection.provider);
}

export function isAutoRoute(selection: {
  provider: string;
  model: string;
}): boolean {
  return (
    selection.provider === AUTO_ROUTE_PROVIDER &&
    selection.model === AUTO_ROUTE_MODEL
  );
}

export const REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
// Accept the old wire/settings alias on reads and writes during migration,
// but new pickers use a separate Ultra mode control.
export const EFFORTS = [...REASONING_EFFORTS, "ultra"] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

/** The efforts a model tells apart, by its wire id; the first match wins. The
 *  pickers offer these, `clampEffort` maps any other stored value onto them,
 *  and the recommended effort is the one medium maps to. `none` is here only
 *  where thinking can be switched off, or nearly off (`minimal`). Sources, read
 *  2026-12-30:
 *  - Claude: https://platform.claude.com/docs/en/build-with-claude/effort
 *  - GPT: the model pages under https://developers.openai.com/api/docs/models
 *  - Gemini: https://ai.google.dev/gemini-api/docs/thinking
 *  - Grok: https://docs.x.ai/docs/guides/reasoning
 *  - DeepSeek: https://api-docs.deepseek.com/guides/thinking_mode
 *  - Refuseless: its `GET /v1/models` and requests (#231) */
const MODEL_EFFORTS: readonly (readonly [
  RegExp,
  readonly ReasoningEffort[],
])[] = [
  [/gemini-helium/, ["none", "low", "medium", "high", "xhigh"]],
  [/gemini-4-(neon|hydrogen)/, ["low", "medium", "high", "xhigh"]],
  [/gemini/, ["low", "medium", "high"]],
  [/grok-4\.5/, ["low", "medium", "high"]],
  [/grok-4\.[67]/, ["low", "medium", "high", "xhigh"]],
  [/grok/, ["none", "low", "medium", "high", "max"]],
  [/muse-spark/, ["none", "low", "medium", "high", "xhigh"]],
  [/^stealth\/.*ox-alpha/, REASONING_EFFORTS],
  // Thinking is always on (see `adaptiveOnlyClaude` in apps/bot/src/llm.ts).
  [
    /claude-(opus-5-[56]|sonnet-5-[56]|fable-5|mythos-5)/,
    ["low", "medium", "high", "xhigh", "max"],
  ],
  [/gpt-6(\.1-sol|\.3-astra)/, ["low", "medium", "high", "xhigh", "max"]],
  [/gpt-|claude/, REASONING_EFFORTS],
  [/(glm|kimi).*-abliterated/, ["low", "high", "max"]],
];
/** DeepSeek, Qwen, and models this catalog does not know (custom, OpenRouter). */
const OTHER_EFFORTS: readonly ReasoningEffort[] = [
  "none",
  "low",
  "high",
  "max",
];

export function modelEfforts(
  model: string,
  provider?: string | null,
): readonly ReasoningEffort[] {
  // Not a model: Jev's route decides, and the stored effort is not used.
  if (model === AUTO_ROUTE_MODEL) return REASONING_EFFORTS;
  const efforts =
    MODEL_EFFORTS.find(([pattern]) => pattern.test(model))?.[1] ??
    OTHER_EFFORTS;
  // A Managed Agents session has no way to switch thinking off.
  return provider === WORKSPACE_PROVIDER
    ? efforts.filter((e) => e !== "none")
    : efforts;
}

/** The effort a stored one runs as: itself, else the next stronger one the
 *  model has, else its strongest (DeepSeek runs medium as high, not low). */
export function clampEffort(
  effort: ReasoningEffort,
  model: string,
  provider?: string | null,
): ReasoningEffort {
  const efforts = modelEfforts(model, provider);
  const rank = REASONING_EFFORTS.indexOf(effort);
  return (
    efforts.find((e) => REASONING_EFFORTS.indexOf(e) >= rank) ?? efforts.at(-1)!
  );
}

export const EXA_MODES = ["on", "off", "auto"] as const;

/**
 * Keyword triggers that fire without a mention. Keep spellings in sync with
 * the bot `src/triggers.rs` `BUILTIN_TRIGGERS`. The dashboard lists these so
 * a guild can disable / rename them; the live set is `disabled_triggers` +
 * `extra_triggers` on the guild row (snapshot), not this constant.
 */
export const BUILTIN_TRIGGERS = [
  "hibana",
  "ひばな",
  "ヒバナ",
  "火花",
  "deepseek",
  "ds",
  "ディープシーク",
  "くじら",
  "クジラ",
  "鯨",
] as const;

/** Same cap as the bot (`TRIGGER_WORD_MAX_CHARS`) so PATCH cannot store a word the match loop will drop. */
export const TRIGGER_WORD_MAX_CHARS = 32;
/** Same cap as the bot (`TRIGGER_EXTRA_MAX`). */
export const TRIGGER_EXTRA_MAX = 32;

/** Grok Free is kept in `MODEL_PRESETS` for leftover guild rows, but is not a pick. */
export const SELECTABLE_PRESETS = MODEL_PRESETS.filter(
  (p) => p.provider !== "grok_free",
);

export const PRESET_IDS = SELECTABLE_PRESETS.map((p) => p.id);

export function isPresetId(raw: string): boolean {
  return SELECTABLE_PRESETS.some((p) => p.id === canonicalPresetId(raw));
}

/** A preset that one of Hibana's own children (spawn_agent, a workflow
 *  agent, a Multi-Agent role) may be fixed to. A Workspace preset is not: a
 *  child is a single model request, and that provider only runs as a session
 *  (#76). Its models are the ones `anthropic` already offers to a child. */
export function isChildPresetId(raw: string): boolean {
  const id = canonicalPresetId(raw);
  return SELECTABLE_PRESETS.some(
    (p) => p.id === id && p.provider !== WORKSPACE_PROVIDER,
  );
}

/** Catalog floor role. `null` = anyone may pick it. Dashboard overlay is `isPremium`. */
export function minRoleForPreset(id: string): string | null {
  const p = MODEL_PRESETS.find((x) => x.id === id) as
    { min_role?: string } | undefined;
  const r = p?.min_role?.trim().toLowerCase();
  return r || null;
}

type CatalogFlags = { published?: boolean };

/** Catalog default. Missing `published` = public. Grok Free is not selectable. */
export function catalogPublished(id: string): boolean {
  const p = MODEL_PRESETS.find((x) => x.id === id) as CatalogFlags | undefined;
  return p?.published !== false;
}

/** Catalog default. Missing `min_role` = anyone. Anthropic ships Premium-floor. */
export function catalogPremium(id: string): boolean {
  return minRoleForPreset(id) === "premium";
}

function parseBooleanOverrides(raw: string | null): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isPresetId(k) && typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** Dashboard overrides keyed by preset id. Missing key = catalog default. */
export function parseVisibilityOverrides(
  raw: string | null,
): Record<string, boolean> {
  return parseBooleanOverrides(raw);
}

/** Dashboard Premium-floor overrides. Missing key = catalog default. */
export function parsePremiumOverrides(
  raw: string | null,
): Record<string, boolean> {
  return parseBooleanOverrides(raw);
}

/** Effective unpublished ids after applying dashboard overrides onto catalog defaults. */
export function unpublishedPresetIds(
  overrides: Record<string, boolean>,
): string[] {
  return SELECTABLE_PRESETS.filter((p) => {
    if (Object.prototype.hasOwnProperty.call(overrides, p.id))
      return overrides[p.id] === false;
    return !catalogPublished(p.id);
  }).map((p) => p.id);
}

export function isPublished(
  id: string,
  overrides: Record<string, boolean>,
): boolean {
  if (!isPresetId(id)) return false;
  if (Object.prototype.hasOwnProperty.call(overrides, id))
    return overrides[id] === true;
  return catalogPublished(id);
}

export function isPremium(
  id: string,
  overrides: Record<string, boolean>,
): boolean {
  if (!isPresetId(id)) return false;
  if (Object.prototype.hasOwnProperty.call(overrides, id))
    return overrides[id] === true;
  return catalogPremium(id);
}

/** Effective Premium-floor ids after applying dashboard overrides onto catalog defaults. */
export function premiumPresetIds(overrides: Record<string, boolean>): string[] {
  return SELECTABLE_PRESETS.filter((p) => isPremium(p.id, overrides)).map(
    (p) => p.id,
  );
}

/** Live floor after dashboard overlay. `null` = anyone. */
export function effectiveMinRole(
  id: string,
  overrides: Record<string, boolean>,
): string | null {
  return isPremium(id, overrides) ? "premium" : null;
}

/** USD per million tokens on Anthropic's own API (`provider: "anthropic"`).
 *  Source: https://platform.claude.com/docs/en/about-claude/pricing, read
 *  2026-10-09 (#44). Hibana only sets 1-hour cache breakpoints and sends no
 *  server tools, so 5-minute writes and per-search fees are not priced. Update
 *  this table by hand when Anthropic changes its prices. Anthropic Workspace
 *  turns are not priced from this table: the bot records the list cost each
 *  session reports (#76). */
export type AnthropicPrice = {
  input: number;
  cache_write_1h: number;
  cache_read: number;
  output: number;
};
export const ANTHROPIC_PRICES: Record<
  string,
  AnthropicPrice & { long?: { above: number } & AnthropicPrice }
> = {
  // Fable 5.2 row read 2026-11-10 from the same page.
  "claude-fable-5-2": {
    input: 8,
    cache_write_1h: 16,
    cache_read: 0.2,
    output: 40,
  },
  "claude-opus-5-5": {
    input: 4,
    cache_write_1h: 8,
    cache_read: 0.2,
    output: 20,
  },
  // Opus 5.6 row read 2026-12-22 from the same page.
  "claude-opus-5-6": {
    input: 4,
    cache_write_1h: 8,
    cache_read: 0.2,
    output: 20,
  },
  "claude-sonnet-5-5": {
    input: 2,
    cache_write_1h: 4,
    cache_read: 0.1,
    output: 10,
  },
  // Sonnet 5.6 row read 2026-12-21 from the same page.
  "claude-sonnet-5-6": {
    input: 2,
    cache_write_1h: 4,
    cache_read: 0.1,
    output: 10,
  },
  // Haiku 5.5 bills a whole request at the higher row once its prompt,
  // cache reads and writes included, is over 100,000 tokens.
  "claude-haiku-5-5": {
    input: 0.1,
    cache_write_1h: 0.2,
    cache_read: 0.01,
    output: 0.5,
    long: {
      above: 100_000,
      input: 0.5,
      cache_write_1h: 1,
      cache_read: 0.05,
      output: 2.5,
    },
  },
};

/** A five-minute cache write costs this many times the base input price
 *  (a one-hour write is the table's `cache_write_1h`, twice input). */
export const CACHE_WRITE_5M = 1.25;

/** Estimated USD for one Anthropic request, or `undefined` for a model the
 *  table does not price. `prompt` counts uncached input plus cache reads and
 *  writes, as the bot's normalized usage does. `cache_write_5m` is the part
 *  of `cache_write` written with the five-minute TTL; without it every write
 *  is priced as a one-hour write (#109). */
export function anthropicCost(
  model: string,
  usage: {
    prompt: number;
    cache_read: number;
    cache_write: number;
    cache_write_5m?: number;
    output: number;
  },
): number | undefined {
  const row = ANTHROPIC_PRICES[model];
  if (!row) return undefined;
  const price = row.long && usage.prompt > row.long.above ? row.long : row;
  const uncached = Math.max(
    0,
    usage.prompt - usage.cache_read - usage.cache_write,
  );
  const short = Math.min(usage.cache_write_5m ?? 0, usage.cache_write);
  return (
    (uncached * price.input +
      short * price.input * CACHE_WRITE_5M +
      (usage.cache_write - short) * price.cache_write_1h +
      usage.cache_read * price.cache_read +
      usage.output * price.output) /
    1_000_000
  );
}

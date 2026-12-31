import { z } from "zod";
import {
  AUTO_ROUTE_MODEL,
  BUILTIN_TRIGGERS,
  EFFORTS,
  EXA_MODES,
  MODEL_PRESETS,
  SELECTABLE_PRESETS,
  TRIGGER_EXTRA_MAX,
  TRIGGER_WORD_MAX_CHARS,
  WORKSPACE_PROVIDER,
  canonicalModel,
  clampEffort,
  isRetiredSelection,
  canonicalPresetId,
  isChildPresetId,
  isPresetId,
  subagentsUnsupported,
  ultraSupported,
} from "./catalog";

const USER_CONTEXT_MAX = 4000;

/** Personas that ship with the bot. "default" is the bot's standard persona
 *  (`apps/bot/persona.md`, or the deployment's PERSONA_FILE); the text of the
 *  others is `apps/bot/personas/<id>.md`. */
export const PERSONA_PRESETS = [
  { id: "default", label: "桜羽エマ" },
  { id: "sherry", label: "橘シェリー" },
  { id: "hiro", label: "二階堂ヒロ" },
  { id: "anan", label: "夏目アンアン" },
  { id: "hibana", label: "火花" },
] as const;
export type PersonaPreset = (typeof PERSONA_PRESETS)[number]["id"];
/** A preset, or "custom": the stored text is the persona. */
export type Persona = PersonaPreset | "custom";
export const PERSONAS = [
  "default",
  "sherry",
  "hiro",
  "anan",
  "hibana",
  "custom",
] as const satisfies readonly Persona[];
const personaSchema = z.enum(PERSONAS);

export type PersonaContext = {
  persona: Persona;
  /** The custom persona. Kept while a preset is picked, and not sent then. */
  text: string;
  /** Always `persona === "custom"`. Only a bot or dashboard from before
   *  `persona` reads it: they are deployed, and roll back, on their own. */
  persona_override: boolean;
};

function personaContext(persona: Persona, text: string): PersonaContext {
  // Without a text there is nothing to be custom with.
  const id = persona === "custom" && !text.trim() ? "default" : persona;
  return { persona: id, text, persona_override: id === "custom" };
}

/** A stored context. One from before `persona` holds a text and a flag; its
 *  text becomes the custom persona whatever the flag was. */
export function normalizeContext(value: unknown): PersonaContext {
  const raw = (value ?? {}) as { persona?: unknown; text?: unknown };
  return personaContext(
    personaSchema.safeParse(raw.persona).data ?? "custom",
    typeof raw.text === "string" ? raw.text : "",
  );
}

/** A patch that carries a text and no persona picks "custom", or the default
 *  when the text is empty. `undefined`: the patch does not touch the context. */
function patchContext(
  current: PersonaContext | null,
  patch: { persona?: Persona | null; context_text?: string | null },
): PersonaContext | undefined {
  if (patch.persona == null && patch.context_text === undefined) return;
  return personaContext(
    patch.persona ?? "custom",
    patch.context_text === undefined
      ? (current?.text ?? "")
      : (patch.context_text ?? ""),
  );
}

// "ultrafast" is OpenAI's premium low-latency tier (about 6x the standard
// price, limited models and accounts). Unentitled requests may come back as
// HTTP 200 with a lower `service_tier` rather than an error.
export const SERVICE_TIERS = [
  "auto",
  "default",
  "priority",
  "flex",
  "ultrafast",
] as const;
export const serviceTierSchema = z.enum(SERVICE_TIERS);
export type ServiceTier = z.infer<typeof serviceTierSchema>;

export const effortSchema = z.enum(EFFORTS);
export const exaSchema = z.enum(EXA_MODES);
/** How a thread is summarized once it is large (#124). `cache` sends the
 *  conversation's own prefix and reads it from the cache (#109); `transcript`
 *  sends the old turns as JSON without a cache write; `off` never summarizes. */
export const THREAD_COMPACTION_MODES = ["cache", "transcript", "off"] as const;
export type ThreadCompactionMode = (typeof THREAD_COMPACTION_MODES)[number];
export const threadCompactionSchema = z.enum(THREAD_COMPACTION_MODES);
/** The size of a thread's history (estimated tokens, without the system part
 *  and the tool definitions) above which it is summarized. */
export const threadCompactionTokensSchema = z
  .number()
  .int()
  .min(1000)
  .max(1_000_000);
export const DEFAULT_THREAD_COMPACTION_TOKENS = 30_000;

// A subagent or a Multi-Agent role is one of Hibana's own children, which is
// a single model request. Anthropic Workspace only runs as a Managed Agents
// session (#76), so its presets are refused here and a saved one is dropped
// on read. An id the catalog does not know is the first check's to report.
const childPreset = (raw: string) => !isPresetId(raw) || isChildPresetId(raw);
const NOT_A_CHILD_PRESET = {
  message: "Anthropic Workspace presets cannot be a subagent model",
};

// Each policy is atomic so a personal "auto" choice can override a guild's
// fixed value without accidentally retaining that guild's model or effort.
export const subagentModelSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z.object({ mode: z.literal("same") }).strict(),
  z
    .object({
      mode: z.literal("fixed"),
      preset: z
        .string()
        .refine(isPresetId, { message: "unknown subagent preset" })
        .refine(childPreset, NOT_A_CHILD_PRESET)
        .transform(canonicalPresetId),
    })
    .strict(),
]);
export const subagentEffortSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z.object({ mode: z.literal("same") }).strict(),
  z.object({ mode: z.literal("fixed"), effort: effortSchema }).strict(),
]);
export type SubagentModel = z.infer<typeof subagentModelSchema>;
export type SubagentEffort = z.infer<typeof subagentEffortSchema>;

/** Multi-Agent roles. The bot's role catalog (instructions, tools) keys on these ids. */
export const MULTI_AGENT_ROLES = ["explorer", "worker", "reviewer"] as const;
export type MultiAgentRole = (typeof MULTI_AGENT_ROLES)[number];

// Per-role overrides of the common subagent policies. "default" follows
// subagent_model / subagent_effort, so one role (e.g. only the reviewer on a
// stronger model) can differ without copying the other settings.
export const roleModelSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }).strict(),
  z.object({ mode: z.literal("same") }).strict(),
  z
    .object({
      mode: z.literal("fixed"),
      preset: z
        .string()
        .refine(isPresetId, { message: "unknown role preset" })
        .refine(childPreset, NOT_A_CHILD_PRESET)
        .transform(canonicalPresetId),
    })
    .strict(),
]);
export const roleEffortSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("default") }).strict(),
  z.object({ mode: z.literal("same") }).strict(),
  z.object({ mode: z.literal("fixed"), effort: effortSchema }).strict(),
]);
const rolePolicySchema = z
  .object({ model: roleModelSchema, effort: roleEffortSchema })
  .strict();
export type RoleModel = z.infer<typeof roleModelSchema>;
export type RoleEffort = z.infer<typeof roleEffortSchema>;
export type RolePolicy = z.infer<typeof rolePolicySchema>;
export type MultiAgentRoles = Record<MultiAgentRole, RolePolicy>;
/** PATCH merges per role and per field, so one picker never resets another. */
export const multiAgentRolesPatchSchema = z
  .object(
    Object.fromEntries(
      MULTI_AGENT_ROLES.map((r) => [r, rolePolicySchema.partial().strict()]),
    ) as Record<MultiAgentRole, ReturnType<typeof rolePolicySchema.partial>>,
  )
  .partial()
  .strict();
export type MultiAgentRolesPatch = z.infer<typeof multiAgentRolesPatchSchema>;

export const defaultMultiAgentRoles = (): MultiAgentRoles =>
  Object.fromEntries(
    MULTI_AGENT_ROLES.map((r) => [
      r,
      { model: { mode: "default" }, effort: { mode: "default" } },
    ]),
  ) as MultiAgentRoles;

/**
 * Text Generation Model (#118): the model a server's one-off text jobs run
 * on, now the summary of a meeting recording. Owner's decisions: per server,
 * Anthropic API presets only (as #67 keeps to Anthropic, so the cost is in
 * `/usage` and the budget fallback of #89 applies), Haiku 5.5 medium by
 * default. Auto is left out (it routes a conversation, not a job) and so is
 * Anthropic Workspace (a cloud session, not one request).
 */
export function isTextModelPreset(raw: string): boolean {
  const id = canonicalPresetId(raw);
  return SELECTABLE_PRESETS.some(
    (p) =>
      p.id === id && p.provider === "anthropic" && p.model !== AUTO_ROUTE_MODEL,
  );
}
/** `none` is left out: Claude 5.x cannot switch thinking off (the bot would
 *  send low instead), so it would only mislead. */
export const TEXT_MODEL_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export const textModelSchema = z
  .object({
    preset: z
      .string()
      .refine(isTextModelPreset, {
        message: "text_model must be an Anthropic API preset other than Auto",
      })
      .transform(canonicalPresetId),
    effort: z.enum(TEXT_MODEL_EFFORTS),
  })
  .strict();
export type TextModel = z.infer<typeof textModelSchema>;
export const DEFAULT_TEXT_MODEL: TextModel = {
  preset: "anthropic-haiku-5-5",
  effort: "medium",
};
/** The selection a Text Generation Model runs as. */
export function textModelSelection(model: TextModel): {
  provider: string;
  model: string;
  effort: string;
} {
  const preset = MODEL_PRESETS.find((p) => p.id === model.preset)!;
  return {
    provider: preset.provider,
    model: preset.model,
    effort: model.effort,
  };
}

export const selectionSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  effort: z.string().nullable().optional(),
});

/**
 * One wake word. Caps and separators match the bot so a dashboard save
 * cannot store a token `set_triggers` would reject (comma is EXTRA_TRIGGERS
 * / tool-list separator; mention tokens would steal the mention path).
 */
export const triggerWordSchema = z
  .string()
  .trim()
  .min(1)
  .max(TRIGGER_WORD_MAX_CHARS)
  .refine((s) => !s.includes(",") && !s.includes("\0") && !s.includes("<@"), {
    message: "trigger must not contain a comma, NUL, or mention token",
  });

/** ASCII is case-insensitive so `DS` disables builtin `ds`, same as the bot. */
export function triggerNamesEqual(a: string, b: string): boolean {
  const ascii = (s: string) => [...s].every((ch) => ch.charCodeAt(0) < 128);
  return ascii(a) && ascii(b) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function canonicalBuiltin(word: string): string | undefined {
  return BUILTIN_TRIGGERS.find((b) => triggerNamesEqual(b, word));
}

function dedupeTriggers(words: string[]): string[] {
  const out: string[] = [];
  for (const w of words) {
    if (!out.some((e) => triggerNamesEqual(e, w))) out.push(w);
  }
  return out;
}

export const mcpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        // The bot additionally resolves and pins public DNS addresses on connect.
        return (
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          url.hostname !== "localhost" &&
          !url.hostname.endsWith(".localhost") &&
          !url.hostname.endsWith(".local") &&
          !url.hostname.endsWith(".internal") &&
          !url.hostname.startsWith("[") &&
          !/^\d+(\.\d+){3}$/.test(url.hostname)
        );
      } catch {
        return false;
      }
    },
    {
      message:
        "MCP URL must be public HTTPS without credentials, query or fragment",
    },
  );

/** Channels a server may have the bot answer every message in (#242). */
export const TRIGGER_CHANNELS_MAX = 50;
const channelIdSchema = z.string().regex(/^\d{17,20}$/, "not a Discord ID");

/** Partial PATCH body. Legacy null writes are materialized as default values. */
export const guildPatchSchema = z
  .object({
    // Whether this server uses the remote MCP. Its URL is an app setting (#161).
    mcp_enabled: z.boolean().nullable(),
    preset: z.string().refine((s) => s === "reset" || isPresetId(s), {
      message: "unknown preset",
    }),
    subagent_model: subagentModelSchema.nullable(),
    subagent_effort: subagentEffortSchema.nullable(),
    jev_enabled: z.boolean().nullable(),
    jev_task_enabled: z.boolean().nullable(),
    service_tier: serviceTierSchema.nullable(),
    subagent_enabled: z.boolean().nullable(),
    // Ultra is Claude Code's Ultracode in the bot (xhigh + standing workflows).
    // On Anthropic Workspace it is Managed Agents' dynamic workflows instead,
    // and only on Haiku 5.5 (#76); see effectiveSubagentMode().
    ultra_mode: z.boolean().nullable(),
    // Multi-Agent (a fixed role team) stores ultra_mode=true too; see subagentMode().
    multi_agent: z.boolean().nullable(),
    multi_agent_roles: multiAgentRolesPatchSchema.nullable(),
    effort: effortSchema.nullable(),
    server_tools: z.boolean(),
    // 利用無効化措置。true = このサーバーでは一切応答しない（トリガーも無視）。
    // thread_only と違い「静かにする」ではなく「止める」なので、BOT 側は
    // トリガー判定より前に見る。
    bot_disabled: z.boolean(),
    thread_only: z.boolean(),
    // true disables Discord URL previews.
    suppress_embeds: z.boolean().nullable(),
    // A whole value, so the dashboard's two pickers never leave half of one.
    // null returns to DEFAULT_TEXT_MODEL.
    text_model: textModelSchema.nullable(),
    extra_triggers: z
      .array(triggerWordSchema)
      .max(TRIGGER_EXTRA_MAX)
      .nullable(),
    disabled_triggers: z.array(triggerWordSchema).max(BUILTIN_TRIGGERS.length),
    // Channels where every message a person writes is answered. The whole list.
    trigger_channels: z.array(channelIdSchema).max(TRIGGER_CHANNELS_MAX),
    context_text: z.string().max(USER_CONTEXT_MAX).nullable(),
    persona: personaSchema,
    // Accepted from clients before `persona`, and ignored.
    persona_override: z.boolean(),
    context_clear: z.boolean(),
  })
  .partial()
  .strict();

export type GuildPatch = z.infer<typeof guildPatchSchema>;

/** A stored list as the bot may use it: IDs only, each once, within the cap. */
function normalizeTriggerChannels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.filter((id) => channelIdSchema.safeParse(id).success);
  return [...new Set<string>(ids)].slice(0, TRIGGER_CHANNELS_MAX);
}

/**
 * A server's settings. The app settings (#161: temperature, exa, the thread
 * history, the voice settings and the MCP URL) are not here: they are one
 * for every server (`AppSettings`). A row stored before they moved still
 * holds them in JSONB; `normalizeGuild` leaves them out.
 */
export type GuildRow = {
  mcp_enabled: boolean | null;
  server_tools: boolean;
  bot_disabled: boolean;
  thread_only: boolean;
  suppress_embeds: boolean | null;
  text_model: TextModel;
  selection: { provider: string; model: string; effort?: string | null } | null;
  effort: string | null;
  service_tier: ServiceTier | null;
  subagent_enabled: boolean | null;
  ultra_mode: boolean | null;
  multi_agent: boolean | null;
  multi_agent_roles: MultiAgentRoles | null;
  subagent_model: SubagentModel | null;
  subagent_effort: SubagentEffort | null;
  jev_enabled: boolean | null;
  jev_task_enabled: boolean | null;
  extra_triggers: string[] | null;
  disabled_triggers: string[];
  /** Channels where every message is answered, their threads included. */
  trigger_channels: string[];
  context: PersonaContext | null;
};

export const emptyGuild = (): GuildRow => ({
  mcp_enabled: true,
  server_tools: true,
  bot_disabled: false,
  thread_only: false,
  suppress_embeds: false,
  text_model: { ...DEFAULT_TEXT_MODEL },
  selection: { provider: "codex_plus", model: "gpt-6-luna", effort: "medium" },
  effort: "medium",
  service_tier: "auto",
  subagent_enabled: true,
  ultra_mode: false,
  multi_agent: false,
  multi_agent_roles: defaultMultiAgentRoles(),
  subagent_model: { mode: "auto" },
  subagent_effort: { mode: "auto" },
  jev_enabled: true,
  jev_task_enabled: false,
  extra_triggers: [],
  disabled_triggers: [],
  trigger_channels: [],
  context: normalizeContext(null),
});

/** The recommended effort: medium on every model, or what medium runs as on a
 *  model without it. The bot's `recommendedEffort` reads it too. */
export function modelEffort(model: string): string {
  if (model === "ox-alpha-free") return "default";
  return clampEffort("medium", model);
}

/** Reads a boolean environment variable; unset (or empty) is `fallback`. */
function envFlag(
  env: Record<string, string | undefined>,
  name: string,
  fallback: boolean,
): boolean {
  const value = env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  throw new Error(`${name} must be a boolean`);
}

/** Environment values seed new rows once; saved rows never consult them again. */
export function settingsDefaults(
  env: Record<string, string | undefined>,
): GuildRow {
  const row = emptyGuild();
  const provider = (
    env.PROVIDER ||
    env.LLM_PROVIDER ||
    "codex_plus"
  ).toLowerCase();
  const models: Record<string, string> = {
    codex_plus: "gpt-6-luna",
    openai: "gpt-4o-mini",
    xai: "grok-3-mini",
    orca_router: "obsidian/Qwen3.8-27B",
  };
  const fallback =
    env.LLM_MODEL ||
    models[provider] ||
    MODEL_PRESETS.find((p) => p.provider === provider)?.model;
  // Leftover LLM_MODEL=gpt-5.6-* / claude-fable-5 must not keep calling the retired SKU.
  const model = fallback ? canonicalModel(provider, fallback) : fallback;
  if (!model) throw new Error("LLM_MODEL is required for the default provider");
  const effort = env.LLM_EFFORT || modelEffort(model);
  row.selection = {
    provider,
    model,
    effort: effort === "ultra" ? "max" : effort,
  };
  row.effort = row.selection.effort!;
  const flag = (name: string, fallback: boolean) =>
    envFlag(env, name, fallback);
  row.subagent_enabled = flag("SUBAGENT_ENABLED", true);
  row.ultra_mode = flag("ULTRA_MODE", effort === "ultra");
  row.multi_agent = flag("MULTI_AGENT", false);
  // Multi-Agent rows also store ultra_mode=true (it began as a superset of
  // the Codex Ultra mode); the bot tells the two apart with subagentMode().
  if (row.multi_agent) row.ultra_mode = true;
  row.jev_enabled = flag("JEV_ENABLED", true);
  row.jev_task_enabled = flag("JEV_TASK_ENABLED", false);
  row.suppress_embeds = flag("DISCORD_SUPPRESS_EMBEDS", false);
  row.extra_triggers = (env.EXTRA_TRIGGERS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  // Reuse public validation without including credentials in settings or errors.
  guildPatchSchema.parse({ effort: row.effort });
  return row;
}

/* ------------------------------------------------------------
   App settings (#161): one value for every server and every DM. Moderators
   and Administrators change them on the dashboard's 全体の設定 page and with
   the Discord commands of the same settings. Stored in `meta.app_settings`.
   ------------------------------------------------------------ */

export const APP_SETTING_KEYS = [
  "temperature",
  "exa_mode",
  "thread_history_max_age_secs",
  "thread_compaction",
  "thread_compaction_tokens",
  "voice_mode",
  "filler_removal",
  "mcp_url",
] as const;
export type AppSettingKey = (typeof APP_SETTING_KEYS)[number];

export type AppSettings = {
  temperature: number;
  exa_mode: (typeof EXA_MODES)[number];
  thread_history_max_age_secs: number;
  thread_compaction: ThreadCompactionMode;
  thread_compaction_tokens: number;
  voice_mode: "stt" | "s2s";
  filler_removal: boolean;
  mcp_url: string;
};

/** Empty: no MCP server is shared by every server and DM. */
const sharedMcpUrlSchema = z.literal("").or(mcpUrlSchema);

/** null in a PATCH returns the field to its default. */
export const appSettingsPatchSchema = z
  .object({
    temperature: z.number().min(0).max(2).nullable(),
    exa_mode: exaSchema.nullable(),
    thread_history_max_age_secs: z.number().int().min(0).nullable(),
    // null returns to the default (`cache`, 30,000 tokens).
    thread_compaction: threadCompactionSchema.nullable(),
    thread_compaction_tokens: threadCompactionTokensSchema.nullable(),
    voice_mode: z.enum(["stt", "s2s"]),
    filler_removal: z.boolean(),
    mcp_url: sharedMcpUrlSchema.nullable(),
  })
  .partial()
  .strict();
export type AppSettingsPatch = z.infer<typeof appSettingsPatchSchema>;

/** A whole value of each field, or undefined when `raw` is not one. */
const appFieldSchemas = {
  temperature: z.number().min(0).max(2),
  exa_mode: exaSchema,
  thread_history_max_age_secs: z.number().int().min(0),
  thread_compaction: threadCompactionSchema,
  thread_compaction_tokens: threadCompactionTokensSchema,
  voice_mode: z.enum(["stt", "s2s"]),
  filler_removal: z.boolean(),
  mcp_url: sharedMcpUrlSchema,
} satisfies Record<AppSettingKey, z.ZodType>;

/** The defaults without any environment: those of a server row before #161. */
export const emptyAppSettings = (): AppSettings => ({
  temperature: 0.7,
  exa_mode: "auto",
  thread_history_max_age_secs: 3600,
  thread_compaction: "cache",
  thread_compaction_tokens: DEFAULT_THREAD_COMPACTION_TOKENS,
  voice_mode: "stt",
  filler_removal: true,
  mcp_url: "",
});

/**
 * The defaults from the settings API's environment, which seeded new server
 * rows before #161: what a field returns to when it is reset, and the first
 * app settings when there are no servers.
 */
export function appSettingsDefaults(
  env: Record<string, string | undefined>,
): AppSettings {
  const app = emptyAppSettings();
  if (env.EXA_ENABLED !== undefined)
    app.exa_mode = envFlag(env, "EXA_ENABLED", true) ? "on" : "off";
  if (env.LLM_TEMPERATURE?.trim())
    app.temperature = Number(env.LLM_TEMPERATURE);
  if (env.THREAD_HISTORY_MAX_AGE_SECS?.trim())
    app.thread_history_max_age_secs = Number(env.THREAD_HISTORY_MAX_AGE_SECS);
  if (env.THREAD_COMPACTION_TOKENS?.trim())
    app.thread_compaction_tokens = Number(env.THREAD_COMPACTION_TOKENS);
  // Reuse public validation without including credentials in settings or errors.
  appSettingsPatchSchema.parse({
    temperature: app.temperature,
    thread_history_max_age_secs: app.thread_history_max_age_secs,
    thread_compaction_tokens: app.thread_compaction_tokens,
  });
  return app;
}

/** Each field that is not a valid value takes the default's. */
export function normalizeAppSettings(
  raw: unknown,
  defaults: AppSettings,
): AppSettings {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const out = { ...defaults } as Record<AppSettingKey, unknown>;
  for (const key of APP_SETTING_KEYS) {
    const parsed = appFieldSchemas[key].safeParse(src[key]);
    if (parsed.success) out[key] = parsed.data;
  }
  return out as AppSettings;
}

export function applyAppSettingsPatch(
  current: AppSettings,
  patch: AppSettingsPatch,
  defaults: AppSettings,
): AppSettings {
  const next: Record<string, unknown> = { ...current };
  for (const key of APP_SETTING_KEYS) {
    const value = patch[key];
    if (value === undefined) continue;
    next[key] = value === null ? defaults[key] : value;
  }
  return normalizeAppSettings(next, defaults);
}

/**
 * The first app settings, made once from the server rows as they were stored
 * before #161 (raw JSONB, which still holds these fields): each field takes
 * the value most servers had, and a tie takes the default. With no servers,
 * or rows that hold none of them, it is the default.
 */
export function initialAppSettings(
  rows: unknown[],
  defaults: AppSettings,
): AppSettings {
  const values = rows.map((row) => normalizeAppSettings(row, defaults));
  const out = { ...defaults } as Record<AppSettingKey, unknown>;
  for (const key of APP_SETTING_KEYS) {
    const counts = new Map<string, number>();
    for (const row of values) {
      const k = JSON.stringify(row[key]);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    const [first, second] = ranked;
    if (first && (!second || second[1] < first[1]))
      out[key] = JSON.parse(first[0]);
  }
  return out as AppSettings;
}

export const SUBAGENT_MODES = ["off", "on", "ultra", "multi"] as const;
export type SubagentMode = (typeof SUBAGENT_MODES)[number];

type ModeFields = {
  subagent_enabled?: boolean | null;
  ultra_mode?: boolean | null;
  multi_agent?: boolean | null;
};

/** The single dashboard choice derived from the three stored switches. */
export function subagentMode(row: ModeFields): SubagentMode {
  // Disabling subagents wins so a stale Ultra/Multi flag never re-enables tools.
  if (row.subagent_enabled === false) return "off";
  if (row.multi_agent) return "multi";
  return row.ultra_mode ? "ultra" : "on";
}

/**
 * What the stored mode comes to under the selected provider and model. The
 * three switches are never rewritten for it, so the stored choice applies
 * again once another model is selected.
 * - Anthropic Workspace (#76): Ultra on Haiku 5.5 stays Ultra, which there is
 *   Managed Agents' dynamic workflows. Every other mode, and every mode on
 *   another model, runs without delegation.
 * - `anthropic` (#35): its turns run without subagents, whatever is stored.
 * - Any other provider, or no selection: the stored mode.
 * The dashboard shows this; the bot uses it for Workspace only and still
 * applies its process switches (`workflowsEnabled`) on top.
 */
export function effectiveSubagentMode(
  row: ModeFields,
  selection: { provider: string; model: string } | null | undefined,
): SubagentMode {
  const mode = subagentMode(row);
  if (!selection) return mode;
  if (selection.provider === WORKSPACE_PROVIDER)
    return mode === "ultra" && ultraSupported(selection) ? "ultra" : "off";
  if (subagentsUnsupported(selection.provider)) return "off";
  return mode;
}

/** PATCH body for one dashboard choice; always writes all three switches. */
export function subagentModePatch(mode: SubagentMode) {
  return {
    subagent_enabled: mode !== "off",
    ultra_mode: mode === "ultra" || mode === "multi",
    multi_agent: mode === "multi",
  };
}

function applyMultiAgentPatch(
  next: { multi_agent: boolean | null },
  patch: { ultra_mode?: boolean | null; multi_agent?: boolean | null },
) {
  if (patch.multi_agent !== undefined) {
    next.multi_agent = patch.multi_agent;
    return;
  }
  // Older clients (`/switch ultra:off`, set_bot_model) only know ultra_mode.
  // Leaving Ultra must also leave its superset; a reset (null) restores both.
  if (patch.ultra_mode === false) next.multi_agent = false;
  if (patch.ultra_mode === null) next.multi_agent = null;
}

function mergeMultiAgentRoles(
  current: MultiAgentRoles | null,
  patch: MultiAgentRolesPatch | null,
): MultiAgentRoles {
  // null restores every role to the common policy.
  if (patch === null) return defaultMultiAgentRoles();
  const base = normalizeMultiAgentRoles(current);
  for (const role of MULTI_AGENT_ROLES) {
    const change = patch[role];
    if (change) base[role] = { ...base[role], ...change } as RolePolicy;
  }
  return base;
}

/** Every preset a PATCH would select, for plan/visibility checks in API and bot. */
export function patchPresetIds(patch: {
  preset?: string;
  subagent_model?: { mode: string; preset?: string } | null;
  multi_agent_roles?: Partial<
    Record<string, { model?: { mode: string; preset?: string } }>
  > | null;
  text_model?: { preset: string } | null;
}): string[] {
  const ids: string[] = [];
  if (patch.preset && patch.preset !== "reset")
    ids.push(canonicalPresetId(patch.preset));
  // Picking a Text Generation Model takes the plan the preset needs (#35):
  // Anthropic API presets are Premium and up. The default needs no pick.
  if (patch.text_model) ids.push(canonicalPresetId(patch.text_model.preset));
  if (patch.subagent_model?.mode === "fixed" && patch.subagent_model.preset)
    ids.push(canonicalPresetId(patch.subagent_model.preset));
  for (const role of Object.values(patch.multi_agent_roles ?? {}))
    if (role?.model?.mode === "fixed" && role.model.preset)
      ids.push(canonicalPresetId(role.model.preset));
  return ids;
}

export function applyPatch(
  row: GuildRow,
  patch: GuildPatch,
  defaults = emptyGuild(),
): GuildRow {
  const clean = normalizeGuild(row, defaults);
  const next = { ...clean, disabled_triggers: [...clean.disabled_triggers] };
  if (patch.mcp_enabled !== undefined) next.mcp_enabled = patch.mcp_enabled;
  if (patch.server_tools !== undefined) next.server_tools = patch.server_tools;
  if (patch.bot_disabled !== undefined) next.bot_disabled = patch.bot_disabled;
  if (patch.thread_only !== undefined) next.thread_only = patch.thread_only;
  if (patch.suppress_embeds !== undefined)
    next.suppress_embeds = patch.suppress_embeds;
  if (patch.text_model !== undefined)
    next.text_model = patch.text_model ?? { ...DEFAULT_TEXT_MODEL };
  if (patch.jev_enabled !== undefined) next.jev_enabled = patch.jev_enabled;
  if (patch.jev_task_enabled !== undefined)
    next.jev_task_enabled = patch.jev_task_enabled;
  if (patch.subagent_model !== undefined)
    next.subagent_model = normalizeSubagentModel(patch.subagent_model);
  if (patch.subagent_effort !== undefined)
    next.subagent_effort = normalizeSubagentEffort(patch.subagent_effort);
  if (
    patch.extra_triggers !== undefined ||
    patch.disabled_triggers !== undefined
  ) {
    // Canonicalize here so Neon stores what the bot match loop will actually
    // use: builtins never live in `extra`, and `DS` persists as `ds`.
    let extra =
      patch.extra_triggers !== undefined
        ? patch.extra_triggers
        : next.extra_triggers;
    let disabled =
      patch.disabled_triggers !== undefined
        ? [...patch.disabled_triggers]
        : [...next.disabled_triggers];
    if (extra !== null) {
      const reenabled: string[] = [];
      extra = extra.filter((w) => {
        const canon = canonicalBuiltin(w);
        if (canon) {
          reenabled.push(canon);
          return false;
        }
        return true;
      });
      extra = dedupeTriggers(extra).slice(0, TRIGGER_EXTRA_MAX);
      if (reenabled.length > 0) {
        disabled = disabled.filter(
          (d) => !reenabled.some((r) => triggerNamesEqual(d, r)),
        );
      }
    }
    disabled = dedupeTriggers(
      disabled.flatMap((w) => {
        const canon = canonicalBuiltin(w);
        return canon ? [canon] : [];
      }),
    );
    if (patch.extra_triggers !== undefined) next.extra_triggers = extra;
    next.disabled_triggers = disabled;
  }
  if (patch.trigger_channels !== undefined)
    next.trigger_channels = patch.trigger_channels;
  if (patch.context_clear) next.context = normalizeContext(null);
  else next.context = patchContext(next.context, patch) ?? next.context;
  if (patch.preset === "reset") {
    next.selection = defaults.selection;
    next.effort = defaults.effort;
  } else if (typeof patch.preset === "string") {
    const presetId = canonicalPresetId(patch.preset);
    const p = MODEL_PRESETS.find((x) => x.id === presetId);
    if (p) {
      next.selection = {
        provider: p.provider,
        model: p.model,
        effort: patch.effort ?? modelEffort(p.model),
      };
      next.effort = next.selection.effort ?? modelEffort(p.model);
    }
  } else if (patch.effort !== undefined && next.selection) {
    next.selection = { ...next.selection, effort: patch.effort };
  }
  if (patch.effort !== undefined) next.effort = patch.effort;
  if (patch.effort === "ultra" && patch.ultra_mode === undefined)
    next.ultra_mode = true;
  if (patch.ultra_mode !== undefined) next.ultra_mode = patch.ultra_mode;
  applyMultiAgentPatch(next, patch);
  if (patch.multi_agent_roles !== undefined)
    next.multi_agent_roles = mergeMultiAgentRoles(
      next.multi_agent_roles,
      patch.multi_agent_roles,
    );
  if (patch.service_tier !== undefined) next.service_tier = patch.service_tier;
  if (patch.subagent_enabled !== undefined)
    next.subagent_enabled = patch.subagent_enabled;
  return normalizeGuild(next, defaults);
}

/**
 * Personal settings overlay one guild field at a time.
 * null is デフォルト: that field follows the server (in a DM, the process default).
 * A non-null value is an intentional override and is the only thing that
 * replaces the server. Rows are not copied from the environment, so a later
 * server edit still reaches anyone who has not touched that control.
 */
export type UserOverrideRow = {
  selection: { provider: string; model: string; effort?: string | null } | null;
  effort: string | null;
  service_tier: ServiceTier | null;
  subagent_enabled: boolean | null;
  ultra_mode: boolean | null;
  multi_agent: boolean | null;
  multi_agent_roles: MultiAgentRoles | null;
  subagent_model: SubagentModel | null;
  subagent_effort: SubagentEffort | null;
  jev_enabled: boolean | null;
  jev_task_enabled: boolean | null;
  context: PersonaContext | null;
};

/** Same PATCH shape as the guild subset, so the dashboard can reuse pickers. */
export const userOverridePatchSchema = z
  .object({
    preset: z.string().refine((s) => s === "reset" || isPresetId(s), {
      message: "unknown preset",
    }),
    jev_enabled: z.boolean().nullable(),
    jev_task_enabled: z.boolean().nullable(),
    service_tier: serviceTierSchema.nullable(),
    subagent_enabled: z.boolean().nullable(),
    ultra_mode: z.boolean().nullable(),
    multi_agent: z.boolean().nullable(),
    multi_agent_roles: multiAgentRolesPatchSchema.nullable(),
    // null clears the personal rung back to デフォルト (the server's effort).
    effort: effortSchema.nullable(),
    subagent_model: subagentModelSchema.nullable(),
    subagent_effort: subagentEffortSchema.nullable(),
    context_text: z.string().max(USER_CONTEXT_MAX).nullable(),
    // null returns to デフォルト: the server's persona applies.
    persona: personaSchema.nullable(),
    // Accepted from clients before `persona`, and ignored.
    persona_override: z.boolean().nullable(),
    context_clear: z.boolean(),
  })
  .partial()
  .strict();

export type UserOverridePatch = z.infer<typeof userOverridePatchSchema>;

/** The デフォルト personal row: every field inherits until the user changes it. */
export const emptyUserOverride = (): UserOverrideRow => ({
  selection: null,
  effort: null,
  service_tier: null,
  subagent_enabled: null,
  ultra_mode: null,
  multi_agent: null,
  multi_agent_roles: null,
  subagent_model: null,
  subagent_effort: null,
  jev_enabled: null,
  jev_task_enabled: null,
  context: null,
});

export function isEmptyUserOverride(row: UserOverrideRow): boolean {
  return (
    row.selection == null &&
    row.effort == null &&
    row.service_tier == null &&
    row.subagent_enabled == null &&
    row.ultra_mode == null &&
    row.multi_agent == null &&
    row.multi_agent_roles == null &&
    row.subagent_model == null &&
    row.subagent_effort == null &&
    row.jev_enabled == null &&
    row.jev_task_enabled == null &&
    row.context == null
  );
}

export function applyUserOverridePatch(
  row: UserOverrideRow,
  patch: UserOverridePatch,
  _defaults = emptyGuild(),
): UserOverrideRow {
  // Keep untouched fields exactly as stored. Filling them from the process
  // default would turn one click into a full copy that stops following the server.
  const next: UserOverrideRow = normalizeUserOverride(row);
  if (patch.jev_enabled !== undefined) next.jev_enabled = patch.jev_enabled;
  if (patch.jev_task_enabled !== undefined)
    next.jev_task_enabled = patch.jev_task_enabled;
  if (patch.subagent_model !== undefined)
    next.subagent_model =
      patch.subagent_model === null
        ? null
        : normalizeSubagentModel(patch.subagent_model);
  if (patch.subagent_effort !== undefined)
    next.subagent_effort =
      patch.subagent_effort === null
        ? null
        : normalizeSubagentEffort(patch.subagent_effort);
  if (patch.context_clear || patch.persona === null) next.context = null;
  else if (patch.context_text !== undefined || patch.persona !== undefined) {
    const context = patchContext(next.context, patch)!;
    // An emptied text is デフォルト again, so the server's persona applies.
    next.context =
      context.persona === "default" && patch.persona !== "default"
        ? null
        : context;
  }
  if (patch.preset === "reset") {
    next.selection = null;
    next.effort = null;
  } else if (typeof patch.preset === "string") {
    const presetId = canonicalPresetId(patch.preset);
    const p = MODEL_PRESETS.find((x) => x.id === presetId);
    if (p) {
      next.selection = {
        provider: p.provider,
        model: p.model,
        effort: patch.effort ?? modelEffort(p.model),
      };
      next.effort = next.selection.effort ?? modelEffort(p.model);
    }
  } else if (patch.effort !== undefined && next.selection) {
    next.selection = { ...next.selection, effort: patch.effort };
  }
  if (patch.effort !== undefined) next.effort = patch.effort;
  if (patch.effort === "ultra" && patch.ultra_mode === undefined)
    next.ultra_mode = true;
  if (patch.ultra_mode !== undefined) next.ultra_mode = patch.ultra_mode;
  applyMultiAgentPatch(next, patch);
  if (patch.multi_agent_roles !== undefined)
    next.multi_agent_roles =
      patch.multi_agent_roles === null
        ? null
        : mergeMultiAgentRoles(next.multi_agent_roles, patch.multi_agent_roles);
  if (patch.service_tier !== undefined) next.service_tier = patch.service_tier;
  if (patch.subagent_enabled !== undefined)
    next.subagent_enabled = patch.subagent_enabled;
  return normalizeUserOverride(next);
}

/** Whitelist persisted keys when reading legacy JSONB. Retired fields never reappear in API responses. */
export function normalizeGuild(
  raw: Partial<GuildRow> | null | undefined,
  defaults: GuildRow = emptyGuild(),
): GuildRow {
  const row = Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [
      key,
      raw?.[key as keyof GuildRow] ?? value,
    ]),
  ) as GuildRow;
  row.selection = normalizeSelection(row.selection) ?? defaults.selection;
  // Resolve old nulls once. They must never resume following another row.
  // An effort saved with a removed model was that model's: the default's applies.
  const retired = !!raw?.selection && isRetiredSelection(raw.selection);
  row.effort = retired
    ? defaults.effort
    : (raw?.effort ??
      raw?.selection?.effort ??
      (raw?.selection ? modelEffort(row.selection!.model) : defaults.effort));
  row.ultra_mode =
    raw?.ultra_mode ?? (row.effort === "ultra" ? true : defaults.ultra_mode);
  row.service_tier =
    serviceTierSchema.safeParse(row.service_tier).data ?? defaults.service_tier;
  row.subagent_model =
    normalizeSubagentModel(raw?.subagent_model, raw) ?? defaults.subagent_model;
  row.subagent_effort =
    normalizeSubagentEffort(row.subagent_effort) ?? defaults.subagent_effort;
  row.multi_agent_roles = normalizeMultiAgentRoles(
    raw?.multi_agent_roles ?? defaults.multi_agent_roles,
  );
  // A row from before #118, or one naming a preset that no longer qualifies.
  row.text_model = textModelSchema.safeParse(raw?.text_model).data ??
    textModelSchema.safeParse(defaults.text_model).data ?? {
      ...DEFAULT_TEXT_MODEL,
    };
  row.trigger_channels = normalizeTriggerChannels(row.trigger_channels);
  row.context = normalizeContext(row.context);
  return normalizeMode(row);
}

function normalizeMode<
  T extends Pick<
    GuildRow,
    "selection" | "effort" | "ultra_mode" | "multi_agent"
  >,
>(row: T): T {
  // Store effort independently so model and reasoning depth have separate controls.
  // Keep selection.effort synchronized for older dashboard/bot clients.
  row.effort ??= row.selection?.effort ?? null;
  if (row.effort === "ultra") {
    row.effort = "max";
    row.ultra_mode ??= true;
  }
  // Multi-Agent keeps ultra_mode=true: code that only knows ultra_mode (logs,
  // older clients) must still see delegation on. Behavior comes from
  // subagentMode(), which keeps Multi-Agent apart from Ultra (Ultracode).
  if (row.multi_agent) row.ultra_mode = true;
  if (row.selection) row.selection = { ...row.selection, effort: row.effort };
  return row;
}

/** Fill missing roles and drop invalid ones individually, so one stale
 *  preset id cannot discard the other roles' saved choices. */
function normalizeMultiAgentRoles(value: unknown): MultiAgentRoles {
  const out = defaultMultiAgentRoles();
  if (!value || typeof value !== "object") return out;
  for (const role of MULTI_AGENT_ROLES) {
    const raw = (
      value as Record<string, { model?: unknown; effort?: unknown } | undefined>
    )[role];
    const model = roleModelSchema.safeParse(raw?.model);
    const effort = roleEffortSchema.safeParse(raw?.effort);
    if (model.success) out[role].model = model.data;
    if (effort.success)
      out[role].effort =
        effort.data.mode === "fixed" && effort.data.effort === "ultra"
          ? { mode: "fixed", effort: "max" }
          : effort.data;
  }
  return out;
}

function normalizeSubagentEffort(value: unknown): SubagentEffort | null {
  const policy = subagentEffortSchema.safeParse(value).data ?? null;
  // Children inherit the parent's delegation instructions separately. The old
  // fixed ultra effort only contributed max to their provider requests.
  return policy?.mode === "fixed" && policy.effort === "ultra"
    ? { mode: "fixed", effort: "max" }
    : policy;
}

function normalizeSelection(
  selection: GuildRow["selection"],
): GuildRow["selection"] {
  if (!selection) return selection;
  // Removed endpoints cannot be selected; normalization installs the default.
  if (isRetiredSelection(selection)) return null;
  const model = canonicalModel(selection.provider, selection.model);
  return model === selection.model ? selection : { ...selection, model };
}

function normalizeSubagentModel(
  value: unknown,
  raw?: unknown,
): SubagentModel | null {
  // Read legacy JSONB without retaining the retired field in new API responses.
  // An explicit null on the new key clears the old fixed preset too.
  if (
    raw &&
    typeof raw === "object" &&
    !("subagent_model" in raw) &&
    "subagent_preset" in raw
  ) {
    const legacy = raw.subagent_preset;
    if (typeof legacy === "string" && isPresetId(legacy))
      value = { mode: "fixed", preset: legacy };
  }
  const result = subagentModelSchema.safeParse(value);
  if (!result.success) return null;
  return result.data.mode === "fixed"
    ? { mode: "fixed", preset: canonicalPresetId(result.data.preset) }
    : result.data;
}

export function normalizeUserOverride(
  raw: Partial<UserOverrideRow> | null | undefined,
  _defaults: GuildRow = emptyGuild(),
): UserOverrideRow {
  // Do not borrow guild/env defaults here. A missing personal field must stay
  // null so resolve() can follow the server the user is actually talking in.
  const src = (raw ?? {}) as Partial<UserOverrideRow>;
  let selection = normalizeSelection(src.selection ?? null);
  // An effort saved with a removed model goes with it (see normalizeGuild).
  let effort =
    src.selection && isRetiredSelection(src.selection)
      ? null
      : (src.effort ?? null);
  let ultra = src.ultra_mode ?? null;
  let multi = src.multi_agent ?? null;
  if (effort === "ultra") {
    effort = "max";
    ultra = true;
  }
  if (selection?.effort === "ultra") {
    selection = { ...selection, effort: "max" };
    effort = effort ?? "max";
    ultra = true;
  }
  // An explicit Multi choice still implies Ultra, even if that switch was left null.
  if (multi === true) ultra = true;
  if (selection && effort != null) selection = { ...selection, effort };
  const stored = src.context as Partial<PersonaContext> | null | undefined;
  const context =
    stored && (stored.persona || stored.text?.trim())
      ? normalizeContext(stored)
      : null;
  return {
    selection,
    effort,
    service_tier:
      src.service_tier == null
        ? null
        : (serviceTierSchema.safeParse(src.service_tier).data ?? null),
    subagent_enabled:
      typeof src.subagent_enabled === "boolean" ? src.subagent_enabled : null,
    ultra_mode: typeof ultra === "boolean" ? ultra : null,
    multi_agent: typeof multi === "boolean" ? multi : null,
    multi_agent_roles:
      src.multi_agent_roles == null
        ? null
        : normalizeMultiAgentRoles(src.multi_agent_roles),
    subagent_model: normalizeSubagentModel(src.subagent_model, src),
    subagent_effort: normalizeSubagentEffort(src.subagent_effort),
    jev_enabled: typeof src.jev_enabled === "boolean" ? src.jev_enabled : null,
    jev_task_enabled:
      typeof src.jev_task_enabled === "boolean" ? src.jev_task_enabled : null,
    context,
  };
}

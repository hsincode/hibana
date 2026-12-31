import { billingMonth } from "@hibana/shared/billing";
import {
  MODEL_PRESETS,
  canonicalPresetId,
  isAutoRoute,
  subagentsUnsupported,
  unpublishedPresetIds,
  premiumPresetIds,
  WORKSPACE_PROVIDER,
} from "@hibana/shared/catalog";
import {
  emptyAppSettings,
  appSettingsPatchSchema,
  applyAppSettingsPatch,
  applyPatch,
  applyUserOverridePatch,
  initialAppSettings,
  normalizeAppSettings,
  effectiveSubagentMode,
  normalizeContext,
  normalizeGuild,
  normalizeUserOverride,
  patchPresetIds,
  emptyGuild,
  emptyUserOverride,
  guildPatchSchema,
  DEFAULT_TEXT_MODEL,
  textModelSelection,
  userOverridePatchSchema,
  type AppSettings,
  type GuildRow,
  type Persona,
  type GuildPatch,
  type UserOverrideRow,
} from "@hibana/shared/settings";
import {
  BUDGET_PROVIDER,
  DEFAULT_BUDGET_FALLBACK,
  DEFAULT_BUDGET_FALLBACK_THRESHOLD_USD,
  budgetFallbackSelection,
  parseBudgetFallback,
  type BudgetFallback,
} from "@hibana/shared/budget";
import {
  mcpSnapshotServerSchema,
  type McpSnapshotServer,
} from "@hibana/shared/mcp";
import type { Config, Selection } from "./config";
import { atomicJson, readJson, Serial } from "./io";
import { ultracodeActive, workflowsEnabled } from "./ultracode";
import { harnessFor } from "./workspace/select";
export type Snapshot = {
  chatgpt_available?: boolean;
  version?: number;
  defaults?: Partial<GuildRow>;
  guilds: Record<string, GuildRow>;
  user_contexts: Record<string, { text: string; persona_override: boolean }>;
  user_overrides: Record<string, UserOverrideRow>;
  blocked_users: string[];
  user_roles: Record<string, string>;
  unpublished_presets: string[];
  premium_presets: string[];
  /** The model the settings are switched to once the budget is low (#89,
   *  #121). The dashboard writes it; absent before the API served one. */
  budget_fallback?: BudgetFallback;
  /** The settings that are one for every server and DM (#161). Absent from
   *  an API that predates them, and in a state file without the API until
   *  one is changed: `app()` then takes what most servers have. */
  app_settings?: AppSettings;
  /** Written by the bot, not the API: the last answer of `/internal/budget`.
   *  A snapshot from the API never carries it, so `replace` keeps it, and it
   *  is in the state file, so a restart keeps the last decision (#89). */
  budget?: BudgetState;
  /** Written by the bot, not the API, like `budget` (#159): the billing month whose
   *  switch the Discord notice was posted for, and where. A server is its
   *  guild ID, a direct message `dm:<user ID>`. A new month starts over. */
  budget_notice?: { month: string; told: string[] };
  artifact_commands?: {
    id: number;
    token: string;
    guild_id: string | null;
    action: string;
  }[];
  skill_commands?: {
    id: number;
    guild_id: string;
    action: string;
    args: Record<string, unknown>;
  }[];
  /** Pending guild workspace export requests (#193). */
  workspace_export_commands?: import("@hibana/shared/exports").WorkspaceExportCommand[];
  /** Scheduled actions per server (定時アクション). The dashboard writes
   *  them; absent before the API served any. Checked again where they run. */
  schedules?: Record<string, unknown>;
  /** Automations per server (自動アクション, #234), like `schedules`. */
  automations?: Record<string, unknown>;
  /** The external MCP servers registered on the dashboard (docs/mcp.md);
   *  absent before the API served any. This object is written to disk, so a
   *  server's key is not in it: see `mcpCredential`. Read with `mcpServers`. */
  mcp_servers?: unknown;
};
/** What the settings API last said about this month's budget (#89). */
export type BudgetState = {
  low: boolean;
  /** The remaining budget with today's estimate taken off; null when the API has no Admin API key. */
  remaining_after_today_usd: number | null;
  /** The threshold the API decided with, which an Administrator sets on the
   *  dashboard (#95). Absent when the API could not tell, or predates #95. */
  threshold_usd?: number;
  /** The billing month (`YYYY-MM`, #81) the API decided for. Absent when the
   *  API predates it. */
  month?: string;
  /** When the bot received the answer (epoch ms). */
  checked_at: number;
};

export class Runtime {
  snapshot: Snapshot = {
    guilds: {},
    user_contexts: {},
    user_overrides: {},
    blocked_users: [],
    user_roles: {},
    unpublished_presets: unpublishedPresetIds({}),
    premium_presets: premiumPresetIds({}),
  };
  private serial = new Serial();
  onChange?: (guildId?: string) => void;
  /** Called when the fallback starts or ends (#89). */
  onBudgetChange?: (state: BudgetState) => void;
  constructor(readonly config: Config) {}
  async load() {
    if (this.config.statePath) {
      // Restoring is not a change: stored conversations were written under
      // these settings, and reporting every guild here would clear them all
      // on each start (#59).
      const state = await readJson(this.config.statePath, this.snapshot);
      // A state file from before #161 has no app settings, and its server
      // rows still hold them: start them from what most servers have, as the
      // settings API does, before the rows are read without them.
      state.app_settings ??= initialAppSettings(
        Object.values(state.guilds ?? {}),
        this.defaultAppSettings(),
      );
      this.replace(state, false);
      if (!this.config.webApiUrl) this.withholdWorkspacePresets();
      await this.persist();
    }
  }
  /** Without the settings API the two preset lists are only ever what the
   *  state file holds: nothing on the bot publishes a preset or lifts its
   *  plan floor. A file written before the Anthropic Workspace presets existed
   *  (#76) names none of them, and would offer them to every member as soon as
   *  the key is set. They are put back as the catalog ships them; the stored
   *  state of every other preset is left as it is. */
  private withholdWorkspacePresets() {
    const workspace = new Set(
      MODEL_PRESETS.filter((p) => p.provider === WORKSPACE_PROVIDER).map(
        (p): string => p.id,
      ),
    );
    for (const [list, shipped] of [
      ["unpublished_presets", unpublishedPresetIds({})],
      ["premium_presets", premiumPresetIds({})],
    ] as const) {
      const stored = this.snapshot[list];
      const missing = shipped.filter(
        (id) => workspace.has(id) && !stored.includes(id),
      );
      if (missing.length) this.snapshot[list] = [...stored, ...missing];
    }
  }
  /** `notify: false` adopts a snapshot as the baseline that later ones are
   *  compared with, without reporting its guilds as changed. */
  replace(raw: Partial<Snapshot>, notify = true) {
    const previous = this.snapshot;
    const defaults = normalizeGuild(raw.defaults, this.defaultSettings());
    this.snapshot = {
      ...previous,
      ...raw,
      guilds: Object.fromEntries(
        Object.entries(raw.guilds ?? {}).map(([k, v]) => [
          k,
          normalizeGuild(v, defaults),
        ]),
      ),
      user_overrides: Object.fromEntries(
        Object.entries(raw.user_overrides ?? {}).map(([k, v]) => [
          k,
          normalizeUserOverride(v, defaults),
        ]),
      ),
    };
    for (const id of new Set([
      ...Object.keys(previous.guilds),
      ...Object.keys(this.snapshot.guilds),
    ])) {
      const a = previous.guilds[id],
        b = this.snapshot.guilds[id];
      if (
        notify &&
        JSON.stringify([
          a?.selection,
          a?.effort,
          a?.ultra_mode,
          a?.multi_agent,
        ]) !==
          JSON.stringify([
            b?.selection,
            b?.effort,
            b?.ultra_mode,
            b?.multi_agent,
          ])
      )
        this.onChange?.(id);
    }
  }
  /** A server's settings, or a DM's without an id. The settings that are
   *  one for every server and DM (#161) are `app()`. */
  guild(id?: string) {
    return normalizeGuild(
      id ? this.snapshot.guilds[id] : null,
      normalizeGuild(this.snapshot.defaults, this.defaultSettings()),
    );
  }
  /** The app settings (#161): temperature, exa, the thread history and its
   *  summary, the voice settings and the MCP URL, for every server and DM. */
  app(): AppSettings {
    return normalizeAppSettings(
      this.snapshot.app_settings,
      this.defaultAppSettings(),
    );
  }
  /** The bot's own environment, for a field the settings API has not sent. */
  private defaultAppSettings(): AppSettings {
    return {
      ...emptyAppSettings(),
      temperature: this.config.temperature,
      exa_mode: this.config.exaMode as AppSettings["exa_mode"],
      thread_history_max_age_secs: this.config.threadHistoryAge,
      thread_compaction_tokens: this.config.compactionTokens,
    };
  }
  async initializeGuild(id: string) {
    return this.serial.run(async () => {
      if (this.snapshot.guilds[id]) return;
      if (this.config.webApiUrl) {
        // An empty patch creates a concrete row without replacing an existing one.
        await this.remote(`/internal/guilds/${id}`, "PATCH", {});
        this.replace(
          (await this.remote("/internal/snapshot", "GET")) as Snapshot,
        );
      } else {
        this.snapshot.guilds[id] = this.guild(id);
        await this.persist();
      }
    });
  }
  defaultSettings(): GuildRow {
    return {
      ...emptyGuild(),
      selection: this.config.selection,
      effort: this.config.selection.effort ?? "default",
      ultra_mode: this.config.ultraMode || this.config.multiAgent,
      multi_agent: this.config.multiAgent,
      subagent_enabled: this.config.subagentEnabled,
      jev_enabled: this.config.jevEnabled,
      jev_task_enabled: this.config.jevTaskEnabled,
      suppress_embeds: this.config.suppressEmbeds,
      extra_triggers: [...this.config.extraTriggers],
    };
  }
  role(userId: string) {
    if ((process.env.WEB_ADMIN_IDS || "").split(",").includes(userId))
      return "administrator";
    return this.snapshot.user_roles[userId] || "free";
  }
  canSelect(preset: string, userId: string) {
    const id = canonicalPresetId(preset);
    const p = MODEL_PRESETS.find((p) => p.id === id);
    if (!p || p.provider === "grok_free") return false;
    return (
      !this.snapshot.unpublished_presets.includes(id) &&
      (!this.snapshot.premium_presets.includes(id) ||
        ["premium", "moderator", "administrator"].includes(
          this.role(userId),
        )) &&
      this.providerAvailable(p.provider)
    );
  }
  /** Whether this user's turns may run the preset. Picking a preset needs
   *  canSelect; the Premium floor applies to whoever saves a setting, so a
   *  preset a server selected serves every member (#35, #208). The auto
   *  preset covers the models it routes to. */
  canUse(preset: string, guildId: string | undefined, userId: string) {
    if (this.canSelect(preset, userId)) return true;
    const p = MODEL_PRESETS.find((p) => p.id === preset);
    const chosen = guildId ? this.guild(guildId).selection : undefined;
    const server =
      chosen &&
      MODEL_PRESETS.find(
        (x) => x.provider === chosen.provider && x.model === chosen.model,
      );
    return Boolean(
      p &&
      server &&
      (server.id === p.id ||
        (isAutoRoute(server) && p.provider === server.provider)) &&
      !this.snapshot.unpublished_presets.includes(p.id) &&
      this.providerAvailable(p.provider),
    );
  }
  available() {
    return MODEL_PRESETS.filter((p) => this.providerAvailable(p.provider)).map(
      (p) => p.id,
    );
  }
  providerAvailable(provider: string) {
    return provider === "chatgpt"
      ? Boolean(this.config.webApiUrl && this.snapshot.chatgpt_available)
      : Boolean(this.config.endpoints[provider]?.apiKey);
  }
  /** Records an answer of `/internal/budget`. Only an answer is recorded: a
   *  failed request leaves the last one in place (#89). */
  async setBudget(state: BudgetState) {
    const before = this.snapshot.budget;
    this.snapshot.budget = state;
    // Saved when the decision changes, not on every poll.
    if (before?.low !== state.low) {
      this.onBudgetChange?.(state);
      await this.persist();
    }
  }
  /** Whether the settings API last said this month's budget is low. The
   *  settings were switched to the fallback when it turned low (#121); a turn
   *  runs on what is stored, so this only decides the Discord notice. */
  budgetLow(): boolean {
    return this.snapshot.budget?.low === true;
  }
  /** The threshold of the last answer, for the Discord notice (#95). */
  budgetThreshold(): number {
    return (
      this.snapshot.budget?.threshold_usd ??
      DEFAULT_BUDGET_FALLBACK_THRESHOLD_USD
    );
  }
  /** The billing month of the last answer: the one the API named, or, from
   *  an API that names none, the one it was received in. */
  budgetMonth(): string | undefined {
    const budget = this.snapshot.budget;
    if (!budget) return undefined;
    return (
      budget.month ??
      billingMonth(new Date(budget.checked_at).toISOString().slice(0, 10))
    );
  }
  /** Takes the Discord notice of this billing month's switch for `place` (a
   *  guild ID, or `dm:<user ID>`): true only the first time, so a server is
   *  told once however many channels it has. The settings API switches once
   *  a billing month (#128), so neither the budget going back above the
   *  threshold and below it again nor a restart tells it again. Taken before
   *  anything is awaited, so two turns at once do not both post it. */
  async takeBudgetNotice(place: string): Promise<boolean> {
    const month = this.budgetMonth();
    if (!month) return false;
    const notice = this.snapshot.budget_notice;
    const told = notice?.month === month ? notice.told : [];
    if (told.includes(place)) return false;
    this.snapshot.budget_notice = { month, told: [...told, place] };
    await this.persist();
    return true;
  }
  /** The fallback the settings were switched to. A stored preset that was
   *  hidden since runs the default instead, as the settings API switches to
   *  it then (`budgetSwitchTarget`). */
  budgetFallback(): Selection {
    let fallback = parseBudgetFallback(this.snapshot.budget_fallback);
    if (this.snapshot.unpublished_presets.includes(fallback.preset))
      fallback = DEFAULT_BUDGET_FALLBACK;
    return budgetFallbackSelection(fallback);
  }
  /** Whether a turn's selection is what the switch writes (#121): the
   *  fallback, or, for an Anthropic API fallback, a Workspace preset of its
   *  model at its effort. Such a turn says so once a server a billing month
   *  while the budget is low (`takeBudgetNotice`). A model picked after the switch is not, and runs as
   *  picked without a notice. The bot does not know which rows the switch
   *  wrote: a server that was on the fallback already is told too, which a
   *  fallback of another provider (#146) makes likelier. */
  onBudgetFallback(selection: Selection): boolean {
    if (!this.budgetLow()) return false;
    const fallback = this.budgetFallback();
    const provider =
      selection.provider === fallback.provider ||
      (fallback.provider === BUDGET_PROVIDER &&
        selection.provider === WORKSPACE_PROVIDER);
    return (
      provider &&
      selection.model === fallback.model &&
      selection.effort === fallback.effort
    );
  }
  /** The server's Text Generation Model (#118), which summarizes its
   *  meeting recordings. A preset hidden since it was picked runs as the
   *  default, as the budget fallback does. The budget switch (#121) rewrites
   *  it with the other settings; nothing swaps it at request time. */
  textModel(guildId: string): Selection {
    let model = this.guild(guildId).text_model;
    if (this.snapshot.unpublished_presets.includes(model.preset))
      model = DEFAULT_TEXT_MODEL;
    return textModelSelection(model);
  }
  resolve(guildId?: string, userId?: string) {
    const guild = this.guild(guildId);
    // null on a personal field is デフォルト: follow this server, or the
    // process default in a DM. Only a stored non-null value overrides.
    const saved = userId ? this.snapshot.user_overrides[userId] : undefined;
    const user = saved ? normalizeUserOverride(saved) : emptyUserOverride();
    const pick = <T>(override: T | null | undefined, fallback: T): T =>
      override == null ? fallback : override;
    let selection = pick(user.selection, guild.selection!);
    const effort = pick(user.effort, guild.effort);
    const preset = MODEL_PRESETS.find(
      (p) => p.provider === selection.provider && p.model === selection.model,
    );
    // The Premium floor applies to whoever saves a setting (#35, #208): a
    // member without the plan keeps any preset the server picked, but not one
    // stored on their own row (e.g. after losing the plan).
    const shared = preset && user.selection == null && guildId;
    const unavailable =
      preset &&
      userId &&
      !shared &&
      this.snapshot.premium_presets.includes(preset.id) &&
      !["premium", "moderator", "administrator"].includes(this.role(userId));
    if (unavailable) selection = this.config.selection;
    else selection = { ...selection, effort: effort ?? selection.effort };
    // Resolved Multi still implies Ultra, including when only one of the two
    // switches was stored on the personal row.
    // An Anthropic Workspace session (#76) has none of Hibana's own
    // delegation, so the three switches resolve to off there, and `ultracode`
    // with them: no Workflow tool, no team, no forced xhigh.
    const workspace = harnessFor(selection) === "workspace";
    const storedMulti = pick(user.multi_agent, guild.multi_agent!);
    const stored = {
      subagent_enabled: pick(user.subagent_enabled, guild.subagent_enabled!),
      ultra_mode: storedMulti || pick(user.ultra_mode, guild.ultra_mode!),
      multi_agent: storedMulti,
    };
    const multiAgent = !workspace && storedMulti;
    const dm = this.snapshot.user_contexts[userId || ""];
    const context =
      user.context ??
      (guildId ? guild.context : dm ? normalizeContext(dm) : null);
    // The stored switches are kept; they apply again under another provider.
    const subagentEnabled =
      !workspace &&
      !subagentsUnsupported(selection.provider) &&
      stored.subagent_enabled;
    const ultraMode = !workspace && stored.ultra_mode;
    // Haiku Ultra: the session is created with Managed Agents' dynamic
    // workflows. It takes a stored Ultra on Haiku 5.5 and the same process
    // switches as Hibana's own workflows, so WORKFLOWS_ENABLED=false (or
    // tools or subagents off) stops it too.
    const workspaceUltra =
      workspace &&
      workflowsEnabled(this.config, stored) &&
      effectiveSubagentMode(stored, selection) === "ultra";
    return {
      ...guild,
      // One value for every server and DM (#161).
      ...this.app(),
      selection: selection as Selection,
      service_tier: pick(user.service_tier, guild.service_tier!),
      subagent_enabled: subagentEnabled,
      ultra_mode: ultraMode,
      multi_agent: multiAgent,
      // Whether this scope's turns run as Ultracode (xhigh + workflows);
      // selection keeps the stored effort.
      ultracode: ultracodeActive(this.config, {
        subagent_enabled: subagentEnabled,
        ultra_mode: ultraMode,
        multi_agent: multiAgent,
      }),
      multi_agent_roles: pick(user.multi_agent_roles, guild.multi_agent_roles!),
      subagent_model: pick(user.subagent_model, guild.subagent_model!),
      subagent_effort: pick(user.subagent_effort, guild.subagent_effort!),
      jev_enabled: pick(user.jev_enabled, guild.jev_enabled!),
      jev_task_enabled: pick(user.jev_task_enabled, guild.jev_task_enabled!),
      context,
      suppress_embeds: guild.suppress_embeds!,
      // Present for Workspace only, so what `/info` and `get_bot_settings`
      // print for every other provider is what it was.
      ...(workspace ? { workspace_ultra: workspaceUltra } : {}),
    };
  }
  async patch(guildId: string, raw: unknown, userId: string) {
    const patch = guildPatchSchema.parse(raw);
    if (
      patch.preset &&
      patch.preset !== "reset" &&
      !this.canSelect(patch.preset, userId)
    )
      throw new Error("This model is unavailable for your account");
    if (
      patch.subagent_model?.mode === "fixed" &&
      !this.canSelect(patch.subagent_model.preset, userId)
    )
      throw new Error("This subagent model is unavailable for your account");
    // Per-role Multi-Agent presets need the same plan/visibility check.
    for (const id of patchPresetIds({
      multi_agent_roles: patch.multi_agent_roles,
    }))
      if (!this.canSelect(id, userId))
        throw new Error("This subagent model is unavailable for your account");
    if (patch.text_model && !this.canSelect(patch.text_model.preset, userId))
      throw new Error("This text model is unavailable for your account");
    return this.serial.run(async () => {
      if (this.config.webApiUrl) {
        await this.remote(`/internal/guilds/${guildId}`, "PATCH", patch);
        const fresh = await this.remote("/internal/snapshot", "GET");
        this.replace(fresh as Snapshot);
      } else {
        const row = applyPatch(
          this.guild(guildId),
          patch,
          this.defaultSettings(),
        );
        const next = {
          ...this.snapshot,
          guilds: { ...this.snapshot.guilds, [guildId]: row },
        };
        this.replace(next);
        await this.persist();
      }
      return this.guild(guildId);
    });
  }
  /** Changes the app settings (#161). Moderators and Administrators only, as
   *  on the dashboard; the settings API trusts the bot to have checked. */
  async patchApp(raw: unknown, userId: string) {
    const patch = appSettingsPatchSchema.parse(raw);
    if (!["administrator", "moderator"].includes(this.role(userId)))
      throw new Error(
        "全体の設定を変えられるのは Moderator と Administrator だけです。",
      );
    return this.serial.run(async () => {
      if (this.config.webApiUrl) {
        await this.remote("/internal/app-settings", "PATCH", patch);
        this.replace(
          (await this.remote("/internal/snapshot", "GET")) as Snapshot,
        );
      } else {
        this.snapshot.app_settings = applyAppSettingsPatch(
          this.app(),
          patch,
          this.defaultAppSettings(),
        );
        await this.persist();
      }
      return this.app();
    });
  }
  async setContext(
    guildId: string | undefined,
    userId: string,
    raw: { text?: string; persona?: Persona; clear?: boolean },
  ) {
    if (guildId)
      return this.patch(
        guildId,
        {
          context_text: raw.text,
          persona: raw.persona,
          context_clear: raw.clear,
        },
        userId,
      );
    const patch = userOverridePatchSchema.parse({
      context_text: raw.text,
      persona: raw.persona,
      context_clear: raw.clear,
    });
    return this.serial.run(async () => {
      if (this.config.webApiUrl) {
        await this.remote(`/internal/users/${userId}/settings`, "PATCH", patch);
        this.replace(
          (await this.remote("/internal/snapshot", "GET")) as Snapshot,
        );
      } else {
        const row = applyUserOverridePatch(
          normalizeUserOverride(
            this.snapshot.user_overrides[userId],
            this.defaultSettings(),
          ),
          patch,
          this.defaultSettings(),
        );
        this.snapshot.user_overrides[userId] = row;
        await this.persist();
      }
    });
  }
  /** The registered MCP servers this Discord server may use. A direct message
   *  has none: a server is granted to Discord servers only. */
  mcpServers(guildId: string | undefined): McpSnapshotServer[] {
    const list = this.snapshot.mcp_servers;
    if (!guildId || !Array.isArray(list)) return [];
    return list.flatMap((raw) => {
      const server = mcpSnapshotServerSchema.safeParse(raw);
      return server.success && server.data.guild_ids.includes(guildId)
        ? [server.data]
        : [];
    });
  }
  /** Asks the settings API for one server's key. The caller keeps it for the
   *  one connection; it is never stored, on disk or in the snapshot. */
  async mcpCredential(
    server: { name: string; url: string },
    guildId: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!this.config.webApiUrl || !this.config.internalToken)
      throw new Error("MCP credentials require the settings API");
    const { token } = (await this.remote(
      `/internal/mcp-servers/${encodeURIComponent(server.name)}/credential`,
      "POST",
      { guild_id: guildId, url: server.url },
      signal,
    )) as { token?: unknown };
    if (token !== null && typeof token !== "string")
      throw new Error("Invalid MCP credential");
    return token;
  }
  async persist() {
    if (this.config.statePath)
      await atomicJson(this.config.statePath, this.snapshot);
  }
  async remote(
    path: string,
    method: string,
    body?: unknown,
    signal?: AbortSignal,
  ) {
    const res = await fetch(`${this.config.webApiUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.config.internalToken}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
        : AbortSignal.timeout(30000),
      redirect: "error",
    });
    if (!res.ok)
      throw new Error(`Settings API ${method} ${path}: HTTP ${res.status}`);
    return res.status === 204 ? {} : res.json();
  }
}

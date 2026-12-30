import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";
import {
  BUILTIN_TRIGGERS,
  catalogPremium,
  catalogPublished,
  effectiveMinRole,
  REASONING_EFFORTS,
  EXA_MODES,
  isPresetId,
  isPublished,
  parsePremiumOverrides,
  parseVisibilityOverrides,
  premiumPresetIds,
  SELECTABLE_PRESETS,
  unpublishedPresetIds,
} from "./catalog";
import {
  canAssignRole,
  canEditUserSettings,
  canManageAppSettings,
  canManageBudget,
  canManageUsers,
  canModerate,
  canSelectPreset,
  canViewAllGuilds,
  canViewAnalytics,
  canViewUsage,
  parseRole,
  rank,
  ROLES,
  rolesAssignableBy,
  type Role,
} from "./roles";
import {
  LOG_RETENTION_MS,
  parseLogEntry,
  parseLogQuery,
  type LogEntry,
} from "./audit";
import {
  authorizeUrl,
  canManageGuild,
  exchangeCode,
  fetchAutomationOptions,
  fetchBotGuilds,
  fetchGuildChannels,
  fetchGuildForums,
  fetchMe,
  fetchUserGuilds,
  intersectGuilds,
  type DiscordChannel,
  type DiscordGuild,
} from "./discord";
import {
  automationRoleIds,
  automationsSchema,
  type Automation,
  type AutomationOptions,
} from "@hibana/shared/automations";
import {
  scheduleAssetsReportSchema,
  schedulesSchema,
  type ScheduleAsset,
} from "@hibana/shared/schedules";
import {
  WORKSPACE_EXPORT_COOLDOWN_MS,
  WORKSPACE_EXPORT_MAX_ARCHIVE_BYTES,
  WORKSPACE_EXPORT_MAX_RAW_BYTES,
  WORKSPACE_EXPORT_TTL_MS,
  redactExportForViewer,
  workspaceExportAckSchema,
  workspaceExportRequestSchema,
} from "@hibana/shared/exports";
import {
  mcpServerCreateSchema,
  mcpServerPatchSchema,
} from "@hibana/shared/mcp";
import { cookieCrossOrigin, type WebEnv } from "./env";
import { McpServerError, McpServers } from "./mcp-servers";
import { randomUrlSafe, s256Challenge } from "./pkce";
import {
  parseSnapshotEtag,
  SnapshotHub,
  snapshotEtag,
  SSE_PING_MS,
  SSE_VERSION_WATCH_MS,
  type CachedSnapshot,
} from "./hub";
import {
  applyPatch,
  applyUserOverridePatch,
  appSettingsPatchSchema,
  emptyGuild,
  normalizeGuild,
  guildPatchSchema,
  patchPresetIds,
  subagentMode,
  userOverridePatchSchema,
} from "./settings";
import {
  appDefaults,
  isArtifactAction,
  loadAppSettings,
  patchAppSettings,
  type ArtifactAction,
  type ArtifactRow,
  type Store,
} from "./store";
import { guildId, guildSkills, skillAction, skillRow } from "./skills";
import {
  hashUser,
  usageHashKey,
  usageQuery,
  usageResponse,
  usageTurn,
  USAGE_RETENTION_DAYS,
} from "./usage";
import { ChatgptAccounts, ChatgptError } from "./chatgpt";
import {
  CostReport,
  CostReportError,
  MONTHLY_BUDGET_USD,
  parseMonth,
} from "./analytics";
import {
  BUDGET_FALLBACK_EFFORTS,
  DEFAULT_BUDGET_FALLBACK_THRESHOLD_USD,
  budgetFallbackSchema,
  budgetThresholdSchema,
  isBudgetFallbackPreset,
  parseBudgetFallback,
  parseBudgetThreshold,
} from "@hibana/shared/budget";
import { observeBudget } from "./budget-switch";

/**
 * What the dashboard saves (#89, #95): the fallback model and effort, and the
 * threshold. The threshold may be left out, which keeps the stored one, so a
 * page from before #95 saving the model does not reset it.
 */
const budgetFallbackPutSchema = budgetFallbackSchema.extend({
  threshold_usd: budgetThresholdSchema(MONTHLY_BUDGET_USD).optional(),
});

/** The threshold is apart from `budget_fallback`: the API decides, so the bot's
 *  snapshot does not carry it, and the snapshot keeps the shape older bots parse. */
const loadBudgetThreshold = async (store: Store) =>
  parseBudgetThreshold(
    await store.getMeta("budget_fallback_threshold"),
    MONTHLY_BUDGET_USD,
  );

async function loadSnapshot(
  store: Store,
  hub: SnapshotHub,
  knownVersion: number,
  adminIds: string[],
  mcpServers: McpServers,
  chatgpt?: ChatgptAccounts,
): Promise<CachedSnapshot> {
  const cached = hub.get();
  if (cached && cached.version === knownVersion) return cached;
  const app_settings = await loadAppSettings(store);
  const guilds = await store.allGuilds();
  const user_contexts = await store.allUserContexts();
  const user_overrides = await store.allUserOverrides();
  // Read-only for the bot. Deliberately **not** part of PUT /internal/snapshot:
  // that call replaces guilds/user_contexts wholesale, so round-tripping the
  // block list through the bot would let a stale bot process unban someone.
  const blocked_users = (await store.listBlocked()).map((b) => b.discord_id);
  const admin = new Set(adminIds);
  const user_roles = Object.fromEntries(
    (await store.listUsers()).map((u) => [
      u.discord_id,
      admin.has(u.discord_id) ? "administrator" : u.role,
    ]),
  );
  const unpublished_presets = unpublishedPresetIds(
    parseVisibilityOverrides(await store.getMeta("preset_visibility")),
  );
  const premium_presets = premiumPresetIds(
    parsePremiumOverrides(await store.getMeta("preset_premium")),
  );
  const budget_fallback = parseBudgetFallback(
    await store.getMeta("budget_fallback"),
  );
  const artifact_commands = (await store.listArtifactCommands()).map((c) => ({
    id: c.id,
    token: c.token,
    guild_id: c.guild_id,
    action: c.action,
  }));
  const skill_commands = (await store.listSkillCommands()).filter(
    (c) => c.result === null,
  );
  const workspace_export_commands = (await store.listWorkspaceExportCommands())
    .filter((c) => c.result === null)
    .sort((a, b) => a.id - b.id);
  const schedules = await store.allSchedules();
  const automations = await store.allAutomations();
  const mcp_servers = await mcpServers.snapshot();
  const versionAfter = await store.version();
  const body: CachedSnapshot = {
    version: versionAfter,
    guilds,
    user_contexts,
    user_overrides,
    blocked_users,
    user_roles,
    unpublished_presets,
    premium_presets,
    budget_fallback,
    app_settings,
    artifact_commands,
    skill_commands,
    workspace_export_commands,
    schedules,
    automations,
    mcp_servers,
    chatgpt_available: (await chatgpt?.available()) ?? false,
  };
  // Skip caching a torn read: a write between the loads and versionAfter
  // would pin old rows under the new version until the next bump.
  if (knownVersion === versionAfter) hub.set(body);
  return body;
}

export type AppHooks = {
  chatgptFetch?: typeof fetch;
  /** Stands in for Anthropic's Admin API (the cost report) in tests. */
  anthropicFetch?: typeof fetch;
  /** Clock for the cost report: which UTC day is "today", and its cache age. */
  now?: () => number;
  guildAccess?: (accessToken: string, guildId: string) => Promise<boolean>;
  /** With guildAccess: whether the user may also change the server's settings (#166). */
  guildManage?: (accessToken: string, guildId: string) => Promise<boolean>;
  /** The user's servers that the bot is in, with `owner` and `permissions` when known. */
  listGuilds?: (accessToken: string) => Promise<DiscordGuild[]>;
  /** Every guild the **bot** is in — what admins/mods see instead of the intersection. */
  listBotGuilds?: () => Promise<
    { id: string; name: string; icon: string | null }[]
  >;
  /** A server's text channels, in place of Discord's REST API. */
  listChannels?: (guildId: string) => Promise<DiscordChannel[]>;
  listForums?: (guildId: string) => Promise<DiscordChannel[]>;
  /** A server's roles, voice channels and emojis, in place of Discord's REST API. */
  automationOptions?: (guildId: string) => Promise<AutomationOptions>;
};

/** Why a list of automations may not be saved with the roles it names (#234).
 *  The bot checks them again before it acts: a role can change later. */
function refuseAutomationRoles(
  automations: Automation[],
  roles: AutomationOptions["roles"],
): string | null {
  const byId = new Map(roles.map((r) => [r.id, r]));
  for (const id of automations.flatMap(automationRoleIds)) {
    const role = byId.get(id);
    // @everyone is not in the list either.
    if (!role) return `ロール（${id}）がこのサーバーに見つかりません`;
    if (role.problem === "managed")
      return `ロール「${role.name}」は連携サービスが管理しているので、自動アクションでは扱えません`;
    if (role.problem)
      return `ロール「${role.name}」は管理系の権限を持つので、自動アクションでは扱えません`;
  }
  return null;
}

/** What the bot last reported of the asset files on its host. */
type StoredScheduleAssets = {
  at: number;
  guilds: Record<string, ScheduleAsset[]>;
};

function parseScheduleAssets(raw: string | null): StoredScheduleAssets | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredScheduleAssets>;
    const parsed = scheduleAssetsReportSchema.safeParse({
      guilds: value.guilds,
    });
    if (!parsed.success || typeof value.at !== "number") return null;
    return { at: value.at, guilds: parsed.data.guilds };
  } catch {
    return null;
  }
}

const BOT_APPLIED_SNAPSHOT_META = "bot_applied_snapshot";

/** Last snapshot version the running bot reported applying (#185). */
type BotAppliedSnapshot = { version: number; at: number };

function parseBotAppliedSnapshot(
  raw: string | null,
): BotAppliedSnapshot | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<BotAppliedSnapshot>;
    if (
      typeof value.version !== "number" ||
      !Number.isSafeInteger(value.version) ||
      value.version < 0 ||
      typeof value.at !== "number" ||
      !Number.isFinite(value.at) ||
      value.at < 0
    )
      return null;
    return { version: value.version, at: value.at };
  } catch {
    return null;
  }
}

/**
 * Records the snapshot version the bot applied without ever stepping backwards
 * across concurrent Vercel instances, and without bumping `snapshot_version`.
 */
async function recordBotAppliedSnapshot(
  store: Store,
  version: number,
  at: number,
): Promise<BotAppliedSnapshot> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const raw = await store.getMeta(BOT_APPLIED_SNAPSHOT_META);
    const current = parseBotAppliedSnapshot(raw);
    if (current && version < current.version) return current;
    const next: BotAppliedSnapshot = { version, at };
    if (
      await store.compareMeta(
        BOT_APPLIED_SNAPSHOT_META,
        raw,
        JSON.stringify(next),
      )
    )
      return next;
  }
  const latest = parseBotAppliedSnapshot(
    await store.getMeta(BOT_APPLIED_SNAPSHOT_META),
  );
  if (latest && latest.version >= version) return latest;
  const fallback: BotAppliedSnapshot = { version, at };
  await store.setMeta(BOT_APPLIED_SNAPSHOT_META, JSON.stringify(fallback));
  return fallback;
}

export function createApp(env: WebEnv, store: Store, hooks: AppHooks = {}) {
  const chatgpt = new ChatgptAccounts(
    store,
    env.sessionSecret,
    hooks.chatgptFetch,
  );
  const mcpServers = new McpServers(store, env.sessionSecret);
  const now = hooks.now ?? Date.now;
  const automationOptions =
    hooks.automationOptions ??
    ((guildId: string) => fetchAutomationOptions(env, guildId));
  const costReport = new CostReport(
    env.anthropicAdminKey,
    hooks.anthropicFetch,
    now,
  );
  const cross = cookieCrossOrigin(env);
  const cookieOpts = {
    httpOnly: true,
    path: "/",
    sameSite: (cross ? "none" : "lax") as "none" | "lax",
    // Cross-site cookies require Secure; HTTPS in production, localhost is same-site via Vite proxy.
    secure: cross || env.publicBaseUrl.startsWith("https://"),
    maxAge: 60 * 60 * 24 * 14,
  };
  // Public sites run on subdomains of the same registrable domain
  // (<token>.hsincode.com) and can set cookies for the parent domain. A
  // __Host- cookie must be Secure, host-only and Path=/, so they can neither
  // set nor overwrite it (#114). Plain HTTP (local dev) cannot use the prefix.
  const COOKIE = cookieOpts.secure ? "__Host-hibana_session" : "hibana_session";
  const dashboard = new URL(env.frontendOrigin).origin;

  const effectiveRole = (discordId: string, stored: Role): Role => {
    if (env.adminIds.includes(discordId)) return "administrator";
    return stored;
  };

  const cookieSid = (
    cookie: Record<string, { value?: unknown } | undefined>,
  ) => {
    const v = cookie[COOKIE]?.value;
    return typeof v === "string" && v.length > 0 ? v : undefined;
  };

  const requireSession = async (sid: string | undefined) => {
    if (!sid) return null;
    const sess = await store.getSession(sid);
    if (!sess || sess.expires_at < Date.now()) return null;
    const user = await store.getUser(sess.discord_id);
    if (!user) return null;
    return {
      ...user,
      role: effectiveRole(user.discord_id, user.role),
      access_token: sess.access_token,
      session_id: sid,
    };
  };

  const requireInternal = (auth: string | undefined) =>
    Boolean(env.internalToken) && auth === `Bearer ${env.internalToken}`;

  const botGuilds = () =>
    hooks.listBotGuilds ? hooks.listBotGuilds() : fetchBotGuilds(env);

  const hub = new SnapshotHub();
  const publish = async () => {
    hub.invalidate();
    hub.notify(await store.version());
  };

  const refuseMcpChange = async (
    cookie: unknown,
    set: { status?: number | string; headers: Record<string, unknown> },
  ) => {
    set.headers["cache-control"] = "no-store";
    const s = await requireSession(cookieSid(cookie as never));
    if (s && canManageAppSettings(s.role)) return null;
    set.status = s ? 403 : 401;
    return { error: s ? "forbidden" : "unauthorized" };
  };
  const mcpSaved = async () => {
    await publish();
    return {
      servers: await mcpServers.views(),
      snapshot_version: await store.version(),
    };
  };

  /**
   * One PATCH of a personal row: by its owner (`/api/me/settings`) or by an
   * Administrator / Moderator above them (`/api/users/:id/settings`, #175).
   * `role` is the row owner's either way. The bot drops a Premium preset from
   * the row of a user without the plan, whoever stored it, so the actor's
   * role must not let one in.
   */
  const patchUserOverride = async (id: string, role: Role, body: unknown) => {
    const parsed = userOverridePatchSchema.safeParse(body);
    if (!parsed.success) {
      return {
        status: 400,
        error: parsed.error.issues.map((i) => i.message).join("; "),
      } as const;
    }
    const gated = refuseRestrictedPatch(
      role,
      parsed.data,
      await loadPremium(store),
    );
    if (gated) return { status: 403, error: gated } as const;
    const hidden = refuseUnpublishedPatch(
      await loadUnpublished(store),
      parsed.data,
    );
    if (hidden) return { status: 403, error: hidden } as const;
    const next = applyUserOverridePatch(
      await store.getUserOverride(id),
      parsed.data,
      store.defaults,
    );
    await store.putUserOverride(id, next);
    await publish();
    return { status: 200, settings: next } as const;
  };

  /**
   * The user whose personal settings this session may open (#175). Reading
   * follows the rule for changing: the row holds the user's context text.
   * Only users in `users` (people who have signed in to the dashboard) can be
   * opened, so an ID that was never seen does not get a row made for it.
   */
  const settingsTarget = async (actor: Role, id: string) => {
    if (!canManageUsers(actor))
      return { status: 403, error: "forbidden" } as const;
    const user = await store.getUser(id);
    if (!user) return { status: 404, error: "user not found" } as const;
    const role = effectiveRole(user.discord_id, user.role);
    if (!canEditUserSettings(actor, role))
      return {
        status: 403,
        error: "cannot open this user's settings",
      } as const;
    return { status: 200, user, role } as const;
  };

  // Pruning on every ingest would add a DELETE to each bot flush; once an hour
  // is enough for a 30-day window and keeps the hot path a single INSERT batch.
  let lastPrune = 0;
  // Usage (#110): user IDs are kept as a keyed hash; the Administrators' are
  // left out of one of the user counts. Pruned once an hour like the log.
  const usageKey = usageHashKey(env.sessionSecret);
  const adminHashes = env.adminIds.map((id) => hashUser(usageKey, id));
  let lastUsagePrune = 0;

  return (
    new Elysia()
      .use(
        cors({
          origin: env.frontendOrigin,
          credentials: true,
        }),
      )
      // The browser attaches the session cookie to requests from any page,
      // public sites included (they count as the same site), and CORS only
      // hides the answer. A form post needs no preflight, so a mutation is
      // taken only from the dashboard. The bot's /internal routes use a token.
      .onRequest(({ request, set }) => {
        if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
        const path = new URL(request.url).pathname;
        if (!path.startsWith("/api/") && !path.startsWith("/auth/")) return;
        if (request.headers.get("origin") === dashboard) return;
        set.status = 403;
        return { error: "forbidden origin" };
      })
      .onError(({ code, error, set }) => {
        // No route matched. Elysia reports it here as NOT_FOUND; without this
        // branch it fell through to 500, so scans for files such as /.env
        // looked like server errors and set off the 5xx alert.
        if (code === "NOT_FOUND") {
          set.status = 404;
          return { error: "not found" };
        }
        if (
          error instanceof ChatgptError ||
          error instanceof CostReportError ||
          error instanceof McpServerError
        ) {
          set.status = error.status;
          return { error: error.message };
        }
        const msg = error instanceof Error ? error.message : String(error);
        if (
          msg.includes("required") ||
          msg.includes("unknown") ||
          msg.includes("invalid")
        ) {
          set.status = 400;
          return { error: msg };
        }
        set.status = 500;
        return { error: "internal error" };
      })
      .get("/healthz", () => "ok")
      // Not a secret: the repository is public and the commit is on GitHub.
      .get("/version", () => ({ commit: env.commit }))
      .group("/api/chatgpt", (app) =>
        app
          .onBeforeHandle(async ({ cookie, set }) => {
            set.headers["cache-control"] = "no-store";
            const s = await requireSession(cookieSid(cookie as never));
            if (!s) {
              set.status = 401;
              return { error: "unauthorized" };
            }
            if (!canManageUsers(s.role)) {
              set.status = 403;
              return { error: "forbidden" };
            }
          })
          .get("/accounts", async () => ({ accounts: await chatgpt.list() }))
          .post("/login", async ({ cookie }) =>
            chatgpt.start(cookieSid(cookie as never)!),
          )
          .post("/login/:id", async ({ cookie, params }) => {
            const result = await chatgpt.poll(
              cookieSid(cookie as never)!,
              params.id,
            );
            if (result.status === "complete") {
              await store.bumpVersion();
              await publish();
            }
            return result;
          })
          .patch("/accounts/:id", async ({ params, body, set }) => {
            const enabled = (body as { enabled?: unknown } | null)?.enabled;
            if (typeof enabled !== "boolean") {
              set.status = 400;
              return { error: "enabled boolean required" };
            }
            const result = await chatgpt.manage(params.id, enabled);
            await store.bumpVersion();
            await publish();
            return result;
          })
          .delete("/accounts/:id", async ({ params }) => {
            const result = await chatgpt.manage(params.id, null);
            await store.bumpVersion();
            await publish();
            return result;
          }),
      )
      .post("/internal/chatgpt/credential", async ({ headers, set }) => {
        set.headers["cache-control"] = "no-store";
        if (!requireInternal(headers.authorization)) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return chatgpt.credential();
      })
      .get("/auth/discord", async ({ set, redirect }) => {
        if (!env.discordClientId || !env.discordClientSecret) {
          set.status = 503;
          return {
            error:
              "Discord OAuth is not configured (DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET)",
          };
        }
        const state = randomUrlSafe(16);
        const verifier = randomUrlSafe(32);
        await store.putPending(state, verifier);
        const challenge = await s256Challenge(verifier);
        // Elysia 1.4: `set.redirect` is deprecated and a no-op through `.handle()`.
        return redirect(authorizeUrl(env, state, challenge));
      })
      .get(
        "/auth/discord/callback",
        async ({ query, set, cookie, redirect }) => {
          const code = String(query.code ?? "");
          const state = String(query.state ?? "");
          const verifier = await store.takePending(state);
          if (!code || !verifier) {
            set.status = 400;
            return { error: "invalid oauth callback" };
          }
          const tok = await exchangeCode(env, code, verifier);
          const me = await fetchMe(tok.access_token);
          await store.upsertUser({
            discord_id: me.id,
            username: me.global_name || me.username,
            avatar: me.avatar,
            // WEB_ADMIN_IDS is the only bootstrap Administrator. Everyone else
            // starts as Free (`DEFAULT_ROLE`); admins/mods promote from the dashboard.
            role: env.adminIds.includes(me.id) ? "administrator" : undefined,
          });
          const sid = randomUrlSafe(24);
          await store.putSession(
            sid,
            me.id,
            tok.access_token,
            Date.now() + tok.expires_in * 1000,
          );
          cookie[COOKIE]?.set({ value: sid, ...cookieOpts });
          return redirect(env.frontendOrigin.replace(/\/$/, "") + "/");
        },
      )
      .post("/auth/logout", async ({ cookie, set }) => {
        const sid = cookieSid(cookie as never);
        if (sid) await store.deleteSession(sid);
        // remove() leaves out Secure and Path, and the browser ignores a
        // __Host- cookie set without them.
        cookie[COOKIE]?.set({
          ...cookieOpts,
          value: "",
          maxAge: 0,
          expires: new Date(0),
        });
        set.status = 204;
      })
      .get("/api/me", async ({ cookie, set }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return {
          id: s.discord_id,
          username: s.username,
          avatar: s.avatar,
          role: s.role,
          can_manage_users: canManageUsers(s.role),
          can_moderate: canModerate(s.role),
          can_view_all_guilds: canViewAllGuilds(s.role),
          can_view_analytics: canViewAnalytics(s.role),
          can_view_usage: canViewUsage(s.role),
          can_manage_app_settings: canManageAppSettings(s.role),
        };
      })
      .get("/api/me/settings", async ({ cookie, set }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return {
          settings: await store.getUserOverride(s.discord_id),
          version: await store.version(),
        };
      })
      .patch("/api/me/settings", async ({ cookie, set, body }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const done = await patchUserOverride(s.discord_id, s.role, body);
        if (done.status !== 200) {
          set.status = done.status;
          return { error: done.error };
        }
        const version = await store.version();
        return {
          settings: done.settings,
          version,
          snapshot_version: version,
        };
      })
      .get("/api/catalog", async ({ cookie }) => {
        const raw = await store.getMeta("available_presets");
        let available = SELECTABLE_PRESETS.map((p) => p.id) as string[];
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as unknown;
            if (Array.isArray(parsed)) available = parsed.map(String);
          } catch {
            /* keep catalog default */
          }
        }
        const overrides = parseVisibilityOverrides(
          await store.getMeta("preset_visibility"),
        );
        const premium = parsePremiumOverrides(
          await store.getMeta("preset_premium"),
        );
        const s = await requireSession(cookieSid(cookie as never));
        // The bot advertises configured providers separately. Master account
        // availability is owned here and must update immediately after login.
        available = available.filter((id) => !id.startsWith("chatgpt-"));
        const hasChatgpt = await chatgpt.available();
        if (hasChatgpt)
          available.push(
            ...SELECTABLE_PRESETS.filter((p) => p.provider === "chatgpt").map(
              (p) => p.id,
            ),
          );
        const staff = s ? canManageUsers(s.role) : false;
        // Staff see unpublished rows so the /models admin page can toggle them.
        // Everyone else only gets currently public presets — the unreleased
        // SKUs stay out of the picker JSON until an admin publishes them.
        // `min_role` is the live floor after the Premium overlay (picker lock).
        const presets = SELECTABLE_PRESETS.filter((p) =>
          p.provider === "chatgpt"
            ? staff || hasChatgpt
            : staff || isPublished(p.id, overrides),
        ).map((p) => ({
          ...p,
          published: isPublished(p.id, overrides),
          min_role: effectiveMinRole(p.id, premium) ?? undefined,
        }));
        return {
          presets,
          efforts: REASONING_EFFORTS,
          exa: EXA_MODES,
          roles: ROLES,
          available_presets: available,
          // Built-in wake words. Guild extras / disabled live on the settings row.
          triggers: BUILTIN_TRIGGERS,
        };
      })
      .patch(
        "/api/catalog/presets/:id",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          if (!canManageUsers(s.role)) {
            set.status = 403;
            return { error: "forbidden" };
          }
          if (!isPresetId(params.id)) {
            set.status = 400;
            return { error: "unknown preset" };
          }
          const patch =
            body && typeof body === "object"
              ? (body as { published?: unknown; premium?: unknown })
              : {};
          const published = patch.published;
          const premiumFlag = patch.premium;
          if (
            typeof published !== "boolean" &&
            typeof premiumFlag !== "boolean"
          ) {
            set.status = 400;
            return { error: "published or premium boolean required" };
          }
          const overrides = parseVisibilityOverrides(
            await store.getMeta("preset_visibility"),
          );
          const premium = parsePremiumOverrides(
            await store.getMeta("preset_premium"),
          );
          // Store only deviations from the catalog default so a later catalog
          // change (new unpublished SKU / new Premium-floor preset) still applies
          // without a meta migration.
          if (typeof published === "boolean") {
            if (published === catalogPublished(params.id))
              delete overrides[params.id];
            else overrides[params.id] = published;
            await store.setMeta("preset_visibility", JSON.stringify(overrides));
          }
          if (typeof premiumFlag === "boolean") {
            if (premiumFlag === catalogPremium(params.id))
              delete premium[params.id];
            else premium[params.id] = premiumFlag;
            await store.setMeta("preset_premium", JSON.stringify(premium));
          }
          // Snapshot GET includes unpublished_presets / premium_presets; bump so
          // If-None-Match / SSE cannot 304 a stale picker list.
          await store.bumpVersion();
          await publish();
          const version = await store.version();
          return {
            id: params.id,
            published: isPublished(params.id, overrides),
            min_role: effectiveMinRole(params.id, premium),
            unpublished_presets: unpublishedPresetIds(overrides),
            premium_presets: premiumPresetIds(premium),
            version,
            snapshot_version: version,
          };
        },
      )
      .get("/api/users", async ({ cookie, set }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canManageUsers(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const users = await store.listUsers();
        const blocked = new Set(
          (await store.listBlocked()).map((b) => b.discord_id),
        );
        return {
          users: users.map((u) => ({
            ...u,
            role: effectiveRole(u.discord_id, u.role),
            blocked: blocked.has(u.discord_id),
            // Whether this session may open the row's personal settings (#175).
            can_edit_settings: canEditUserSettings(
              s.role,
              effectiveRole(u.discord_id, u.role),
            ),
          })),
          assignable: rolesAssignableBy(s.role),
        };
      })
      .patch("/api/users/:id", async ({ cookie, set, params, body }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canManageUsers(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        if (params.id === s.discord_id) {
          set.status = 403;
          return { error: "cannot change your own role" };
        }
        const nextRaw =
          body && typeof body === "object"
            ? (body as { role?: string }).role
            : undefined;
        const next = nextRaw ? parseRole(nextRaw) : null;
        if (!next) {
          set.status = 400;
          return { error: "unknown role" };
        }
        const target = await store.getUser(params.id);
        if (!target) {
          set.status = 404;
          return { error: "user not found" };
        }
        const targetRole = effectiveRole(target.discord_id, target.role);
        if (!canAssignRole(s.role, targetRole, next)) {
          set.status = 403;
          return { error: "cannot assign that role to this user" };
        }
        await store.setUserRole(params.id, next);
        await publish();
        const version = await store.version();
        return {
          ok: true,
          discord_id: params.id,
          role: next,
          version,
          snapshot_version: version,
        };
      })
      // Another user's personal settings (#175): the rows `/api/me/settings`
      // reads and writes, opened by an Administrator or Moderator for a user
      // of a weaker role. The PATCH body is the one `/api/me/settings` takes.
      .get("/api/users/:id/settings", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const target = await settingsTarget(s.role, params.id);
        if (target.status !== 200) {
          set.status = target.status;
          return { error: target.error };
        }
        return {
          user: {
            discord_id: target.user.discord_id,
            username: target.user.username,
            role: target.role,
          },
          settings: await store.getUserOverride(target.user.discord_id),
          version: await store.version(),
        };
      })
      .patch(
        "/api/users/:id/settings",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const target = await settingsTarget(s.role, params.id);
          if (target.status !== 200) {
            set.status = target.status;
            return { error: target.error };
          }
          const done = await patchUserOverride(
            target.user.discord_id,
            target.role,
            body,
          );
          if (done.status !== 200) {
            set.status = done.status;
            return { error: done.error };
          }
          const version = await store.version();
          return {
            settings: done.settings,
            version,
            snapshot_version: version,
          };
        },
      )
      .get("/api/guilds", async ({ cookie, set }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const mine = hooks.listGuilds
          ? await hooks.listGuilds(s.access_token)
          : intersectGuilds(
              await fetchUserGuilds(s.access_token),
              await fetchBotGuilds(env),
            );
        // Admin / moderator see every server the bot is in — including ones they
        // were never invited to. `member` tells the UI which are theirs so the
        // extra rows read as moderation scope, not as "you joined 200 servers".
        const all = canViewAllGuilds(s.role) ? await botGuilds() : mine;
        const mineIds = new Set(mine.map((g) => g.id));
        // Which of them the user may change (#166): every one for staff, else
        // their Discord permissions there. The all-artifacts page reads it.
        const manageIds = new Set(
          mine.filter((g) => canManageGuild(g)).map((g) => g.id),
        );
        const staff = canViewAllGuilds(s.role);
        const guilds = await Promise.all(
          all.map(async (g) => {
            const row = await store.getGuild(g.id);
            return {
              id: g.id,
              name: g.name,
              icon: g.icon,
              preset: row.selection?.model ?? null,
              // The model alone no longer names the provider: Anthropic
              // Workspace offers the models `anthropic` has (#76).
              provider: row.selection?.provider ?? null,
              // What the server list's tiles read beside the model (#204): the
              // saved effort, the one mode the three switches come to and
              // whether Jev decides. The dashboard derives the working values
              // from them as the server's own page does, without a request
              // per server.
              effort: row.effort ?? row.selection?.effort ?? null,
              subagent_mode: subagentMode(row),
              jev_enabled: row.jev_enabled,
              bot_disabled: row.bot_disabled,
              member: mineIds.has(g.id),
              can_manage: staff || manageIds.has(g.id),
            };
          }),
        );
        return { guilds };
      })
      .get("/api/guilds/:id/settings", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = await guildAccess(
          env,
          hooks,
          s.access_token,
          params.id,
          s.role,
        );
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        return {
          // Members may look; only those who manage the server may change it (#166).
          can_edit: access.manage,
          settings: await store.getGuild(params.id),
          version: await store.version(),
        };
      })
      .patch(
        "/api/guilds/:id/settings",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const access = await guildAccess(
            env,
            hooks,
            s.access_token,
            params.id,
            s.role,
          );
          if (!access.open) {
            set.status = 404;
            return { error: "guild not found" };
          }
          if (!access.manage) {
            set.status = 403;
            return { error: MANAGE_REQUIRED };
          }
          const parsed = guildPatchSchema.safeParse(body);
          if (!parsed.success) {
            set.status = 400;
            return {
              error: parsed.error.issues.map((i) => i.message).join("; "),
            };
          }
          const killSwitch = refuseKillSwitchPatch(s.role, parsed.data);
          if (killSwitch) {
            set.status = 403;
            return { error: killSwitch };
          }
          const gated = refuseRestrictedPatch(
            s.role,
            parsed.data,
            await loadPremium(store),
          );
          if (gated) {
            set.status = 403;
            return { error: gated };
          }
          const hidden = refuseUnpublishedPatch(
            await loadUnpublished(store),
            parsed.data,
          );
          if (hidden) {
            set.status = 403;
            return { error: hidden };
          }
          const next = applyPatch(
            await store.getGuild(params.id),
            parsed.data,
            store.defaults,
          );
          await store.putGuild(params.id, next);
          await publish();
          const version = await store.version();
          return {
            settings: next,
            version,
            snapshot_version: version,
          };
        },
      )
      .get("/api/guilds/:id/schedules", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = await guildAccess(
          env,
          hooks,
          s.access_token,
          params.id,
          s.role,
        );
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        const assets = parseScheduleAssets(
          await store.getMeta("schedule_assets"),
        );
        return {
          schedules: await store.getSchedules(params.id),
          assets: assets?.guilds[params.id] ?? [],
          assets_reported_at: assets?.at ?? null,
          can_edit: access.manage,
        };
      })
      .put(
        "/api/guilds/:id/schedules",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const access = await guildAccess(
            env,
            hooks,
            s.access_token,
            params.id,
            s.role,
          );
          if (!access.open) {
            set.status = 404;
            return { error: "guild not found" };
          }
          // Like every server setting, only those who manage the server
          // (#163, #166).
          if (!access.manage) {
            set.status = 403;
            return { error: MANAGE_REQUIRED };
          }
          const parsed = schedulesSchema.safeParse(
            body && typeof body === "object"
              ? (body as { schedules?: unknown }).schedules
              : undefined,
          );
          if (!parsed.success) {
            set.status = 400;
            return {
              error: parsed.error.issues
                .map((i) => `${i.path.join(".")}: ${i.message}`)
                .join("; "),
            };
          }
          await store.putSchedules(params.id, parsed.data);
          await publish();
          const version = await store.version();
          return {
            schedules: await store.getSchedules(params.id),
            version,
            snapshot_version: version,
          };
        },
      )
      .get("/api/guilds/:id/automations", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = await guildAccess(
          env,
          hooks,
          s.access_token,
          params.id,
          s.role,
        );
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        return {
          automations: await store.getAutomations(params.id),
          can_edit: access.manage,
        };
      })
      .put(
        "/api/guilds/:id/automations",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const access = await guildAccess(
            env,
            hooks,
            s.access_token,
            params.id,
            s.role,
          );
          if (!access.open) {
            set.status = 404;
            return { error: "guild not found" };
          }
          // Like every server setting, only those who manage the server
          // (#166, #234).
          if (!access.manage) {
            set.status = 403;
            return { error: MANAGE_REQUIRED };
          }
          const parsed = automationsSchema.safeParse(
            body && typeof body === "object"
              ? (body as { automations?: unknown }).automations
              : undefined,
          );
          if (!parsed.success) {
            set.status = 400;
            return {
              error: parsed.error.issues
                .map((i) => `${i.path.join(".")}: ${i.message}`)
                .join("; "),
            };
          }
          if (parsed.data.some((a) => automationRoleIds(a).length)) {
            let options: AutomationOptions;
            try {
              options = await automationOptions(params.id);
            } catch {
              // Not saved unchecked.
              set.status = 502;
              return {
                error:
                  "Discord からロールの一覧を取れず、確かめられないので保存していません",
              };
            }
            const refused = refuseAutomationRoles(parsed.data, options.roles);
            if (refused) {
              set.status = 400;
              return { error: refused };
            }
          }
          await store.putAutomations(params.id, parsed.data);
          await publish();
          const version = await store.version();
          return {
            automations: await store.getAutomations(params.id),
            version,
            snapshot_version: version,
          };
        },
      )
      .get(
        "/api/guilds/:id/automation-options",
        async ({ cookie, set, params }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          if (!(await guildOk(env, hooks, s.access_token, params.id, s.role))) {
            set.status = 404;
            return { error: "guild not found" };
          }
          try {
            return await automationOptions(params.id);
          } catch {
            set.status = 502;
            return { error: "could not list the server's roles" };
          }
        },
      )
      .put("/internal/schedule-assets", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const parsed = scheduleAssetsReportSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return { error: "invalid asset report" };
        }
        // Read by the dashboard only, so the snapshot is not bumped.
        await store.setMeta(
          "schedule_assets",
          JSON.stringify({ at: now(), guilds: parsed.data.guilds }),
        );
        return { ok: true };
      })
      .get("/internal/snapshot", async ({ request, set }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const version = await store.version();
        const inm = parseSnapshotEtag(request.headers.get("if-none-match"));
        if (inm !== null && inm === version) {
          return new Response(null, {
            status: 304,
            headers: { ETag: snapshotEtag(version) },
          });
        }
        const body = await loadSnapshot(
          store,
          hub,
          version,
          env.adminIds,
          mcpServers,
          chatgpt,
        );
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            ETag: snapshotEtag(body.version),
          },
        });
      })
      // Bot reports the snapshot version it finished applying and persisting (#185).
      .post("/internal/snapshot/ack", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const version =
          body && typeof body === "object"
            ? (body as { version?: unknown }).version
            : undefined;
        if (
          typeof version !== "number" ||
          !Number.isSafeInteger(version) ||
          version < 0
        ) {
          set.status = 400;
          return { error: "invalid version" };
        }
        const applied = await recordBotAppliedSnapshot(store, version, now());
        return {
          ok: true,
          applied_version: applied.version,
          applied_at: applied.at,
        };
      })
      // Dashboard short-polls this after saving to detect when the bot applied the change (#185).
      .get("/api/sync-status", async ({ cookie, set }) => {
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const [snapshot_version, rawApplied] = await Promise.all([
          store.version(),
          store.getMeta(BOT_APPLIED_SNAPSHOT_META),
        ]);
        const applied = parseBotAppliedSnapshot(rawApplied);
        return {
          snapshot_version,
          applied_version: applied?.version ?? null,
          applied_at: applied?.at ?? null,
        };
      })
      .get("/internal/events", ({ request, set }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const encoder = new TextEncoder();
        let unsub: (() => void) | undefined;
        let ping: ReturnType<typeof setInterval> | undefined;
        let watch: ReturnType<typeof setInterval> | undefined;
        let lastEmitted = -1;
        let closed = false;
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const send = (event: string, data: unknown) => {
              if (closed) return;
              try {
                controller.enqueue(
                  encoder.encode(
                    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
                  ),
                );
              } catch {
                closed = true;
              }
            };
            const emit = (nextVersion: number) => {
              if (nextVersion === lastEmitted) return;
              const first = lastEmitted < 0;
              lastEmitted = nextVersion;
              send(first ? "hello" : "update", { version: nextVersion });
            };
            emit(await store.version());
            unsub = hub.subscribe(emit);
            ping = setInterval(() => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(": ping\n\n"));
              } catch {
                closed = true;
              }
            }, SSE_PING_MS);
            watch = setInterval(() => {
              void store
                .version()
                .then(emit)
                .catch(() => {
                  /* next tick retries; do not tear the stream on a blip */
                });
            }, SSE_VERSION_WATCH_MS);
            const abort = () => {
              closed = true;
              unsub?.();
              if (ping) clearInterval(ping);
              if (watch) clearInterval(watch);
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            };
            request.signal.addEventListener("abort", abort);
          },
          cancel() {
            closed = true;
            unsub?.();
            if (ping) clearInterval(ping);
            if (watch) clearInterval(watch);
          },
        });
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          },
        });
      })
      .put("/internal/snapshot", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const raw =
          body && typeof body === "object"
            ? (body as Record<string, unknown>)
            : {};
        const guilds = raw.guilds;
        if (!guilds || typeof guilds !== "object" || Array.isArray(guilds)) {
          set.status = 400;
          return { error: "guilds object required" };
        }
        const normalized: Record<string, ReturnType<typeof emptyGuild>> = {};
        for (const [id, settings] of Object.entries(
          guilds as Record<string, unknown>,
        )) {
          if (!id || typeof settings !== "object" || settings === null)
            continue;
          normalized[id] = normalizeGuild(settings as object, store.defaults);
        }
        const userContexts: Record<
          string,
          { text: string; persona_override: boolean }
        > = {};
        const rawCtx = raw.user_contexts;
        if (rawCtx && typeof rawCtx === "object" && !Array.isArray(rawCtx)) {
          for (const [id, entry] of Object.entries(
            rawCtx as Record<string, unknown>,
          )) {
            if (!id || typeof entry !== "object" || entry === null) continue;
            const e = entry as { text?: unknown; persona_override?: unknown };
            const text = typeof e.text === "string" ? e.text : "";
            const persona_override = Boolean(e.persona_override);
            if (!text.trim() && !persona_override) continue;
            userContexts[id] = { text, persona_override };
          }
        }
        await store.replaceSnapshot(normalized, userContexts);
        await publish();
        return {
          version: await store.version(),
          n_guilds: Object.keys(normalized).length,
        };
      })
      .patch("/internal/guilds/:id", async ({ request, set, params, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const parsed = guildPatchSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return {
            error: parsed.error.issues.map((i) => i.message).join("; "),
          };
        }
        const next = applyPatch(
          await store.getGuild(params.id),
          parsed.data,
          store.defaults,
        );
        await store.putGuild(params.id, next);
        await publish();
        return {
          settings: next,
          version: await store.version(),
        };
      })
      .patch(
        "/internal/users/:id/settings",
        async ({ request, set, params, body }) => {
          if (
            !requireInternal(request.headers.get("authorization") ?? undefined)
          ) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          // Same snowflake rule as /api/blocked: a username here would write a row
          // the bot never looks up.
          if (!/^\d{5,25}$/.test(params.id)) {
            set.status = 400;
            return { error: "discord_id must be a snowflake" };
          }
          const parsed = userOverridePatchSchema.safeParse(body);
          if (!parsed.success) {
            set.status = 400;
            return {
              error: parsed.error.issues.map((i) => i.message).join("; "),
            };
          }
          const next = applyUserOverridePatch(
            await store.getUserOverride(params.id),
            parsed.data,
            store.defaults,
          );
          await store.putUserOverride(params.id, next);
          await publish();
          return { settings: next, version: await store.version() };
        },
      )
      // The app settings (#161): one value for every server and DM. Everyone
      // signed in may read them; Moderators and Administrators change them.
      .get("/api/app-settings", async ({ cookie, set }) => {
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return {
          settings: await loadAppSettings(store),
          // What a field returns to when it is reset (null in a PATCH).
          defaults: appDefaults(store),
          can_edit: canManageAppSettings(s.role),
        };
      })
      .patch("/api/app-settings", async ({ cookie, set, body }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canManageAppSettings(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const parsed = appSettingsPatchSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return {
            error: parsed.error.issues.map((i) => i.message).join("; "),
          };
        }
        const next = await patchAppSettings(store, parsed.data);
        if (!next) {
          set.status = 409;
          return { error: "the app settings changed meanwhile; try again" };
        }
        await publish();
        const version = await store.version();
        return { settings: next, version, snapshot_version: version };
      })
      // The bot's Discord commands of the same settings. The bot checks that
      // the member is a Moderator or an Administrator first, as it checks a
      // preset's plan before a server PATCH.
      .patch("/internal/app-settings", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const parsed = appSettingsPatchSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return {
            error: parsed.error.issues.map((i) => i.message).join("; "),
          };
        }
        const next = await patchAppSettings(store, parsed.data);
        if (!next) {
          set.status = 409;
          return { error: "the app settings changed meanwhile; try again" };
        }
        await publish();
        return { settings: next, version: await store.version() };
      })
      // The external MCP servers besides `mcp_url` (docs/mcp.md). Those who may
      // change the app settings change these; anyone else signed in is shown
      // the names and descriptions only. A key goes in and never comes out: no
      // answer has it, and only the editors are told whether there is one.
      .get("/api/mcp-servers", async ({ cookie, set }) => {
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canManageAppSettings(s.role))
          return { servers: await mcpServers.summaries(), can_edit: false };
        return {
          servers: await mcpServers.views(),
          can_edit: true,
          token_problem: mcpServers.tokenProblem,
        };
      })
      .post("/api/mcp-servers", async ({ cookie, set, body }) => {
        const refused = await refuseMcpChange(cookie, set);
        if (refused) return refused;
        const parsed = mcpServerCreateSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return {
            error: parsed.error.issues.map((i) => i.message).join("; "),
          };
        }
        await mcpServers.create(parsed.data);
        return mcpSaved();
      })
      .patch(
        "/api/mcp-servers/:name",
        async ({ cookie, set, params, body }) => {
          const refused = await refuseMcpChange(cookie, set);
          if (refused) return refused;
          const parsed = mcpServerPatchSchema.safeParse(body);
          if (!parsed.success) {
            set.status = 400;
            return {
              error: parsed.error.issues.map((i) => i.message).join("; "),
            };
          }
          await mcpServers.update(params.name, parsed.data);
          return mcpSaved();
        },
      )
      .delete("/api/mcp-servers/:name", async ({ cookie, set, params }) => {
        const refused = await refuseMcpChange(cookie, set);
        if (refused) return refused;
        await mcpServers.remove(params.name);
        return mcpSaved();
      })
      // Asked by the bot right before it connects, so the key stays out of the
      // snapshot, which the bot keeps on its disk.
      .post(
        "/internal/mcp-servers/:name/credential",
        async ({ headers, set, params, body }) => {
          set.headers["cache-control"] = "no-store";
          if (!requireInternal(headers.authorization)) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const raw = (body ?? {}) as { guild_id?: unknown; url?: unknown };
          return mcpServers.credential(
            params.name,
            String(raw.guild_id ?? ""),
            String(raw.url ?? ""),
          );
        },
      )
      .get("/api/blocked", async ({ cookie, set }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canModerate(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        return { blocked: await store.listBlocked() };
      })
      .post("/api/blocked", async ({ cookie, set, body }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canModerate(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const raw = (body ?? {}) as { discord_id?: unknown; reason?: unknown };
        const id = String(raw.discord_id ?? "").trim();
        // Snowflakes only: the bot matches on the numeric id, so a username here
        // would silently block nobody.
        if (!/^\d{5,25}$/.test(id)) {
          set.status = 400;
          return { error: "discord_id must be a snowflake" };
        }
        if (id === s.discord_id) {
          set.status = 403;
          return { error: "cannot block yourself" };
        }
        const target = await store.getUser(id);
        // Only guards accounts that exist here; an unknown id has no role to outrank.
        if (
          target &&
          rank(effectiveRole(target.discord_id, target.role)) <= rank(s.role)
        ) {
          set.status = 403;
          return { error: "cannot block that user" };
        }
        const reason =
          typeof raw.reason === "string" ? raw.reason.slice(0, 500) : null;
        await store.setBlocked({
          discord_id: id,
          username: target?.username ?? null,
          reason: reason && reason.trim() ? reason : null,
          blocked_by: s.discord_id,
          blocked_at: Date.now(),
        });
        await publish();
        return { ok: true, discord_id: id };
      })
      .delete("/api/blocked/:id", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canModerate(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        await store.unblock(params.id);
        await publish();
        return { ok: true, discord_id: params.id };
      })
      .get("/api/logs", async ({ cookie, set, query }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        // DM turns are in here, so this is admin/mod only — never guild-scoped.
        if (!canModerate(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        if (!env.logsEnabled) {
          return {
            logs: [],
            next: null,
            retention_days: Math.round(LOG_RETENTION_MS / 86_400_000),
            enabled: false,
          };
        }
        const q = parseLogQuery(query as Record<string, string | undefined>);
        const logs = await store.listLogs(q);
        // `next` is the keyset cursor for the following page; null = end of log.
        const next = logs.length === q.limit ? logs[logs.length - 1].id : null;
        return {
          logs,
          next,
          retention_days: Math.round(LOG_RETENTION_MS / 86_400_000),
          enabled: true,
        };
      })
      .get("/api/analytics/cost", async ({ cookie, set, query }) => {
        // Billing figures: never held by a shared cache or the browser's.
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canViewAnalytics(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        // Same shape as /api/logs when it is switched off: the page explains
        // what to set instead of showing an error.
        if (!costReport.configured) return { configured: false };
        const month = parseMonth(
          (query as Record<string, string | undefined>).month,
          now(),
        );
        if (!month) {
          set.status = 400;
          return { error: "month must be YYYY-MM and not in the future" };
        }
        return costReport.month(month);
      })
      // The running UTC day, estimated from the usage report (#85). Same
      // permission and caching as the cost report above.
      .get("/api/analytics/today", async ({ cookie, set }) => {
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canViewAnalytics(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        if (!costReport.configured) return { configured: false };
        return costReport.today();
      })
      // Turns, distinct users and published sites of a billing month (#110).
      // Counts only, for Administrators; the month is the cost report's.
      .get("/api/analytics/usage", async ({ cookie, set, query }) => {
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canViewUsage(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const at = now();
        const month = parseMonth(
          (query as Record<string, string | undefined>).month,
          at,
        );
        if (!month) {
          set.status = 400;
          return { error: "month must be YYYY-MM and not in the future" };
        }
        const current = month === parseMonth(undefined, at);
        const q = usageQuery(month, adminHashes, at);
        return usageResponse(month, current, q, await store.usageReport(q));
      })
      // The model Anthropic API turns switch to while the month's budget is
      // nearly spent, the threshold that switches them, and whether they do now
      // (#89, #95). Everyone who may read the cost may read this; Moderators
      // and Administrators change it, as the other app settings (#161).
      .get("/api/budget-fallback", async ({ cookie, set }) => {
        set.headers["cache-control"] = "no-store";
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canViewAnalytics(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const unpublished = await loadUnpublished(store);
        const threshold = await loadBudgetThreshold(store);
        // A failed status still shows the setting: the page says why instead.
        let status: unknown = { configured: false };
        if (costReport.configured) {
          try {
            status = await costReport.budget(threshold);
          } catch (e) {
            if (!(e instanceof CostReportError)) throw e;
            status = { configured: true, error: e.message };
          }
        }
        return {
          fallback: parseBudgetFallback(await store.getMeta("budget_fallback")),
          threshold_usd: threshold,
          // The range a threshold may be stored in (#95), for the form.
          threshold_range: {
            min_usd: 0,
            max_usd: MONTHLY_BUDGET_USD,
            default_usd: DEFAULT_BUDGET_FALLBACK_THRESHOLD_USD,
          },
          // Unpublished presets may not have a live wire id yet, so they are
          // not offered. One stored before it was hidden is listed so the
          // page can name it; the bot runs the default instead (runtime.ts).
          presets: SELECTABLE_PRESETS.filter((p) =>
            isBudgetFallbackPreset(p.id),
          ).map((p) => ({
            id: p.id,
            label: p.label,
            published: !unpublished.includes(p.id),
          })),
          efforts: BUDGET_FALLBACK_EFFORTS,
          can_edit: canManageBudget(s.role),
          status,
        };
      })
      .put("/api/budget-fallback", async ({ cookie, set, body }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!canManageBudget(s.role)) {
          set.status = 403;
          return { error: "forbidden" };
        }
        const parsed = budgetFallbackPutSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return {
            error: parsed.error.issues.map((i) => i.message).join("; "),
          };
        }
        const { threshold_usd, ...fallback } = parsed.data;
        if ((await loadUnpublished(store)).includes(fallback.preset)) {
          set.status = 400;
          return { error: "unpublished preset" };
        }
        if (threshold_usd !== undefined)
          await store.setMeta(
            "budget_fallback_threshold",
            JSON.stringify(threshold_usd),
          );
        await store.setMeta("budget_fallback", JSON.stringify(fallback));
        // The snapshot carries the model to the bot; bump so it is not answered
        // 304. The threshold reaches it through `/internal/budget` instead.
        await store.bumpVersion();
        await publish();
        const version = await store.version();
        return {
          fallback,
          threshold_usd: await loadBudgetThreshold(store),
          version,
          snapshot_version: version,
        };
      })
      // The bot asks this every few minutes (#89). It has no Admin API key: the
      // decision is made here, from the same figures the page shows and the
      // threshold stored on it (#95).
      .get("/internal/budget", async ({ request, set }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!costReport.configured) return { configured: false };
        // A CostReportError becomes its status (502/429) in onError; the bot
        // keeps the last answer it had, and the switch mark stays as it was.
        const status = await costReport.budget(
          await loadBudgetThreshold(store),
        );
        // Gone below the threshold: the stored settings are switched once a
        // billing month (#121, #128). The bot reads them from the snapshot,
        // like any change.
        const switched = await observeBudget(
          store,
          status.low,
          status.month,
          await loadUnpublished(store),
        );
        if (switched) {
          console.info("Budget switch:", JSON.stringify(switched));
          if (switched.guilds || switched.users) await publish();
        }
        return status;
      })
      .post("/internal/logs", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const raw = (body ?? {}) as { entries?: unknown };
        const list = Array.isArray(raw.entries) ? raw.entries : [];
        const entries = list
          .map(parseLogEntry)
          .filter((e): e is LogEntry => e !== null);
        // Every turn counts toward the usage (#110), whether or not the
        // conversation itself is kept. A failure here only loses the count:
        // the bot does not wait for this answer, and the log still goes in.
        try {
          if (entries.length)
            await store.recordUsage(entries.map((e) => usageTurn(e, usageKey)));
          const at = now();
          if (at - lastUsagePrune > 3_600_000) {
            lastUsagePrune = at;
            await store.pruneUsage(
              Math.floor(at / 86_400_000) - USAGE_RETENTION_DAYS,
            );
          }
        } catch (e) {
          console.error(
            "Usage not recorded:",
            e instanceof Error ? e.message : String(e),
          );
        }
        if (!env.logsEnabled) {
          return { ok: true, n: 0, enabled: false };
        }
        if (entries.length) await store.appendLogs(entries);
        const loggedAt = Date.now();
        if (loggedAt - lastPrune > 3_600_000) {
          lastPrune = loggedAt;
          await store.pruneLogs(loggedAt - LOG_RETENTION_MS);
        }
        return { ok: true, n: entries.length, enabled: true };
      })
      .post("/internal/capabilities", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const presets =
          body && typeof body === "object"
            ? (body as { available_presets?: string[] }).available_presets
            : undefined;
        await store.setMeta(
          "available_presets",
          JSON.stringify(Array.isArray(presets) ? presets : []),
        );
        return { ok: true };
      })
      .post("/internal/skills/chunk", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const raw = body as {
          id?: unknown;
          index?: unknown;
          total?: unknown;
          data?: unknown;
        };
        if (
          !raw ||
          typeof raw.id !== "string" ||
          !/^[a-f0-9]{16}$/.test(raw.id) ||
          !Number.isInteger(raw.index) ||
          !Number.isInteger(raw.total) ||
          Number(raw.total) < 1 ||
          Number(raw.total) > 128 ||
          Number(raw.index) < 0 ||
          Number(raw.index) >= Number(raw.total) ||
          typeof raw.data !== "string" ||
          raw.data.length > 256000 ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(raw.data)
        ) {
          set.status = 400;
          return { error: "invalid skill chunk" };
        }
        // Bounded staging slots survive Vercel isolates; publish only a complete upload.
        await store.setMeta(
          `skill_upload_${raw.index}`,
          JSON.stringify({ id: raw.id, data: raw.data }),
        );
        if (Number(raw.index) === Number(raw.total) - 1) {
          const parts = await Promise.all(
            Array.from({ length: Number(raw.total) }, (_, i) =>
              store.getMeta(`skill_upload_${i}`),
            ),
          );
          const buffers: Buffer[] = [];
          for (const part of parts) {
            const chunk = JSON.parse(part ?? "null") as {
              id: string;
              data: string;
            } | null;
            if (!chunk || chunk.id !== raw.id) {
              set.status = 409;
              return { error: "incomplete skill upload" };
            }
            buffers.push(Buffer.from(chunk.data, "base64"));
          }
          let catalog: unknown;
          try {
            catalog = JSON.parse(Buffer.concat(buffers).toString("utf8"));
          } catch {
            set.status = 400;
            return { error: "invalid skill JSON" };
          }
          const parsed = skillRow.array().max(10000).safeParse(catalog);
          if (!parsed.success) {
            set.status = 400;
            return { error: "invalid skill catalog" };
          }
          await store.replaceSkills(parsed.data);
        }
        return { ok: true };
      })
      .post("/internal/skills", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const parsed = skillRow
          .array()
          .max(10000)
          .safeParse((body as { skills?: unknown })?.skills);
        if (!parsed.success) {
          set.status = 400;
          return { error: "invalid skill catalog" };
        }
        await store.replaceSkills(parsed.data);
        return { ok: true };
      })
      .get("/internal/skills/commands", async ({ request, set }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        return (await store.listSkillCommands()).filter(
          (c) => c.result === null,
        );
      })
      .post("/internal/skills/ack", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const raw = body as { id?: unknown; result?: unknown };
        if (
          !Number.isSafeInteger(raw?.id) ||
          Number(raw.id) < 1 ||
          !raw.result ||
          typeof raw.result !== "object" ||
          Array.isArray(raw.result)
        ) {
          set.status = 400;
          return { error: "invalid acknowledgement" };
        }
        await store.ackSkillCommand(
          Number(raw.id),
          raw.result as Record<string, unknown>,
        );
        await publish();
        return { ok: true };
      })
      .get("/api/guilds/:id/skills", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = guildId.safeParse(params.id).success
          ? await guildAccess(env, hooks, s.access_token, params.id, s.role)
          : { open: false, manage: false };
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        return {
          can_edit: access.manage,
          skills: guildSkills(await store.listSkills(), params.id),
          commands: (await store.listSkillCommands()).filter(
            (c) => c.guild_id === params.id,
          ),
        };
      })
      .post("/api/guilds/:id/skills", async ({ cookie, set, params, body }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = guildId.safeParse(params.id).success
          ? await guildAccess(env, hooks, s.access_token, params.id, s.role)
          : { open: false, manage: false };
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        // An import changes this server only: the source just has to open (#166).
        if (!access.manage) {
          set.status = 403;
          return { error: MANAGE_REQUIRED };
        }
        const parsed = skillAction.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return { error: "invalid skill action" };
        }
        const { action, ...args } = parsed.data;
        const rows = await store.listSkills();
        const existing = guildSkills(rows, params.id).find(
          (r) => r.name === args.name,
        );
        if (action === "import") {
          const source = (parsed.data as { source_guild_id: string })
            .source_guild_id;
          if (!(await guildOk(env, hooks, s.access_token, source, s.role))) {
            set.status = 404;
            return { error: "source guild not found" };
          }
          if (
            !rows.some(
              (r) =>
                r.guild_id === source && r.name === args.name && !r.builtin,
            )
          ) {
            set.status = 404;
            return { error: "source skill not found" };
          }
        }
        if ((action === "create" || action === "import") && existing) {
          set.status = 409;
          return { error: "skill already exists" };
        }
        if ((action === "enabled" || action === "delete") && !existing) {
          set.status = 404;
          return { error: "skill not found" };
        }
        if (action === "delete" && existing?.builtin) {
          set.status = 400;
          return { error: "builtin skills cannot be deleted" };
        }
        const command = await store.enqueueSkillCommand(
          params.id,
          action,
          args,
        );
        await publish();
        return { ok: true, command };
      })
      .post("/internal/artifacts", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const raw =
          body && typeof body === "object"
            ? (body as { sites?: unknown }).sites
            : null;
        const list = Array.isArray(raw) ? raw : [];
        const sites = list
          .map(parseArtifactSite)
          .filter((s): s is ArtifactRow => s !== null);
        await store.replaceArtifacts(sites);
        return { ok: true, n: sites.length };
      })
      .post("/internal/artifacts/ack", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const raw =
          body && typeof body === "object"
            ? (body as { ids?: unknown }).ids
            : null;
        const ids = Array.isArray(raw)
          ? raw
              .map((x) => Number(x))
              .filter((n) => Number.isInteger(n) && n > 0)
          : [];
        const n = await store.ackArtifactCommands(ids);
        if (n) await publish();
        return { ok: true, n };
      })
      .get("/api/artifacts", async ({ cookie, set }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const allowed = await accessibleGuildIds(
          env,
          hooks,
          s.access_token,
          s.role,
        );
        const [sites, commands] = await Promise.all([
          store.listArtifacts(),
          store.listArtifactCommands(),
        ]);
        return {
          sites: decorateArtifacts(
            sites.filter((row) => row.guild_id && allowed.has(row.guild_id)),
            commands,
          ),
        };
      })
      .get("/api/guilds/:id/artifacts", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = await guildAccess(
          env,
          hooks,
          s.access_token,
          params.id,
          s.role,
        );
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        const [sites, commands] = await Promise.all([
          store.listArtifacts(params.id),
          store.listArtifactCommands(),
        ]);
        return {
          can_edit: access.manage,
          sites: decorateArtifacts(sites, commands),
        };
      })
      .patch(
        "/api/guilds/:id/artifacts/:token",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const access = await guildAccess(
            env,
            hooks,
            s.access_token,
            params.id,
            s.role,
          );
          if (!access.open) {
            set.status = 404;
            return { error: "guild not found" };
          }
          if (!access.manage) {
            set.status = 403;
            return { error: MANAGE_REQUIRED };
          }
          const action = parseArtifactAction(body);
          if (!action) {
            set.status = 400;
            return { error: "action must be month, permanent, or unpermanent" };
          }
          const token = String(params.token ?? "").trim();
          if (!isArtifactToken(token)) {
            set.status = 400;
            return { error: "invalid site token" };
          }
          const site = await store.getArtifact(token);
          if (!site || site.guild_id !== params.id) {
            set.status = 404;
            return { error: "artifact not found" };
          }
          // The room for recordings' audio assumes each lives three days.
          if (site.retention === "recording") {
            set.status = 409;
            return { error: "録音は延命・永久化できません" };
          }
          const cmd = await store.enqueueArtifactCommand(
            token,
            params.id,
            action,
          );
          await publish();
          return { ok: true, pending: cmd.action, token };
        },
      )
      .post("/internal/exports/ack", async ({ request, set, body }) => {
        if (
          !requireInternal(request.headers.get("authorization") ?? undefined)
        ) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const parsed = workspaceExportAckSchema.safeParse(body);
        if (!parsed.success) {
          set.status = 400;
          return { error: "invalid export acknowledgement" };
        }
        await store.ackWorkspaceExportCommand(
          parsed.data.id,
          parsed.data.result,
        );
        await publish();
        return { ok: true };
      })
      .get("/api/guilds/:id/exports", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        const access = guildId.safeParse(params.id).success
          ? await guildAccess(env, hooks, s.access_token, params.id, s.role)
          : { open: false, manage: false };
        if (!access.open) {
          set.status = 404;
          return { error: "guild not found" };
        }
        const commands = await store.listWorkspaceExportCommands(params.id);
        return {
          can_edit: access.manage,
          exports: commands.map((c) => redactExportForViewer(c, access.manage)),
          limits: {
            max_raw_bytes: WORKSPACE_EXPORT_MAX_RAW_BYTES,
            max_archive_bytes: WORKSPACE_EXPORT_MAX_ARCHIVE_BYTES,
            ttl_secs: Math.floor(WORKSPACE_EXPORT_TTL_MS / 1000),
            cooldown_secs: Math.floor(WORKSPACE_EXPORT_COOLDOWN_MS / 1000),
          },
        };
      })
      .post(
        "/api/guilds/:id/exports",
        async ({ cookie, set, params, body }) => {
          const s = await requireSession(cookieSid(cookie as never));
          if (!s) {
            set.status = 401;
            return { error: "unauthorized" };
          }
          const access = guildId.safeParse(params.id).success
            ? await guildAccess(env, hooks, s.access_token, params.id, s.role)
            : { open: false, manage: false };
          if (!access.open) {
            set.status = 404;
            return { error: "guild not found" };
          }
          if (!access.manage) {
            set.status = 403;
            return { error: MANAGE_REQUIRED };
          }
          const parsed = workspaceExportRequestSchema.safeParse(body ?? {});
          if (!parsed.success) {
            set.status = 400;
            return { error: "invalid export request" };
          }
          const recent = await store.listWorkspaceExportCommands(params.id);
          if (recent.some((c) => c.result === null)) {
            set.status = 409;
            return {
              error:
                "このサーバーのエクスポートを準備中です。完了するまで待ってください。",
            };
          }
          const latest = recent[0];
          const currentNow = now();
          if (
            latest &&
            currentNow - latest.created_at < WORKSPACE_EXPORT_COOLDOWN_MS
          ) {
            const retryAfter = Math.ceil(
              (WORKSPACE_EXPORT_COOLDOWN_MS -
                (currentNow - latest.created_at)) /
                1000,
            );
            set.status = 429;
            set.headers["retry-after"] = String(Math.max(1, retryAfter));
            return {
              error: `連続して実行できません。${Math.max(1, retryAfter)} 秒後に再試行してください。`,
              retry_after_secs: Math.max(1, retryAfter),
            };
          }
          const command = await store.enqueueWorkspaceExportCommand(
            params.id,
            parsed.data.include_settings,
            currentNow,
          );
          await publish();
          return { ok: true, command };
        },
      )
      .post("/api/guilds/:id/clear", unavailable)
      .post("/api/guilds/:id/retry", unavailable)
      .get("/api/guilds/:id/context", unavailable)
      .get("/api/guilds/:id/channels", async ({ cookie, set, params }) => {
        const s = await requireSession(cookieSid(cookie as never));
        if (!s) {
          set.status = 401;
          return { error: "unauthorized" };
        }
        if (!(await guildOk(env, hooks, s.access_token, params.id, s.role))) {
          set.status = 404;
          return { error: "guild not found" };
        }
        try {
          const channels = hooks.listChannels
            ? await hooks.listChannels(params.id)
            : await fetchGuildChannels(env, params.id);
          // Apart from `channels`, which are the ones a post can go to.
          const forums = hooks.listForums
            ? await hooks.listForums(params.id)
            : hooks.listChannels
              ? []
              : await fetchGuildForums(env, params.id);
          return { channels, forums };
        } catch {
          set.status = 502;
          return { error: "could not list the server's channels" };
        }
      })
      .get("/api/vpn/status", unavailable)
      .get("/api/github/status", unavailable)
  );
}

async function loadUnpublished(store: Store): Promise<string[]> {
  return unpublishedPresetIds(
    parseVisibilityOverrides(await store.getMeta("preset_visibility")),
  );
}

async function loadPremium(store: Store): Promise<Record<string, boolean>> {
  return parsePremiumOverrides(await store.getMeta("preset_premium"));
}

/** Reject a PATCH that picks a Premium-floor preset without the plan. */
function refuseRestrictedPatch(
  role: Role,
  patch: Parameters<typeof patchPresetIds>[0],
  premium: Record<string, boolean>,
): string | null {
  // Includes per-role Multi-Agent presets, not only the main/common ones.
  for (const id of patchPresetIds(patch)) {
    const min = parseRole(effectiveMinRole(id, premium) ?? "");
    if (min && !canSelectPreset(role, min)) {
      return `preset \`${id}\` is Premium / Moderator / Administrator only`;
    }
  }
  return null;
}

/** Unpublished presets stay in the catalog so launch is a toggle, not a deploy. */
function refuseUnpublishedPatch(
  unpublished: string[],
  patch: Parameters<typeof patchPresetIds>[0],
): string | null {
  for (const id of patchPresetIds(patch)) {
    if (unpublished.includes(id)) {
      return `preset \`${id}\` is unpublished`;
    }
  }
  return null;
}

async function guildOk(
  env: WebEnv,
  hooks: AppHooks,
  accessToken: string,
  guildId: string,
  role: Role,
): Promise<boolean> {
  return (await guildAccess(env, hooks, accessToken, guildId, role)).open;
}

/** Refusal of a server settings write by someone who may only look (#166). */
const MANAGE_REQUIRED = "Manage Server permission required";

/**
 * Whether the user may open a server's settings (`open`: a member, or an
 * Administrator / Moderator for any server the bot is in) and change them
 * (`manage`, #166): Discord's Manage Server or Administrator there, its owner,
 * or an Administrator / Moderator. One read of the user's guild list answers
 * both, so a second call cannot be rate limited into a wrong "no".
 */
async function guildAccess(
  env: WebEnv,
  hooks: AppHooks,
  accessToken: string,
  guildId: string,
  role: Role,
): Promise<{ open: boolean; manage: boolean }> {
  const staff = canViewAllGuilds(role);
  // Moderation scope: an admin/mod may open any server the bot is in, even one
  // they do not share. Everyone else still needs the OAuth intersection.
  // A failed bot-guild fetch falls through to the member check rather than
  // returning false, so a Discord hiccup cannot lock an admin out of a server
  // they are actually in.
  if (staff) {
    try {
      const bot = hooks.listBotGuilds
        ? await hooks.listBotGuilds()
        : await fetchBotGuilds(env);
      if (bot.some((g) => g.id === guildId))
        return { open: true, manage: true };
    } catch {
      /* fall through to the member check */
    }
  }
  if (hooks.guildAccess) {
    const open = await hooks.guildAccess(accessToken, guildId);
    if (!open) return { open, manage: false };
    const manage =
      staff ||
      (hooks.guildManage
        ? await hooks.guildManage(accessToken, guildId)
        : false);
    return { open, manage };
  }
  try {
    const [userG, botG] = await Promise.all([
      fetchUserGuilds(accessToken),
      fetchBotGuilds(env),
    ]);
    const guild = intersectGuilds(userG, botG).find((g) => g.id === guildId);
    return {
      open: Boolean(guild),
      manage: Boolean(guild && (staff || canManageGuild(guild))),
    };
  } catch {
    return { open: false, manage: false };
  }
}

/**
 * Stopping or resuming the bot for a whole server is a moderation power
 * (`canModerate`, decision record #64). The refusal covers the whole request,
 * so a mixed PATCH is never half-saved.
 */
function refuseKillSwitchPatch(
  role: Role,
  patch: { bot_disabled?: boolean },
): string | null {
  return patch.bot_disabled !== undefined && !canModerate(role)
    ? "only a moderator or administrator can stop or resume the bot for a server"
    : null;
}

function unavailable({ set }: { set: { status?: number | string } }) {
  set.status = 503;
  return { error: "bot control plane unavailable" };
}

function isArtifactToken(token: string): boolean {
  return token.length > 0 && token.length <= 64 && /^[0-9a-fA-F]+$/.test(token);
}

function parseArtifactAction(body: unknown): ArtifactAction | null {
  if (!body || typeof body !== "object") return null;
  const raw = (body as { action?: unknown }).action;
  if (typeof raw !== "string") return null;
  const mapped =
    raw === "pin"
      ? "permanent"
      : raw === "unpin"
        ? "unpermanent"
        : raw.trim().toLowerCase();
  return isArtifactAction(mapped) ? mapped : null;
}

function parseArtifactSite(raw: unknown): ArtifactRow | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const token = typeof o.token === "string" ? o.token.trim() : "";
  if (!isArtifactToken(token)) return null;
  const url = typeof o.url === "string" ? o.url.trim() : "";
  if (!url) return null;
  const channel_id = typeof o.channel_id === "string" ? o.channel_id : "";
  if (!channel_id) return null;
  const retentionRaw = typeof o.retention === "string" ? o.retention : "ttl";
  const retention: ArtifactRow["retention"] =
    retentionRaw === "month" ||
    retentionRaw === "permanent" ||
    retentionRaw === "recording"
      ? retentionRaw
      : "ttl";
  const num = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    token,
    guild_id: typeof o.guild_id === "string" && o.guild_id ? o.guild_id : null,
    channel_id,
    url,
    source_path: typeof o.source_path === "string" ? o.source_path : "",
    created_at_unix: num(o.created_at_unix),
    updated_at_unix: o.updated_at_unix == null ? null : num(o.updated_at_unix),
    expires_at_unix: num(o.expires_at_unix),
    retention,
    bytes: num(o.bytes),
    file_count: num(o.file_count),
  };
}

function decorateArtifacts(
  sites: ArtifactRow[],
  commands: { token: string; action: string }[],
) {
  const now = Math.floor(Date.now() / 1000);
  const pending = new Map<string, string>();
  for (const c of commands) pending.set(c.token, c.action);
  return sites
    .filter(
      (s) =>
        s.retention === "permanent" ||
        s.expires_at_unix === 0 ||
        s.expires_at_unix > now,
    )
    .sort((a, b) => b.created_at_unix - a.created_at_unix)
    .map((s) => ({
      ...s,
      permanent: s.retention === "permanent",
      pending: pending.get(s.token) ?? null,
    }));
}

async function accessibleGuildIds(
  env: WebEnv,
  hooks: AppHooks,
  accessToken: string,
  role: Role,
): Promise<Set<string>> {
  const mine = hooks.listGuilds
    ? await hooks.listGuilds(accessToken)
    : intersectGuilds(
        await fetchUserGuilds(accessToken),
        await fetchBotGuilds(env),
      );
  if (!canViewAllGuilds(role)) return new Set(mine.map((g) => g.id));
  try {
    const all = hooks.listBotGuilds
      ? await hooks.listBotGuilds()
      : await fetchBotGuilds(env);
    return new Set(all.map((g) => g.id));
  } catch {
    return new Set(mine.map((g) => g.id));
  }
}

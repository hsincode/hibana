import {
  roleProblem,
  type AutomationOptions,
} from "@hibana/shared/automations";
import type { WebEnv } from "./env";

export type DiscordUser = {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
};

export type DiscordGuild = {
  id: string;
  name: string;
  icon: string | null;
  /** Only on the user's own list: whether they own the server. */
  owner?: boolean;
  /** Only on the user's own list: their permissions there, as a decimal string. */
  permissions?: string;
};

const ADMINISTRATOR = 0x8n;
const MANAGE_ROLES = 0x10000000n;
const MANAGE_GUILD = 0x20n;

/** Whether an entry of the user's guild list lets them manage that server. */
export function canManageGuild(guild: DiscordGuild): boolean {
  if (guild.owner) return true;
  try {
    const bits = BigInt(guild.permissions ?? "0");
    return (bits & (ADMINISTRATOR | MANAGE_GUILD)) !== 0n;
  } catch {
    return false;
  }
}

export type DiscordChannel = {
  id: string;
  name: string;
  /** The category it sits in, by name; null outside one. */
  category: string | null;
};

const TEXT_CHANNEL = 0;
const ANNOUNCEMENT_CHANNEL = 5;
const CATEGORY = 4;
const VOICE_CHANNEL = 2;
const STAGE_CHANNEL = 13;
const FORUM_CHANNEL = 15;
const MEDIA_CHANNEL = 16;
type GuildChannels = {
  text: DiscordChannel[];
  voice: DiscordChannel[];
  forums: DiscordChannel[];
};
const channelsCache = new Map<string, CacheEntry<GuildChannels>>();

/** A server's text and announcement channels, in Discord's order. */
export async function fetchGuildChannels(
  env: WebEnv,
  guildId: string,
): Promise<DiscordChannel[]> {
  return (await fetchChannels(env, guildId)).text;
}

/** A server's forum and media channels: nothing is posted in one itself, only
 *  in its posts, which are threads. */
export async function fetchGuildForums(
  env: WebEnv,
  guildId: string,
): Promise<DiscordChannel[]> {
  return (await fetchChannels(env, guildId)).forums;
}

async function fetchChannels(
  env: WebEnv,
  guildId: string,
): Promise<GuildChannels> {
  const now = Date.now();
  const hit = channelsCache.get(guildId);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const res = await fetch(
    `https://discord.com/api/guilds/${encodeURIComponent(guildId)}/channels`,
    { headers: { Authorization: `Bot ${env.discordToken}` } },
  );
  if (!res.ok) throw new Error(`discord guild channels failed (${res.status})`);
  const raw = (await res.json()) as {
    id: string;
    name: string;
    type: number;
    position: number;
    parent_id?: string | null;
  }[];
  const categories = new Map(
    raw.filter((c) => c.type === CATEGORY).map((c) => [c.id, c]),
  );
  const rank = (c: (typeof raw)[number]) => {
    const parent = c.parent_id ? categories.get(c.parent_id) : undefined;
    // Channels outside a category come first, as in the Discord client.
    return [parent ? parent.position + 1 : 0, c.position] as const;
  };
  const ofTypes = (...types: number[]) =>
    raw
      .filter((c) => types.includes(c.type))
      .sort((a, b) => {
        const [pa, ca] = rank(a);
        const [pb, cb] = rank(b);
        return pa - pb || ca - cb;
      })
      .map((c) => ({
        id: c.id,
        name: c.name,
        category: (c.parent_id && categories.get(c.parent_id)?.name) || null,
      }));
  const value = {
    text: ofTypes(TEXT_CHANNEL, ANNOUNCEMENT_CHANNEL),
    voice: ofTypes(VOICE_CHANNEL, STAGE_CHANNEL),
    forums: ofTypes(FORUM_CHANNEL, MEDIA_CHANNEL),
  };
  if (channelsCache.size > 500) channelsCache.clear();
  channelsCache.set(guildId, { at: now, value });
  return value;
}

/** Discord's answers that the options of an automation are made from. */
export type RawGuild = {
  id: string;
  roles: {
    id: string;
    name: string;
    position: number;
    managed: boolean;
    permissions: string;
  }[];
  emojis: { id: string | null; name: string | null; animated?: boolean }[];
};

/** The roles, highest first, with why an automation may not use one, and the
 *  emojis. `botRoles`: the bot's own role IDs, or null when unknown. */
export function guildOptions(
  guild: RawGuild,
  botRoles: string[] | null,
): Omit<AutomationOptions, "voice_channels"> {
  // Discord's order: the higher position, and between equals the older role.
  const order = (a: RawGuild["roles"][number], b: RawGuild["roles"][number]) =>
    b.position - a.position || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  const roles = [...guild.roles].sort(order);
  const everyone = roles.find((r) => r.id === guild.id);
  const everyonePermissions = BigInt(everyone?.permissions ?? "0");
  const own = botRoles && roles.filter((r) => botRoles.includes(r.id));
  // A bot without a role of its own is at @everyone, below every other.
  const top = own && (own[0] ?? everyone);
  const permissions =
    own &&
    own.reduce((all, r) => all | BigInt(r.permissions), everyonePermissions);
  return {
    roles: roles
      .filter((r) => r.id !== guild.id)
      .map((r) => ({
        id: r.id,
        name: r.name,
        problem: roleProblem(
          {
            id: r.id,
            managed: r.managed,
            permissions: BigInt(r.permissions),
          },
          guild.id,
          everyonePermissions,
        ),
        above_bot: Boolean(top && (r.id === top.id || order(r, top) < 0)),
      })),
    emojis: guild.emojis.flatMap((e) =>
      e.id && e.name
        ? [{ id: e.id, name: e.name, animated: e.animated === true }]
        : [],
    ),
    bot_manages_roles:
      permissions === null
        ? null
        : (permissions & (ADMINISTRATOR | MANAGE_ROLES)) !== 0n,
  };
}

const optionsCache = new Map<string, CacheEntry<AutomationOptions>>();

/** What an automation of this server can be made of. */
export async function fetchAutomationOptions(
  env: WebEnv,
  guildId: string,
): Promise<AutomationOptions> {
  const now = Date.now();
  const hit = optionsCache.get(guildId);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const get = async (path: string) => {
    const res = await fetch(`https://discord.com/api${path}`, {
      headers: { Authorization: `Bot ${env.discordToken}` },
    });
    if (!res.ok) throw new Error(`discord ${path} failed (${res.status})`);
    return res.json();
  };
  const guildPath = `/guilds/${encodeURIComponent(guildId)}`;
  const [guild, channels, bot] = await Promise.all([
    get(guildPath) as Promise<RawGuild>,
    fetchChannels(env, guildId),
    // Only for the hints about the bot's own role: without it they are left
    // out, and the bot still checks before it acts. A bot's user ID is its
    // application's ID.
    (
      get(
        `${guildPath}/members/${encodeURIComponent(env.discordClientId)}`,
      ) as Promise<{ roles: string[] }>
    ).catch(() => null),
  ]);
  const value = {
    ...guildOptions(guild, bot?.roles ?? null),
    voice_channels: channels.voice,
  };
  if (optionsCache.size > 500) optionsCache.clear();
  optionsCache.set(guildId, { at: now, value });
  return value;
}

type CacheEntry<T> = { at: number; value: T };
const botGuildsCache: { current: CacheEntry<DiscordGuild[]> | null } = {
  current: null,
};
const TTL_MS = 60_000;

export async function exchangeCode(
  env: WebEnv,
  code: string,
  verifier: string,
): Promise<{ access_token: string; expires_in: number }> {
  const body = new URLSearchParams({
    client_id: env.discordClientId,
    client_secret: env.discordClientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: `${env.publicBaseUrl.replace(/\/$/, "")}/auth/discord/callback`,
    code_verifier: verifier,
  });
  const res = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(`discord token exchange failed (${res.status})`);
  }
  return res.json() as Promise<{ access_token: string; expires_in: number }>;
}

export async function fetchMe(accessToken: string): Promise<DiscordUser> {
  const res = await fetch("https://discord.com/api/users/@me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`discord /users/@me failed (${res.status})`);
  return res.json() as Promise<DiscordUser>;
}

export async function fetchUserGuilds(
  accessToken: string,
): Promise<DiscordGuild[]> {
  const res = await fetch("https://discord.com/api/users/@me/guilds", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`discord user guilds failed (${res.status})`);
  return res.json() as Promise<DiscordGuild[]>;
}

export async function fetchBotGuilds(env: WebEnv): Promise<DiscordGuild[]> {
  const now = Date.now();
  if (botGuildsCache.current && now - botGuildsCache.current.at < TTL_MS) {
    return botGuildsCache.current.value;
  }
  const res = await fetch("https://discord.com/api/users/@me/guilds", {
    headers: { Authorization: `Bot ${env.discordToken}` },
  });
  if (!res.ok) throw new Error(`discord bot guilds failed (${res.status})`);
  const value = (await res.json()) as DiscordGuild[];
  botGuildsCache.current = { at: now, value };
  return value;
}

export function intersectGuilds(
  user: DiscordGuild[],
  bot: DiscordGuild[],
): DiscordGuild[] {
  const botIds = new Set(bot.map((g) => g.id));
  return user.filter((g) => botIds.has(g.id));
}

export function authorizeUrl(
  env: WebEnv,
  state: string,
  challenge: string,
): string {
  const q = new URLSearchParams({
    client_id: env.discordClientId,
    redirect_uri: `${env.publicBaseUrl.replace(/\/$/, "")}/auth/discord/callback`,
    response_type: "code",
    scope: "identify guilds",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `https://discord.com/api/oauth2/authorize?${q}`;
}

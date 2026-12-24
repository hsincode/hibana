import { createHmac } from "node:crypto";
import type {
  McpServerCreate,
  McpServerPatch,
  McpServerSummary,
  McpServerView,
  McpSnapshotServer,
} from "@hibana/shared/mcp";
import { MCP_SERVERS_MAX } from "@hibana/shared/mcp";
import { DEV_SESSION_SECRET } from "./env";
import type { Store } from "./store";

// The external MCP servers of the 全体の設定 page (docs/mcp.md), in
// `meta.mcp_servers`. A server's key is stored encrypted and leaves this file
// in one way only: `credential()`, for the bot's internal route. Nothing here
// logs, and no error repeats what was sent.

export const MCP_SERVERS_META = "mcp_servers";

type StoredServer = {
  name: string;
  description: string;
  url: string;
  enabled: boolean;
  guild_ids: string[];
  /** AES-GCM, see `seal`. null: the server takes no key. */
  token: string | null;
};

export class McpServerError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const isStored = (value: unknown): value is StoredServer => {
  const v = value as StoredServer | null;
  return (
    !!v &&
    typeof v === "object" &&
    typeof v.name === "string" &&
    typeof v.description === "string" &&
    typeof v.url === "string" &&
    typeof v.enabled === "boolean" &&
    Array.isArray(v.guild_ids) &&
    (v.token === null || typeof v.token === "string")
  );
};

function parse(raw: string | null): StoredServer[] {
  try {
    const value: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(value) ? value.filter(isStored) : [];
  } catch {
    // A broken value must not take down the snapshot every setting goes through.
    return [];
  }
}

const origin = (url: string) => new URL(url).origin;

/**
 * The key the stored credentials are encrypted with, derived from
 * `WEB_SESSION_SECRET` for this use only, like `usageHashKey` in usage.ts.
 * Changing the session secret makes every stored one unreadable: they have to
 * be entered again on the dashboard.
 */
const encryptionKey = (sessionSecret: string) =>
  new Uint8Array(
    createHmac("sha256", sessionSecret)
      .update("hibana:mcp-credentials:v1")
      .digest(),
  );

export class McpServers {
  private key?: Promise<CryptoKey>;
  /** Why a key cannot be stored; null when it can. */
  readonly tokenProblem: string | null;

  constructor(
    private store: Store,
    private sessionSecret: string,
  ) {
    this.tokenProblem =
      sessionSecret === DEV_SESSION_SECRET
        ? "設定 API に環境変数 WEB_SESSION_SECRET が無いため、合鍵を保存できません"
        : null;
  }

  private cryptoKey() {
    if (this.tokenProblem) throw new McpServerError(400, this.tokenProblem);
    return (this.key ??= crypto.subtle.importKey(
      "raw",
      encryptionKey(this.sessionSecret),
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    ));
  }
  /** The name and the origin are authenticated with the key, so a ciphertext
   *  moved to another server, or an edited URL, does not decrypt. */
  private params(iv: Uint8Array<ArrayBuffer>, name: string, url: string) {
    return {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(
        JSON.stringify(["hibana-mcp-v1", name, origin(url)]),
      ),
    };
  }
  private async seal(token: string, name: string, url: string) {
    const key = await this.cryptoKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      this.params(iv, name, url),
      key,
      new TextEncoder().encode(token),
    );
    return Buffer.concat([iv, new Uint8Array(data)]).toString("base64");
  }
  private async open(server: StoredServer): Promise<string | null> {
    if (server.token === null) return null;
    const key = await this.cryptoKey();
    const data = new Uint8Array(Buffer.from(server.token, "base64"));
    const plain = await crypto.subtle.decrypt(
      this.params(data.slice(0, 12), server.name, server.url),
      key,
      data.slice(12),
    );
    return new TextDecoder().decode(plain);
  }
  private async view(server: StoredServer): Promise<McpServerView> {
    const { name, description, url, enabled, guild_ids } = server;
    const token =
      server.token === null
        ? "none"
        : await this.open(server).then(
            () => "stored" as const,
            () => "unreadable" as const,
          );
    return { name, description, url, enabled, guild_ids, token };
  }

  private async load() {
    return parse(await this.store.getMeta(MCP_SERVERS_META));
  }
  /** Lands only on the value it was read from, like the app settings: two
   *  saves at once on two API instances do not drop each other's servers. */
  private async change(
    edit: (servers: StoredServer[]) => Promise<StoredServer[]>,
  ) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const raw = await this.store.getMeta(MCP_SERVERS_META);
      const next = JSON.stringify(await edit(parse(raw)));
      if (await this.store.compareMeta(MCP_SERVERS_META, raw, next)) {
        await this.store.bumpVersion();
        return;
      }
    }
    throw new McpServerError(
      409,
      "ほかの保存と重なりました。もう一度保存してください",
    );
  }

  async summaries(): Promise<McpServerSummary[]> {
    return (await this.load()).map(({ name, description }) => ({
      name,
      description,
    }));
  }
  async views(): Promise<McpServerView[]> {
    return Promise.all((await this.load()).map((s) => this.view(s)));
  }
  /** For the bot's snapshot, which it writes to disk: no key, sealed or not. */
  async snapshot(): Promise<McpSnapshotServer[]> {
    return (await this.load())
      .filter((s) => s.enabled)
      .map(({ name, description, url, guild_ids, token }) => ({
        name,
        description,
        url,
        guild_ids,
        has_token: token !== null,
      }));
  }

  async create({ token, ...input }: McpServerCreate) {
    const sealed = token ? await this.seal(token, input.name, input.url) : null;
    await this.change(async (servers) => {
      if (servers.some((s) => s.name === input.name))
        throw new McpServerError(409, "同じ名前の MCP サーバーがあります");
      if (servers.length >= MCP_SERVERS_MAX)
        throw new McpServerError(
          400,
          `登録できる MCP サーバーは ${MCP_SERVERS_MAX} 件までです`,
        );
      return [...servers, { ...input, token: sealed }];
    });
  }
  async update(name: string, { token, ...patch }: McpServerPatch) {
    await this.change(async (servers) => {
      const current = servers.find((s) => s.name === name);
      if (!current)
        throw new McpServerError(404, "MCP サーバーが見つかりません");
      const next: StoredServer = { ...current, ...patch };
      if (token !== undefined)
        next.token =
          token === null ? null : await this.seal(token, name, next.url);
      // Whoever entered the key entered it for the old host.
      else if (
        current.token !== null &&
        origin(next.url) !== origin(current.url)
      )
        throw new McpServerError(
          400,
          "URL の接続先（オリジン）を変えるときは、合鍵を入れ直すか、削除してください",
        );
      return servers.map((s) => (s === current ? next : s));
    });
  }
  async remove(name: string) {
    await this.change(async (servers) => {
      if (!servers.some((s) => s.name === name))
        throw new McpServerError(404, "MCP サーバーが見つかりません");
      return servers.filter((s) => s.name !== name);
    });
  }

  /**
   * The key of one server, for the bot. The bot decided from its snapshot,
   * which can be older than a change here, so the Discord server and the URL
   * are checked again: a key is not handed out for a server it was taken
   * from, nor for a URL that is no longer the registered one.
   */
  async credential(name: string, guildId: string, url: string) {
    const server = (await this.load()).find((s) => s.name === name);
    if (
      !server?.enabled ||
      !server.guild_ids.includes(guildId) ||
      server.url !== url
    )
      throw new McpServerError(404, "not available");
    try {
      return { token: await this.open(server) };
    } catch {
      throw new McpServerError(409, "the stored credential cannot be read");
    }
  }
}

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { MCP_SERVERS_MAX } from "@hibana/shared/mcp";
import { createApp } from "./create-app";
import { DEV_SESSION_SECRET, loadTestEnv } from "./env";
import { McpServers, MCP_SERVERS_META } from "./mcp-servers";
import { MemoryStore } from "./store";

const INTERNAL = { authorization: "Bearer test-internal" };
const SECRET = "fixture-session-secret-1";
const OTHER_SECRET = "fixture-session-secret-2";
const TOKEN = "fixture-bearer-value-123456";
const GUILD = "100000000000000001";
const OTHER_GUILD = "100000000000000002";
const server = {
  name: "notes",
  description: "Searches the notes",
  url: "https://mcp.example.com/mcp",
  enabled: true,
  guild_ids: [GUILD],
};

async function setup(sessionSecret = SECRET, store = new MemoryStore()) {
  await store.migrate();
  for (const [id, role] of [
    ["admin-1", null],
    ["mod-1", "moderator"],
    ["premium-1", "premium"],
    ["free-1", "free"],
  ] as const) {
    await store.upsertUser({ discord_id: id, username: id, avatar: null });
    if (role) await store.setUserRole(id, role);
    await store.putSession(`sess-${id}`, id, `tok-${id}`, Date.now() + 60_000);
  }
  const app = createApp(
    loadTestEnv({ adminIds: ["admin-1"], sessionSecret }),
    store,
    { guildAccess: async () => true, listGuilds: async () => [] },
  );
  /** Every answer's text, to look for a key in. */
  const answers: string[] = [];
  const call = async (
    path: string,
    init: {
      user?: string;
      method?: string;
      body?: unknown;
      raw?: string;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const headers = new Headers(init.headers);
    if (init.user)
      headers.set("cookie", `__Host-hibana_session=sess-${init.user}`);
    headers.set("origin", "http://127.0.0.1:5173");
    const body =
      init.raw ?? (init.body ? JSON.stringify(init.body) : undefined);
    if (body) headers.set("content-type", "application/json");
    const res = await app.handle(
      new Request(`http://127.0.0.1${path}`, {
        method: init.method ?? "GET",
        headers,
        body,
      }),
    );
    const text = await res.text();
    answers.push(text);
    return {
      status: res.status,
      headers: res.headers,
      json: JSON.parse(text || "null"),
    };
  };
  const credential = (name = server.name, body: unknown = {}) =>
    call(`/internal/mcp-servers/${name}/credential`, {
      method: "POST",
      headers: INTERNAL,
      body: { guild_id: GUILD, url: server.url, ...(body as object) },
    });
  const create = (
    body: unknown = { ...server, token: TOKEN },
    user = "mod-1",
  ) => call("/api/mcp-servers", { user, method: "POST", body });
  const stored = async () =>
    JSON.parse((await store.getMeta(MCP_SERVERS_META)) ?? "[]");
  return { app, store, call, answers, credential, create, stored };
}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

describe("external MCP servers", () => {
  test("only Moderators and Administrators change them; others get names and descriptions", async () => {
    const { call, create, stored } = await setup();
    expect((await create(undefined, "free-1")).status).toBe(403);
    expect((await create(undefined, "premium-1")).status).toBe(403);
    expect(await stored()).toEqual([]);
    expect((await create()).status).toBe(200);

    for (const path of ["/api/mcp-servers", "/api/mcp-servers/notes"])
      for (const method of ["POST", "PATCH", "DELETE"]) {
        if (
          method === "POST" ? path.endsWith("notes") : !path.endsWith("notes")
        )
          continue;
        const body = method === "DELETE" ? undefined : { description: "x" };
        expect((await call(path, { method, body })).status).toBe(401);
        for (const user of ["free-1", "premium-1"])
          expect((await call(path, { user, method, body })).status).toBe(403);
      }
    expect((await call("/api/mcp-servers")).status).toBe(401);
    for (const user of ["free-1", "premium-1"]) {
      const res = await call("/api/mcp-servers", { user });
      expect(res.headers.get("cache-control")).toBe("no-store");
      // Nothing more: not the address, not the servers, not whether a key exists.
      expect(res.json).toEqual({
        servers: [{ name: "notes", description: "Searches the notes" }],
        can_edit: false,
      });
    }
    for (const user of ["mod-1", "admin-1"]) {
      const res = await call("/api/mcp-servers", { user });
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.json).toEqual({
        servers: [{ ...server, token: "stored" }],
        can_edit: true,
        token_problem: null,
      });
    }
    const changed = await call("/api/mcp-servers/notes", {
      user: "admin-1",
      method: "PATCH",
      body: { enabled: false },
    });
    expect(changed.json.servers[0].enabled).toBe(false);
    const gone = await call("/api/mcp-servers/notes", {
      user: "mod-1",
      method: "DELETE",
    });
    expect(gone.json.servers).toEqual([]);
  });

  test("a key never appears in an answer, the database, the snapshot or the log", async () => {
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const)
      spies.push(
        spyOn(console, level).mockImplementation((...args) => {
          logged.push(args);
        }),
      );
    const { call, create, answers, store } = await setup();
    const patch = (body: unknown) =>
      call("/api/mcp-servers/notes", { user: "mod-1", method: "PATCH", body });
    expect((await create()).status).toBe(200);
    expect((await create()).status).toBe(409);
    // Refused for something else, with a key in the same body.
    for (const body of [
      { ...server, token: `${TOKEN} with spaces` },
      { ...server, token: `${TOKEN}\n` + "é" },
      { ...server, token: TOKEN.repeat(200) },
      { ...server, url: "http://example.com", token: TOKEN },
      { ...server, token: { value: TOKEN } },
      { ...server, name: "x", token: TOKEN, unexpected: 1 },
    ])
      expect((await create(body)).status).toBe(400);
    const broken = await call("/api/mcp-servers", {
      user: "mod-1",
      method: "POST",
      raw: `{"name":"x","token":"${TOKEN}",,}`,
    });
    expect(broken.status).toBeGreaterThanOrEqual(400);
    expect((await patch({ token: TOKEN })).status).toBe(200);
    expect((await patch({ url: "https://b.example.com/mcp" })).status).toBe(
      400,
    );
    await call("/api/mcp-servers", { user: "mod-1" });
    await call("/api/mcp-servers", { user: "free-1" });
    await call("/api/app-settings", { user: "mod-1" });
    await call("/internal/snapshot", { headers: INTERNAL });
    expect(answers.join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(logged)).not.toContain(TOKEN);
    const raw = (await store.getMeta(MCP_SERVERS_META))!;
    expect(raw).not.toContain(TOKEN);
    expect(raw).not.toContain(Buffer.from(TOKEN).toString("base64"));
    // Nor the sealed key, in what the bot writes to disk.
    const [{ token: sealed }] = JSON.parse(raw);
    expect(answers.join("\n")).not.toContain(sealed);
  });

  test("a key is sealed, and opens only for its own server, host and session secret", async () => {
    const { credential, create, store, stored, call } = await setup();
    await create();
    await create({ ...server, name: "twin", token: TOKEN });
    expect((await credential()).json).toEqual({ token: TOKEN });
    const [first, twin] = await stored();
    expect(first.token).not.toBe(twin.token);

    const unreadable = async (
      row: Record<string, unknown>,
      url = server.url,
    ) => {
      await store.setMeta(MCP_SERVERS_META, JSON.stringify([row]));
      expect((await credential("notes", { url })).status).toBe(409);
      const { servers } = (await call("/api/mcp-servers", { user: "mod-1" }))
        .json;
      expect(servers[0].token).toBe("unreadable");
    };
    const bytes = Buffer.from(first.token, "base64");
    // The nonce, the text and the tag.
    for (const index of [0, 12, bytes.length - 1]) {
      const changed = Buffer.from(bytes);
      changed[index]! ^= 1;
      await unreadable({ ...first, token: changed.toString("base64") });
    }
    await unreadable({ ...first, token: "" });
    // Another server's key, and the same key with the address edited.
    await unreadable({ ...first, token: twin.token });
    const moved = "https://elsewhere.example.com/mcp";
    await unreadable({ ...first, url: moved }, moved);
    // Put back, it opens; under another session secret, it does not.
    await store.setMeta(MCP_SERVERS_META, JSON.stringify([first]));
    expect((await credential()).json).toEqual({ token: TOKEN });
    const rotated = new McpServers(store, OTHER_SECRET);
    await expect(
      rotated.credential("notes", GUILD, server.url),
    ).rejects.toThrow("cannot be read");
    expect((await rotated.views())[0]!.token).toBe("unreadable");
  });

  test("with the development session secret a key is refused, and a server without one is not", async () => {
    const message = "WEB_SESSION_SECRET が無い";
    const { call, create, stored } = await setup(DEV_SESSION_SECRET);
    const refused = await create();
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain(message);
    expect(await stored()).toEqual([]);
    expect((await create(server)).status).toBe(200);
    const page = (await call("/api/mcp-servers", { user: "mod-1" })).json;
    expect(page.servers[0].token).toBe("none");
    expect(page.token_problem).toContain(message);
    const patch = await call("/api/mcp-servers/notes", {
      user: "mod-1",
      method: "PATCH",
      body: { token: TOKEN },
    });
    expect(patch.status).toBe(400);
    expect((await stored())[0].token).toBeNull();
  });

  test("the bot gets a key for an enabled server, its Discord servers and its address only", async () => {
    const { call, create, credential } = await setup();
    await create();
    const body = { guild_id: GUILD, url: server.url };
    const path = "/internal/mcp-servers/notes/credential";
    expect((await call(path, { method: "POST", body })).status).toBe(401);
    expect(
      (await call(path, { method: "POST", body, user: "admin-1" })).status,
    ).toBe(401);
    const ok = await credential();
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.json).toEqual({ token: TOKEN });
    for (const [name, change] of [
      ["missing", {}],
      ["notes", { guild_id: OTHER_GUILD }],
      ["notes", { guild_id: undefined }],
      ["notes", { url: "https://mcp.example.com/other" }],
    ] as const)
      expect((await credential(name, change)).status).toBe(404);
    await call("/api/mcp-servers/notes", {
      user: "mod-1",
      method: "PATCH",
      body: { enabled: false },
    });
    expect((await credential()).status).toBe(404);
  });

  test("a new host needs the key again; a new path, an absent key and null do what they say", async () => {
    const { call, create, credential, stored } = await setup();
    await create();
    const patch = (body: unknown) =>
      call("/api/mcp-servers/notes", { user: "mod-1", method: "PATCH", body });
    const moved = "https://new.example.com/mcp";
    const refused = await patch({ url: moved });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain("合鍵を入れ直す");
    expect((await stored())[0].url).toBe(server.url);

    const path = "https://mcp.example.com/v2";
    expect((await patch({ url: path, description: "" })).status).toBe(200);
    expect((await credential("notes", { url: path })).json.token).toBe(TOKEN);

    const next = `${TOKEN}-next`;
    expect((await patch({ url: moved, token: next })).status).toBe(200);
    expect((await credential("notes", { url: moved })).json.token).toBe(next);

    const removed = await patch({ token: null });
    expect(removed.json.servers[0].token).toBe("none");
    expect((await credential("notes", { url: moved })).json.token).toBeNull();
    // With no key left there is nothing to protect.
    expect((await patch({ url: server.url })).status).toBe(200);
    expect((await patch({ name: "renamed" })).status).toBe(400);
    expect(
      (
        await call("/api/mcp-servers/missing", {
          user: "mod-1",
          method: "PATCH",
          body: { enabled: true },
        })
      ).status,
    ).toBe(404);
  });

  test("values and the number of servers are bounded", async () => {
    const { create, stored } = await setup();
    for (const change of [
      { name: "default" },
      { name: "Has Spaces" },
      { name: "a".repeat(33) },
      { name: "" },
      { description: "x".repeat(501) },
      { url: "http://mcp.example.com/mcp" },
      { url: "https://user:pass@mcp.example.com/mcp" },
      { url: "https://mcp.example.com/mcp?key=1" },
      { url: "https://localhost/mcp" },
      { url: "https://10.0.0.1/mcp" },
      { guild_ids: ["not-an-id"] },
      {
        guild_ids: Array.from(
          { length: 101 },
          (_, i) => `${10n ** 17n + BigInt(i)}`,
        ),
      },
      { token: "short" },
      { token: "x".repeat(4097) },
      { token: `Bearer ${TOKEN}` },
    ])
      expect(
        (await create({ ...server, ...change })).status,
        JSON.stringify(change).slice(0, 60),
      ).toBe(400);
    expect(await stored()).toEqual([]);
    await create({ ...server, guild_ids: [GUILD, GUILD] });
    expect((await stored())[0].guild_ids).toEqual([GUILD]);
    for (let i = 1; i < MCP_SERVERS_MAX; i++)
      expect((await create({ ...server, name: `s${i}` })).status).toBe(200);
    const over = await create({ ...server, name: "one-more" });
    expect(over.status).toBe(400);
    expect(await stored()).toHaveLength(MCP_SERVERS_MAX);
  });

  test("two saves at once keep each other's servers", async () => {
    const { create, stored } = await setup();
    const saved = await Promise.all(
      ["a", "b", "c"].map((name) => create({ ...server, name, token: TOKEN })),
    );
    expect(saved.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(
      (await stored()).map((s: { name: string }) => s.name).sort(),
    ).toEqual(["a", "b", "c"]);
  });

  test("the bot's snapshot has the enabled servers without a key, and its PUT does not replace them", async () => {
    const { call, create, store } = await setup();
    const before = await store.version();
    const saved = await create();
    expect(saved.json.snapshot_version).toBeGreaterThan(before);
    await create({ ...server, name: "off", enabled: false });
    const snapshot = async () =>
      (await call("/internal/snapshot", { headers: INTERNAL })).json;
    const { enabled: _, ...expected } = server;
    expect((await snapshot()).mcp_servers).toEqual([
      { ...expected, has_token: true },
    ]);
    await call("/internal/snapshot", {
      method: "PUT",
      headers: INTERNAL,
      body: { guilds: {}, mcp_servers: [] },
    });
    expect((await snapshot()).mcp_servers).toHaveLength(1);
    // A value that does not parse costs the servers, not the snapshot.
    await store.setMeta(MCP_SERVERS_META, "{broken");
    await store.bumpVersion();
    const after = await call("/internal/snapshot", { headers: INTERNAL });
    expect(after.status).toBe(200);
    expect(after.json.mcp_servers).toEqual([]);
  });
});

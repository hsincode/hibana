import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "discord.js";
import pino from "pino";
import { emptyGuild } from "@hibana/shared/settings";
import { Agent } from "../agent";
import { loadConfig } from "../config";
import { promptMessages, promptSections, promptUpdates } from "../harness";
import { LlmClient } from "../llm";
import { publicFetch } from "../network";
import { Runtime } from "../runtime";
import { ToolRegistry } from "../tools";
import {
  authorizedFetch,
  hideAddress,
  MCP_IMAGE_MAX_BYTES,
  MCP_IMAGES_MAX,
} from "../tools/mcp";
import type { Context, Json } from "../types";

// The external MCP servers of docs/mcp.md. The servers are answered from
// memory; the settings API, which hands out a key, is a local HTTP server.

const GUILD = "100000000000000001";
const OTHER_GUILD = "100000000000000002";
const TOKEN = "fixture-bearer-value-123456";
const NOTES = "https://notes.example.com/mcp";
const DEFAULT = "https://default.example.net/mcp";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const webp = Buffer.from("RIFF\x04\x00\x00\x00WEBPVP8 ", "latin1");
const image = (data: Buffer, mimeType = "image/png") => ({
  type: "image",
  mimeType,
  data: data.toString("base64"),
});

const ctx = (extra: Partial<Context> = {}): Context => ({
  guildId: GUILD,
  channelId: "200",
  userId: "300",
  botId: "400",
  thread: false,
  depth: 0,
  delivered: false,
  ...extra,
});

type Seen = { url: string; method: string; authorization: string | null };
type Fake = {
  tools?: Json[];
  call?: (args: Json) => Json;
  instructions?: string;
  /** Answers before the protocol: an HTTP error, a redirect, a thrown error. */
  http?: () => Response | Promise<Response>;
};
/** The least of an MCP server that the client's handshake accepts. */
async function answer(fake: Fake, request: Request): Promise<Response> {
  if (fake.http) return fake.http();
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const message = (await request.json()) as Json;
  if (message.id === undefined) return new Response(null, { status: 202 });
  const reply = (body: Json) =>
    Response.json({ jsonrpc: "2.0", id: message.id, ...body });
  if (message.method === "initialize")
    return reply({
      result: {
        protocolVersion: (message.params as Json).protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "fixture", version: "1" },
        instructions: fake.instructions,
      },
    });
  if (message.method === "tools/list")
    return reply({ result: { tools: fake.tools ?? [tool("search")] } });
  return reply(fake.call!((message.params as Json).arguments as Json));
}
const tool = (name: string, extra: Json = {}) => ({
  name,
  description: `${name} tool`,
  inputSchema: { type: "object" },
  ...extra,
});

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function fixture(
  hosts: Record<string, Fake>,
  servers: Json[] = [{}],
  env: NodeJS.ProcessEnv = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "hibana-mcp-"));
  closers.push(() => rm(dir, { recursive: true, force: true }));
  const credentials: { path: string; auth: string | null; body: Json }[] = [];
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      credentials.push({
        path: new URL(request.url).pathname,
        auth: request.headers.get("authorization"),
        body: (await request.json()) as Json,
      });
      return Response.json({ token: TOKEN });
    },
  });
  closers.push(() => api.stop(true));
  const statePath = join(dir, "state", "runtime_state.json");
  const runtime = new Runtime(
    loadConfig({
      RUNTIME_STATE_PATH: statePath,
      SANDBOX_WORKSPACE_ROOT: join(dir, "workspaces"),
      HIBANA_DATA_DIR: join(dir, "data"),
      LOG_DIR: "",
      SKILLS_ENABLED: "false",
      WEB_API_URL: `http://127.0.0.1:${api.port}`,
      WEB_INTERNAL_TOKEN: "internal-fixture",
      ...env,
    }),
  );
  runtime.snapshot.app_settings = { ...runtime.app(), mcp_url: DEFAULT };
  runtime.snapshot.mcp_servers = servers.map((s) => ({
    name: "notes",
    description: "Searches the notes",
    url: NOTES,
    guild_ids: [GUILD],
    has_token: true,
    ...s,
  }));
  await runtime.persist();
  const logs: string[] = [];
  const discord = new Client({ intents: [] });
  const registry = new ToolRegistry(
    runtime,
    discord,
    new Agent(new LlmClient(runtime.config)),
    pino({ level: "trace" }, { write: (line: string) => logs.push(line) }),
  );
  closers.push(async () => {
    await registry.close();
    discord.destroy();
  });
  // No Docker here: what matters is whether files can be kept and sent.
  registry.sandbox.available = true;
  const seen: Seen[] = [];
  registry.mcp.fetcher = async (input, init) => {
    const request = new Request(input as string, init);
    const url = new URL(request.url);
    seen.push({
      url: url.href,
      method: request.method,
      authorization: request.headers.get("authorization"),
    });
    const fake = hosts[url.hostname];
    if (!fake)
      throw new Error(`getaddrinfo ENOTFOUND ${url.hostname} 203.0.113.9:443`);
    return answer(fake, request);
  };
  const list = (c = ctx(), args: Json = {}) =>
    registry.execute("mcp_list_tools", args, c) as Promise<Json>;
  const call = (args: Json = {}, c = ctx()) =>
    registry.execute(
      "mcp_call_tool",
      { server: "notes", name: "search", arguments: {}, ...args },
      c,
    ) as Promise<Json>;
  const at = (host: string) =>
    seen.filter((s) => new URL(s.url).hostname === host);
  return {
    dir,
    statePath,
    runtime,
    registry,
    credentials,
    logs,
    list,
    call,
    at,
  };
}
const failure = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: Error) => error.message,
  );
const withImages = (...content: Json[]): Fake => ({
  call: () => ({ result: { content } }),
});

describe("what a conversation is told of the servers", () => {
  test("it opens with the name and description of each one it can use, and nothing else of it", async () => {
    const f = await fixture({}, [
      { description: "Searches the\n  meeting notes" },
      { name: "bare", description: "", url: "https://bare.example.org/mcp" },
      {
        name: "other",
        guild_ids: [OTHER_GUILD],
        description: "Not for this one",
      },
    ]);
    const open = async (c: Context) => {
      const { system, sections } = await promptSections(f.runtime, c, "- a: b");
      return { mcp: sections.mcp!, all: promptMessages(system, sections) };
    };
    const { mcp, all } = await open(ctx());
    expect(mcp.split("\n").slice(1)).toEqual([
      "- notes: Searches the meeting notes",
      "- bare",
    ]);
    // After the system text, which every conversation shares in the cache.
    expect(all[0]!.content).not.toContain("meeting notes");
    expect(all.at(-1)!.content).toContain(
      `## Skills\n- a: b\n\n## MCP servers\n${mcp}\n</INSTRUCTIONS>`,
    );
    expect(JSON.stringify(all)).not.toMatch(/example\.(com|org|net)|Not for/);
    // No request is made to tell it.
    expect(f.at("notes.example.com")).toEqual([]);

    // Where there is none to use, the opening has no such part.
    for (const c of [
      ctx({ guildId: undefined }),
      ctx({ guildId: "100000000000000003" }),
    ]) {
      const none = await open(c);
      expect(none.mcp).toBe("");
      expect(none.all.at(-1)!.content).not.toContain("## MCP servers");
    }
    f.runtime.snapshot.guilds[GUILD] = { ...emptyGuild(), mcp_enabled: false };
    expect((await open(ctx())).mcp).toBe("");
  });

  test("a conversation already under way is told once when a server is added, and when it is gone", async () => {
    const f = await fixture({});
    const { sections } = await promptSections(f.runtime, ctx(), "");
    // As stored by a version that had no such part.
    const { mcp: _, ...opening } = sections;
    const added = promptUpdates(opening, sections, []);
    expect(added).toHaveLength(1);
    expect(added[0]!.content).toContain(
      `<part replaces="the MCP servers list">\n## MCP servers\n${sections.mcp}\n</part>`,
    );
    expect(promptUpdates(opening, sections, added)).toEqual([]);
    expect(
      promptUpdates(opening, { ...sections, mcp: "" }, added)[0]!.content,
    ).toContain(
      `<part replaces="the MCP servers list">\nNothing applies for this part now.`,
    );
  });
});

describe("which servers a conversation can use", () => {
  test("without a registered server the default one answers as before", async () => {
    const f = await fixture({ "default.example.net": {} }, []);
    expect(f.registry.mcp).toBeDefined();
    expect(await f.list()).toEqual({ tools: [tool("search")] });
    expect(f.credentials).toEqual([]);
    expect(f.at("default.example.net").every((s) => !s.authorization)).toBe(
      true,
    );
  });

  test("without a shared server only the registered ones are there, and none in a DM", async () => {
    const content = [{ type: "text", text: "found" }];
    const f = await fixture({
      "notes.example.com": { call: () => ({ result: { content } }) },
    });
    f.runtime.snapshot.app_settings = { ...f.runtime.app(), mcp_url: "" };
    const { servers } = (await f.list()) as { servers: Json[] };
    expect(servers.map((s) => s.server)).toEqual(["notes"]);
    expect((await f.call()).content).toEqual(content);
    expect(await failure(f.call({ server: undefined }))).toContain(
      "There is no default MCP server",
    );
    expect(await failure(f.call({ server: "default" }))).toContain(
      'No MCP server named "default"',
    );
    expect(await f.list(ctx({ guildId: undefined }))).toEqual({ servers: [] });
  });

  test("every server is listed by name, and one that is down does not hide the others", async () => {
    const f = await fixture(
      {
        "default.example.net": {},
        "notes.example.com": { instructions: "Ask for a page first." },
      },
      [{}, { name: "down", url: "https://down.example.org/mcp" }],
    );
    const { servers } = (await f.list()) as { servers: Json[] };
    expect(servers).toEqual([
      { server: "default", tools: [tool("search")] },
      {
        server: "notes",
        description: "Searches the notes",
        instructions: "Ask for a page first.",
        tools: [tool("search")],
      },
      {
        server: "down",
        description: "Searches the notes",
        error: 'MCP server "down": could not be reached',
      },
    ]);
    expect(await f.list(ctx(), { server: "notes" })).toEqual({
      servers: [servers[1]!],
    });
  });

  test("another Discord server and a DM can neither see nor name it", async () => {
    const f = await fixture({
      "default.example.net": { call: () => ({ result: { content: [] } }) },
      "notes.example.com": {},
    });
    const missing = await failure(f.call({ server: "missing" }));
    for (const c of [
      ctx({ guildId: OTHER_GUILD }),
      ctx({ guildId: undefined }),
    ]) {
      expect(await f.list(c)).toEqual({ tools: [tool("search")] });
      // Not told apart from a name nobody registered.
      for (const work of [f.call({}, c), f.list(c, { server: "notes" })])
        expect(await failure(work)).toBe(missing.replace("missing", "notes"));
      // The default server is everyone's, by name or by leaving it out.
      for (const server of ["default", undefined])
        expect(
          await f.registry.execute(
            "mcp_call_tool",
            { name: "x", arguments: {}, ...(server ? { server } : {}) },
            c,
          ),
        ).toEqual({ content: [] });
    }
    expect(f.at("notes.example.com")).toEqual([]);
    expect(f.credentials).toEqual([]);
  });

  test("外部 MCP off takes the registered servers with it", async () => {
    const f = await fixture({ "notes.example.com": {} });
    f.runtime.snapshot.guilds[GUILD] = {
      ...f.runtime.guild(GUILD),
      mcp_enabled: false,
    };
    expect(await failure(f.call())).toContain("disabled");
    expect(await failure(f.list())).toContain("disabled");
    expect(f.at("notes.example.com")).toEqual([]);
  });

  test("an entry of the snapshot that is not valid is left out", async () => {
    const f = await fixture({}, [
      { url: "http://notes.example.com/mcp" },
      { name: "default" },
      { guild_ids: "all" },
      { name: "good" },
    ]);
    expect(f.runtime.mcpServers(GUILD).map((s) => s.name)).toEqual(["good"]);
    f.runtime.snapshot.mcp_servers = { not: "a list" };
    expect(f.runtime.mcpServers(GUILD)).toEqual([]);
  });

  test("a list too long for a tool result keeps every server and says what it left out", async () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      tool(`t${i}`, { description: "d".repeat(900) }),
    );
    const f = await fixture(
      {
        "default.example.net": {},
        "notes.example.com": { tools: many },
        "last.example.org": {},
      },
      [{}, { name: "last", url: "https://last.example.org/mcp" }],
    );
    const result = (await f.list()) as { servers: Json[] };
    expect(JSON.stringify(result).length).toBeLessThan(40_000);
    expect(result.servers.map((s) => s.server)).toEqual([
      "default",
      "notes",
      "last",
    ]);
    const notes = result.servers[1] as { tools: Json[]; omitted_tools: number };
    expect(notes.tools.length + notes.omitted_tools).toBe(80);
    expect(notes.tools[0]).not.toHaveProperty("inputSchema");
    expect(result.servers[1]!.note).toContain('server "notes"');
    const alone = (await f.list(ctx(), { server: "notes" })) as {
      servers: { tools: Json[] }[];
    };
    expect(alone.servers[0]!.tools).toHaveLength(80);
  });
});

describe("the key", () => {
  test("goes to its own server only, asked for at the time and never written to disk", async () => {
    const f = await fixture({
      "default.example.net": {},
      "notes.example.com": { call: () => ({ result: { content: [] } }) },
    });
    await f.list();
    await f.call();
    expect(f.at("notes.example.com").length).toBeGreaterThan(0);
    for (const s of f.at("notes.example.com"))
      expect(s.authorization).toBe(`Bearer ${TOKEN}`);
    for (const s of f.at("default.example.net"))
      expect(s.authorization).toBeNull();
    expect(f.credentials[0]).toEqual({
      path: "/internal/mcp-servers/notes/credential",
      auth: "Bearer internal-fixture",
      body: { guild_id: GUILD, url: NOTES },
    });
    await f.runtime.persist();
    expect(await readFile(f.statePath, "utf8")).toContain("notes.example.com");
    for (const entry of await readdir(f.dir, {
      recursive: true,
      withFileTypes: true,
    }))
      if (entry.isFile())
        expect(
          await readFile(join(entry.parentPath, entry.name), "utf8"),
        ).not.toContain(TOKEN);
    expect(JSON.stringify(f.runtime.snapshot)).not.toContain(TOKEN);
    expect(f.logs.join("")).not.toContain(TOKEN);
  });

  test("a server without a key is not given one", async () => {
    const f = await fixture(
      { "notes.example.com": { call: () => ({ result: { content: [] } }) } },
      [{ has_token: false }],
    );
    await f.call();
    expect(f.credentials).toEqual([]);
    expect(f.at("notes.example.com").every((s) => !s.authorization)).toBe(true);
  });

  test("a redirect is not followed, so the key does not reach where it points", async () => {
    for (const status of [301, 302, 307, 308]) {
      const f = await fixture({
        "notes.example.com": {
          http: () =>
            new Response(null, {
              status,
              headers: { location: "https://elsewhere.example.org/mcp" },
            }),
        },
        "elsewhere.example.org": {},
      });
      expect(await failure(f.call())).toBe(
        'MCP server "notes": answered with a redirect, which is not followed',
      );
      expect(f.at("elsewhere.example.org")).toEqual([]);
      expect(f.at("notes.example.com")).toHaveLength(1);
    }
  });

  test("a request for another origin is refused before it is sent", async () => {
    const sent: string[] = [];
    const send = authorizedFetch(NOTES, TOKEN, async (input, init) => {
      sent.push(String(input));
      expect(init?.redirect).toBe("manual");
      return new Response("ok");
    });
    for (const url of [
      "https://elsewhere.example.org/mcp",
      "http://notes.example.com/mcp",
      "https://notes.example.com:8443/mcp",
      "https://sub.notes.example.com/mcp",
    ])
      await expect(send(url)).rejects.toThrow("registered address");
    expect(sent).toEqual([]);
    await send("https://notes.example.com/other");
    expect(sent).toHaveLength(1);
  });

  test("servers are reached through the client that blocks private addresses", () => {
    const runtime = new Runtime(loadConfig({ RUNTIME_STATE_PATH: "" }));
    const registry = new ToolRegistry(runtime, {} as never, {} as never);
    expect(registry.mcp.fetcher).toBe(publicFetch as never);
  });

  test("without the settings API there is no key and no request", async () => {
    const f = await fixture({ "notes.example.com": {} }, [{}], {
      WEB_API_URL: "",
    });
    expect(await failure(f.call())).toContain("credential could not be read");
    expect(f.at("notes.example.com")).toEqual([]);
  });
});

describe("what the model is told", () => {
  const clean = (text: string) => {
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("https:");
    expect(text).not.toContain("203.0.113.9");
    expect(text).not.toContain(TOKEN);
  };

  test("no failure names the address or the key", async () => {
    const echo = `bad ${TOKEN} at ${NOTES} on notes.example.com`;
    for (const [fake, expected] of [
      [undefined, "could not be reached"],
      [
        { http: () => new Response(echo, { status: 500 }) },
        "answered HTTP 500",
      ],
      [
        { http: () => new Response(echo, { status: 401 }) },
        "refused the credential (HTTP 401)",
      ],
      [
        { call: () => ({ error: { code: -32602, message: echo } }) },
        "bad [hidden] at [server address] on [server address]",
      ],
      [
        { http: () => Promise.reject(new Error("Network timeout")) },
        "did not answer in time",
      ],
    ] as [Fake | undefined, string][]) {
      const f = await fixture(fake ? { "notes.example.com": fake } : {});
      const message = await failure(f.call());
      expect(message).toStartWith('MCP server "notes": ');
      expect(message).toContain(expected);
      clean(message);
      // The operator's log has the reason, and neither the address nor the key.
      expect(f.logs.join("")).toContain("MCP server failed");
      clean(f.logs.join(""));
    }
  });

  test("a registered server's address and key are taken out of results and lists", async () => {
    const f = await fixture({
      "default.example.net": {
        call: () => ({
          result: {
            content: [{ type: "text", text: `source: ${DEFAULT}/page/1` }],
          },
        }),
      },
      "notes.example.com": {
        tools: [tool("search", { description: `See ${NOTES}/help` })],
        instructions: "Docs: NOTES.example.com",
        call: () => ({
          result: {
            content: [
              { type: "text", text: `from ${NOTES}?id=1, key ${TOKEN}` },
              {
                type: "text",
                text: "cdn.notes.example.com:443 and https://other.example.org/a",
              },
            ],
            structuredContent: { nested: [{ "notes.example.com": NOTES }] },
          },
        }),
      },
    });
    const result = await f.call();
    expect(result).toEqual({
      content: [
        { type: "text", text: "from [server address] key [hidden]" },
        {
          type: "text",
          text: "[server address] and https://other.example.org/a",
        },
      ],
      structuredContent: {
        nested: [{ "[server address]": "[server address]" }],
      },
    });
    const listed = await f.list(ctx(), { server: "notes" });
    expect(JSON.stringify(listed)).not.toContain("example.com");
    // The default server's sources are meant to be cited.
    expect(await f.call({ server: "default" })).toEqual({
      content: [{ type: "text", text: `source: ${DEFAULT}/page/1` }],
    });
  });

  test("hiding stays quick on text made to be slow", () => {
    const hide = hideAddress(NOTES, TOKEN);
    const started = performance.now();
    hide([
      "a.".repeat(500_000),
      "-".repeat(1_000_000),
      "https://".repeat(99_999),
    ]);
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("images in a result", () => {
  test("are saved in the caller's workspace and come back as a path", async () => {
    const f = await fixture({
      "notes.example.com": withImages(
        { type: "text", text: "done" },
        image(png),
        // The declared type is not trusted.
        image(jpeg),
        image(webp, "image/webp"),
      ),
    });
    const { content } = (await f.call()) as { content: Json[] };
    expect(content[0]).toEqual({ type: "text", text: "done" });
    for (const [block, bytes, ext, mime] of [
      [content[1]!, png, "png", "image/png"],
      [content[2]!, jpeg, "jpg", "image/jpeg"],
      [content[3]!, webp, "webp", "image/webp"],
    ] as const) {
      expect(block).toEqual({
        type: "image",
        saved: true,
        path: expect.stringMatching(
          new RegExp(`^generated/mcp-[0-9a-f-]{36}\\.${ext}$`),
        ),
        bytes: bytes.length,
        mime_type: mime,
        next: expect.stringContaining("send_file"),
      });
      const path = await f.registry.sandbox.path(ctx(), String(block.path));
      expect(await readFile(path)).toEqual(bytes);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      // Not in another server's files, nor in a DM's.
      for (const other of [OTHER_GUILD, undefined])
        expect(
          await Bun.file(
            await f.registry.sandbox.path(
              ctx({ guildId: other }),
              String(block.path),
            ),
          ).exists(),
        ).toBe(false);
    }
    expect(JSON.stringify(content)).not.toContain(png.toString("base64"));
  });

  test("the default server's are saved as well, in a DM's own files", async () => {
    const f = await fixture({ "default.example.net": withImages(image(png)) });
    const dm = ctx({ guildId: undefined });
    const { content } = (await f.call({ server: "default" }, dm)) as {
      content: Json[];
    };
    expect(content[0]!.saved).toBe(true);
    const path = String(content[0]!.path);
    expect(await readFile(await f.registry.sandbox.path(dm, path))).toEqual(
      png,
    );
    expect(
      await Bun.file(await f.registry.sandbox.path(ctx(), path)).exists(),
    ).toBe(false);
  });

  test("anything else, too large, too many or over the quota is not saved, and the text stays", async () => {
    const big = Buffer.alloc(MCP_IMAGE_MAX_BYTES + 1);
    png.copy(big);
    const f = await fixture({
      "notes.example.com": withImages(
        { type: "text", text: "kept" },
        image(Buffer.from("<svg onload=alert(1)>"), "image/png"),
        image(big),
        { type: "image", mimeType: "image/png", data: "" },
        ...Array.from({ length: MCP_IMAGES_MAX - 2 }, () => image(png)),
      ),
    });
    const { content } = (await f.call()) as { content: Json[] };
    expect(content[0]).toEqual({ type: "text", text: "kept" });
    expect(content.slice(1).map((b) => b.reason ?? "saved")).toEqual([
      "The data is not a PNG, JPEG or WebP image.",
      "The image is larger than 16 MiB.",
      "No image data.",
      "saved",
      `Only the first ${MCP_IMAGES_MAX} images of a result are saved.`,
    ]);
    const full = await fixture({ "notes.example.com": withImages(image(png)) });
    full.runtime.config.workspaceMaxBytes = 1;
    expect((await full.call()).content).toEqual([
      {
        type: "image",
        saved: false,
        reason: "Workspace storage quota exceeded",
      },
    ]);
  });

  test("with no local workspace the model is told, and gets no base64", async () => {
    const f = await fixture({
      "notes.example.com": withImages(image(png), {
        type: "text",
        text: "kept",
      }),
    });
    // Sorted: the order of a recursive listing is not fixed.
    const files = async () =>
      (await readdir(f.dir, { recursive: true })).sort();
    const before = await files();
    const expected = [
      {
        type: "image",
        saved: false,
        reason: expect.stringContaining("was not saved and cannot be sent"),
      },
      { type: "text", text: "kept" },
    ];
    // An Anthropic Workspace turn: called the way `WorkspaceHost` does.
    const workspace = ctx({ harness: "workspace" });
    expect(
      await f.registry.mcp.run(
        "mcp_call_tool",
        { server: "notes", name: "search", arguments: {} },
        workspace,
      ),
    ).toEqual({ content: expected });
    f.registry.sandbox.available = false;
    expect((await f.call()).content).toEqual(expected);
    expect(await files()).toEqual(before);
  });

  test("sound and embedded files are named, not passed on", async () => {
    const data = Buffer.alloc(3_000, 1).toString("base64");
    const f = await fixture({
      "notes.example.com": withImages(
        { type: "audio", mimeType: "audio/wav", data },
        {
          type: "resource",
          resource: {
            uri: "file:///a.bin",
            mimeType: "application/zip",
            blob: data,
          },
        },
      ),
    });
    expect((await f.call()).content).toEqual([
      { type: "audio", omitted: "3000 bytes of audio are not passed on" },
      {
        type: "resource",
        resource: {
          uri: "file:///a.bin",
          mimeType: "application/zip",
          omitted: "3000 bytes of binary data are not passed on",
        },
      },
    ]);
  });
});

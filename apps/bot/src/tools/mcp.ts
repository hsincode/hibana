import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { Logger } from "pino";
import { MCP_DEFAULT_SERVER } from "@hibana/shared/mcp";
import { publicFetch } from "../network";
import type { Runtime } from "../runtime";
import type { Context, Json } from "../types";
import type { Sandbox } from "./sandbox";

// `mcp_list_tools` and `mcp_call_tool` (docs/mcp.md): the server of `mcp_url`,
// if one is set, which every Discord server and DM has, and the servers
// registered on the dashboard, each for the Discord servers listed for it.

const REQUEST_TIMEOUT = 60_000;
/** One of several: a server that hangs must not hold up the list of the others. */
const LIST_TIMEOUT = 20_000;
/** A tool result is cut at 40,000 characters (`agent.ts`), which would drop the
 *  servers at the end of a long list. */
const LIST_BUDGET = 36_000;
const INSTRUCTIONS_MAX = 4_000;
/** Far above what a model is shown; bounds the work of hiding the address. */
const TEXT_BUDGET = 200_000;
export const MCP_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
export const MCP_IMAGES_MAX = 4;

type Fetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
type Target = {
  name: string;
  url: string;
  description?: string;
  /** Registered on the dashboard: its address and key are not the model's to know. */
  registered: boolean;
  has_token?: boolean;
};
type Listing = {
  server: string;
  description?: string;
  instructions?: string;
  tools?: Json[];
  error?: string;
  omitted_tools?: number;
  note?: string;
};

/** What a conversation is told from its start: the servers registered for this
 *  Discord server, with what each is for, or "" when it has none to use. The
 *  tool definitions are the same everywhere and cannot say it, and a model that
 *  does not know a server covers the question never asks for the list. */
export function mcpCatalog(runtime: Runtime, guildId?: string): string {
  if (
    !runtime.config.toolsEnabled ||
    runtime.guild(guildId).mcp_enabled === false
  )
    return "";
  const servers = runtime.mcpServers(guildId);
  if (!servers.length) return "";
  return [
    "This Discord server has these external MCP servers. When a request falls within what one of them is for, use it before searching the web or answering from memory: mcp_list_tools with its name as `server` shows its tools, and mcp_call_tool calls them. If those two tools are not loaded, find them with the tool search first.",
    ...servers.map(({ name, description }) => {
      const about = description.replace(/\s+/g, " ").trim();
      return about ? `- ${name}: ${about}` : `- ${name}`;
    }),
  ].join("\n");
}

/** A failure whose text was written here, so it can be shown as it is. */
class McpRefusal extends Error {}

/** One MCP session: connect, run `fn`, close. */
export async function withMcp<T>(
  url: string,
  fn: (client: Client) => Promise<T>,
  options: { fetch?: Fetch; signal?: AbortSignal } = {},
): Promise<T> {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash)
    throw new McpRefusal("MCP requires public HTTPS");
  const client = new Client({ name: "hibana", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(u, {
    fetch: (options.fetch ?? publicFetch) as typeof fetch,
  });
  try {
    await client.connect(transport, { signal: options.signal });
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

/**
 * Sends the key to the origin it was registered for and nowhere else. A
 * redirect is not followed, wherever it points: `publicFetch` hands it back,
 * and here it ends the request.
 */
export function authorizedFetch(
  url: string,
  token: string | null,
  fetcher: Fetch,
): Fetch {
  const { origin } = new URL(url);
  return async (input, init = {}) => {
    const target = new URL(input instanceof Request ? input.url : input);
    if (target.origin !== origin)
      throw new McpRefusal("tried to leave its registered address");
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    const response = await fetcher(target, {
      ...init,
      headers,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new McpRefusal("answered with a redirect, which is not followed");
    }
    return response;
  };
}

/** Replaces the address and the key of a registered server in anything the
 *  server sent back, at any depth. Other servers' text is left alone. */
export function hideAddress(url: string, token: string | null) {
  const host = new URL(url).hostname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Bounded repeats: the text is the server's, and can be large.
  const name = `(?:[a-z0-9-]{1,63}\\.){0,4}${host}(?::\\d{1,5})?`;
  const address = new RegExp(
    `(?:https?:(?:\\\\?/){2})${name}[^\\s"'<>()\\[\\]{}\\\\]*|(?<![a-z0-9-])${name}(?![a-z0-9-])`,
    "gi",
  );
  let budget = TEXT_BUDGET;
  const text = (value: string) => {
    if (value.length > budget) {
      value = `${value.slice(0, budget)}[cut]`;
      budget = 0;
    } else budget -= value.length;
    if (token) value = value.replaceAll(token, "[hidden]");
    return value.replace(address, "[server address]");
  };
  const walk = (value: unknown): unknown =>
    typeof value === "string"
      ? text(value)
      : Array.isArray(value)
        ? value.map(walk)
        : value && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value).map(([k, v]) => [text(k), walk(v)]),
            )
          : value;
  return walk;
}

/** The format by its first bytes; what the server calls it is not trusted. */
function imageFormat(bytes: Buffer) {
  if (
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return { ext: "png", mime: "image/png" };
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))
    return { ext: "jpg", mime: "image/jpeg" };
  if (
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  )
    return { ext: "webp", mime: "image/webp" };
  return null;
}

const decodedSize = (base64: unknown) =>
  typeof base64 === "string" ? Math.floor((base64.length * 3) / 4) : 0;

/** Keeps the listing under what a tool result can hold: a server that takes
 *  more than its share is listed by tool name, to be asked for on its own. */
function fit(servers: Listing[]): { servers: Listing[] } {
  if (JSON.stringify({ servers }).length <= LIST_BUDGET) return { servers };
  const share = Math.floor(LIST_BUDGET / servers.length);
  return {
    servers: servers.map((s) => {
      if (!s.tools || JSON.stringify(s).length <= share) return s;
      const tools: Json[] = [];
      let size = 400 + (s.description?.length ?? 0);
      for (const tool of s.tools) {
        const brief = {
          name: tool.name,
          description: String(tool.description ?? "").slice(0, 120),
        };
        size += JSON.stringify(brief).length + 1;
        if (size > share) break;
        tools.push(brief);
      }
      return {
        server: s.server,
        description: s.description,
        tools,
        ...(tools.length < s.tools.length
          ? { omitted_tools: s.tools.length - tools.length }
          : {}),
        note: `Input schemas are left out for size. Call mcp_list_tools with server "${s.server}" to read them.`,
      };
    }),
  };
}

export class McpTools {
  /** How servers are reached; tests replace it to stay offline. */
  fetcher: Fetch = publicFetch;
  constructor(
    private runtime: Runtime,
    private sandbox: Sandbox,
    private log?: Logger,
  ) {}

  async run(name: string, a: Json, ctx: Context): Promise<unknown> {
    // Whether to use any is the Discord server's; the servers are the app's (#161).
    if (this.runtime.guild(ctx.guildId).mcp_enabled === false)
      throw new Error("Remote MCP is disabled");
    if (name === "mcp_call_tool") return this.call(a, ctx);
    if (a.server !== undefined)
      return { servers: [await this.list(this.target(a.server, ctx), ctx)] };
    const shared = this.shared();
    const registered = this.registered(ctx);
    if (shared && !registered.length) {
      const { tools } = await this.list(shared, ctx, REQUEST_TIMEOUT);
      return { tools };
    }
    const servers = await Promise.all(
      [...(shared ? [shared] : []), ...registered].map(
        (target): Promise<Listing> =>
          this.list(target, ctx).catch((error: Error) => ({
            server: target.name,
            description: target.description,
            error: error.message,
          })),
      ),
    );
    ctx.signal?.throwIfAborted();
    return fit(servers);
  }

  /** The server of `mcp_url`, or undefined while that setting is empty. */
  private shared(): Target | undefined {
    const url = this.runtime.app().mcp_url;
    return url
      ? { name: MCP_DEFAULT_SERVER, url, registered: false }
      : undefined;
  }
  private registered(ctx: Context): Target[] {
    return this.runtime
      .mcpServers(ctx.guildId)
      .map(({ name, url, description, has_token }) => ({
        name,
        url,
        description,
        has_token,
        registered: true,
      }));
  }
  private target(name: unknown, ctx: Context): Target {
    const found =
      name === undefined || name === MCP_DEFAULT_SERVER
        ? this.shared()
        : this.registered(ctx).find((s) => s.name === name);
    if (!found && name === undefined)
      throw new Error(
        "There is no default MCP server. Pass `server` with a name from mcp_list_tools.",
      );
    // The same answer for one that does not exist and one that is another
    // Discord server's.
    if (!found)
      throw new Error(
        `No MCP server named "${String(name).slice(0, 64)}" is available here. Call mcp_list_tools for the ones that are.`,
      );
    return found;
  }

  /** Runs `fn` on one server. What it throws names the server by its
   *  registered name and says nothing of its address. */
  private async connect<T>(
    target: Target,
    ctx: Context,
    signal: AbortSignal | undefined,
    fn: (client: Client, hide: (value: unknown) => unknown) => Promise<T>,
  ): Promise<T> {
    let token: string | null = null;
    try {
      if (target.has_token)
        token = await this.runtime.mcpCredential(target, ctx.guildId!, signal);
    } catch {
      if (ctx.signal?.aborted) throw new Error("MCP request cancelled");
      this.log?.warn({ server: target.name }, "MCP credential unavailable");
      throw new Error(
        `MCP server "${target.name}": its credential could not be read from the settings API`,
      );
    }
    const hide = target.registered
      ? hideAddress(target.url, token)
      : (value: unknown) => value;
    try {
      return await withMcp(target.url, (client) => fn(client, hide), {
        fetch: target.registered
          ? authorizedFetch(target.url, token, this.fetcher)
          : this.fetcher,
        signal,
      });
    } catch (error) {
      if (ctx.signal?.aborted) throw new Error("MCP request cancelled");
      const reason = this.reason(error, hideAddress(target.url, token));
      this.log?.warn({ server: target.name, reason }, "MCP server failed");
      throw new Error(`MCP server "${target.name}": ${reason}`);
    }
  }
  private reason(error: unknown, hide: (value: unknown) => unknown): string {
    if (error instanceof McpRefusal) return error.message;
    if (error instanceof StreamableHTTPError)
      return error.code === 401 || error.code === 403
        ? `refused the credential (HTTP ${error.code})`
        : `answered HTTP ${error.code}`;
    if (error instanceof McpError)
      return error.code === ErrorCode.RequestTimeout
        ? "did not answer in time"
        : String(hide(error.message.slice(0, 1_000)));
    const { name, message } = (error ?? {}) as Error;
    if (name === "TimeoutError" || message === "Network timeout")
      return "did not answer in time";
    // The SDK checks what came back against the protocol's schemas.
    if (error instanceof SyntaxError || /ZodError$/.test(name ?? ""))
      return "sent a response that could not be read";
    // Anything else is the network's, and names hosts and addresses.
    return "could not be reached";
  }

  private async list(
    target: Target,
    ctx: Context,
    timeout = LIST_TIMEOUT,
  ): Promise<Listing> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(timeout),
      ...(ctx.signal ? [ctx.signal] : []),
    ]);
    return this.connect(target, ctx, signal, async (client, hide) => {
      const tools: Json[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const page = await client.listTools({ cursor }, { signal });
        tools.push(...(page.tools as Json[]));
        cursor = page.nextCursor;
        if (!cursor) break;
      }
      return {
        server: target.name,
        description: target.description || undefined,
        instructions: hide(
          client.getInstructions()?.slice(0, INSTRUCTIONS_MAX),
        ) as string | undefined,
        tools: hide(tools) as Json[],
      };
    });
  }

  private async call(a: Json, ctx: Context) {
    const target = this.target(a.server, ctx);
    return this.connect(target, ctx, ctx.signal, async (client, hide) => {
      const result = (await client.callTool(
        { name: String(a.name), arguments: (a.arguments as Json) ?? {} },
        undefined,
        { timeout: REQUEST_TIMEOUT, signal: ctx.signal },
      )) as Json;
      // Pixels first: they would only be cut in the middle, and the address
      // is looked for in text.
      const content = Array.isArray(result.content)
        ? await this.keepFiles(result.content as Json[], ctx)
        : result.content;
      return hide({ ...result, content });
    });
  }

  /** Replaces the base64 of a result. An image is saved in the workspace of
   *  this server or DM, like a generated one; other binary data is dropped. */
  private async keepFiles(content: Json[], ctx: Context): Promise<Json[]> {
    const release = this.sandbox.lease(ctx);
    try {
      const out: Json[] = [];
      let images = 0;
      for (const block of content) {
        const resource = block?.resource as Json | undefined;
        if (block?.type === "image")
          out.push(await this.saveImage(block.data, images++, ctx));
        else if (block?.type === "audio")
          out.push({
            type: "audio",
            omitted: `${decodedSize(block.data)} bytes of audio are not passed on`,
          });
        else if (resource?.blob !== undefined) {
          const { blob, ...rest } = resource;
          out.push({
            ...block,
            resource: {
              ...rest,
              omitted: `${decodedSize(blob)} bytes of binary data are not passed on`,
            },
          });
        } else out.push(block);
      }
      return out;
    } finally {
      release();
    }
  }
  private async saveImage(
    data: unknown,
    index: number,
    ctx: Context,
  ): Promise<Json> {
    const dropped = (reason: string) => ({
      type: "image",
      saved: false,
      reason,
    });
    // A Workspace turn's files are in Anthropic's container, which takes no
    // file from a tool result, and its send_file reads only from there.
    if (ctx.harness === "workspace" || !this.sandbox.available)
      return dropped(
        "The image was not saved and cannot be sent: this conversation has no local workspace. Calling the tool again gives the same result.",
      );
    if (index >= MCP_IMAGES_MAX)
      return dropped(
        `Only the first ${MCP_IMAGES_MAX} images of a result are saved.`,
      );
    if (typeof data !== "string" || !data) return dropped("No image data.");
    if (decodedSize(data) > MCP_IMAGE_MAX_BYTES + 2)
      return dropped("The image is larger than 16 MiB.");
    const bytes = Buffer.from(data, "base64");
    const format = imageFormat(bytes);
    if (!format) return dropped("The data is not a PNG, JPEG or WebP image.");
    if (bytes.length > MCP_IMAGE_MAX_BYTES)
      return dropped("The image is larger than 16 MiB.");
    const relative = `generated/mcp-${crypto.randomUUID()}.${format.ext}`;
    try {
      // The scope, quota and file mode of every other file tool.
      await this.sandbox.locked(ctx, async () => {
        const path = await this.sandbox.path(ctx, relative);
        await this.sandbox.quota(await this.sandbox.root(ctx), bytes.length);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, bytes, { mode: 0o600, flag: "wx" });
      });
    } catch (error) {
      // The text beside the image is still worth returning. Only the quota's
      // message is known to name no path of the host.
      const quota = "Workspace storage quota exceeded";
      return dropped(
        (error as Error).message === quota
          ? quota
          : "The image could not be written to the workspace.",
      );
    }
    return {
      type: "image",
      saved: true,
      path: relative,
      bytes: bytes.length,
      mime_type: format.mime,
      next: "Use send_file to deliver this image in the current conversation.",
    };
  }
}

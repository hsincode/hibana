import { z } from "zod";
import { mcpUrlSchema } from "./settings";

// External MCP servers registered on the dashboard's 全体の設定 page, next to
// the one of `mcp_url`, if set, that every server and DM has (#161). Each is limited to the
// Discord servers listed for it, and may have a key sent as a Bearer token.
// See docs/mcp.md.

/** The name `mcp_call_tool` uses for the server of `mcp_url`. */
export const MCP_DEFAULT_SERVER = "default";
export const MCP_SERVERS_MAX = 20;
export const MCP_NAME_MAX = 32;
export const MCP_DESCRIPTION_MAX = 500;
export const MCP_GUILDS_MAX = 100;
export const MCP_TOKEN_MIN = 8;
export const MCP_TOKEN_MAX = 4096;

export const mcpNameSchema = z
  .string()
  .trim()
  .max(MCP_NAME_MAX, `名前は ${MCP_NAME_MAX} 文字までです`)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    "名前は英小文字か数字で始め、英小文字・数字・ハイフン・アンダースコアだけを使ってください",
  )
  .refine((name) => name !== MCP_DEFAULT_SERVER, {
    message: `「${MCP_DEFAULT_SERVER}」は、全サーバー共通の MCP の名前なので使えません`,
  });

const descriptionSchema = z
  .string()
  .trim()
  .max(MCP_DESCRIPTION_MAX, `説明は ${MCP_DESCRIPTION_MAX} 文字までです`);

const guildIdsSchema = z
  .array(z.string().regex(/^\d{17,20}$/, "サーバーの ID が正しくありません"))
  .max(MCP_GUILDS_MAX, `使えるサーバーは ${MCP_GUILDS_MAX} 個までです`)
  .transform((ids) => [...new Set(ids)]);

/** It goes into an HTTP header, so only visible ASCII. No message repeats the value. */
const tokenSchema = z
  .string()
  .trim()
  .min(MCP_TOKEN_MIN, `合鍵は ${MCP_TOKEN_MIN} 文字以上にしてください`)
  .max(MCP_TOKEN_MAX, `合鍵は ${MCP_TOKEN_MAX} 文字までです`)
  .regex(
    /^[\x21-\x7e]*$/,
    "合鍵には、空白を含まない半角の値だけを入れてください（先頭の「Bearer」は要りません）",
  );

/** POST /api/mcp-servers. */
export const mcpServerCreateSchema = z
  .object({
    name: mcpNameSchema,
    description: descriptionSchema.default(""),
    url: mcpUrlSchema,
    enabled: z.boolean().default(true),
    guild_ids: guildIdsSchema.default([]),
    token: tokenSchema.nullable().optional(),
  })
  .strict();
export type McpServerCreate = z.infer<typeof mcpServerCreateSchema>;

/** PATCH /api/mcp-servers/:name. The name is the identifier and stays. For the
 *  key: absent keeps the stored one, null removes it. */
export const mcpServerPatchSchema = z
  .object({
    description: descriptionSchema,
    url: mcpUrlSchema,
    enabled: z.boolean(),
    guild_ids: guildIdsSchema,
    token: tokenSchema.nullable(),
  })
  .partial()
  .strict();
export type McpServerPatch = z.infer<typeof mcpServerPatchSchema>;

/**
 * One enabled server as the bot's snapshot has it. The bot writes its snapshot
 * to disk, so the key itself is never in it: `has_token` says that there is
 * one, and the bot asks for it when it connects.
 */
export const mcpSnapshotServerSchema = z.object({
  name: mcpNameSchema,
  description: descriptionSchema,
  url: mcpUrlSchema,
  guild_ids: guildIdsSchema,
  has_token: z.boolean(),
});
export type McpSnapshotServer = z.infer<typeof mcpSnapshotServerSchema>;

/** What someone who may not change them is shown. */
export type McpServerSummary = { name: string; description: string };
/** What a Moderator or an Administrator is shown: whether there is a key, never the key. */
export type McpServerView = McpServerSummary & {
  url: string;
  enabled: boolean;
  guild_ids: string[];
  /** `unreadable`: it was stored under another encryption key. */
  token: "none" | "stored" | "unreadable";
};

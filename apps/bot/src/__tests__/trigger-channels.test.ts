import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message as DiscordMessage } from "discord.js";
import pino from "pino";
import { emptyGuild } from "@hibana/shared/settings";
import { Hibana } from "../bot";
import { loadConfig } from "../config";

const GUILD = "100000000000000001";
const CHOSEN = "400000000000000001";
const FORUM = "400000000000000002";
const OTHER = "400000000000000003";

const message = (
  channelId: string,
  options: { parentId?: string; bot?: boolean } = {},
) =>
  ({
    id: "50000",
    channelId,
    guildId: GUILD,
    content: "hello",
    author: { id: "20000", bot: options.bot ?? false, displayName: "user" },
    member: { displayName: "member" },
    mentions: { users: { has: () => false } },
    pinned: false,
    system: false,
    attachments: new Map(),
    channel: {
      isThread: () => options.parentId !== undefined,
      name: "general",
      parentId: options.parentId ?? "category",
      parent: null,
    },
  }) as unknown as DiscordMessage;

test("a message in a chosen channel, or in a thread of one, starts a turn", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hibana-trigger-channels-"));
  const bot = new Hibana(
    loadConfig({
      HIBANA_DATA_DIR: dir,
      CODEX_PLUS_API_KEY: "test-plus",
      SANDBOX_ENABLED: "false",
      SKILLS_ENABLED: "false",
      LOG_DIR: "",
    }),
    pino({ enabled: false }),
  );
  try {
    (bot.client as { user: { id: string } | null }).user = { id: "30000" };
    bot.runtime.snapshot.guilds[GUILD] = {
      ...emptyGuild(),
      trigger_channels: [CHOSEN, FORUM],
    };
    const answered: string[] = [];
    const inner = bot as unknown as {
      onMessage(m: DiscordMessage): Promise<void>;
      respond(text: string, ctx: { channelId: string }): Promise<void>;
    };
    inner.respond = async (_text, ctx) => void answered.push(ctx.channelId);

    await inner.onMessage(message(CHOSEN));
    await inner.onMessage(message("900000000000000001", { parentId: CHOSEN }));
    await inner.onMessage(message("900000000000000002", { parentId: FORUM }));
    expect(answered).toEqual([
      CHOSEN,
      "900000000000000001",
      "900000000000000002",
    ]);

    answered.length = 0;
    await inner.onMessage(message(OTHER));
    await inner.onMessage(message("900000000000000003", { parentId: OTHER }));
    await inner.onMessage(message(CHOSEN, { bot: true }));
    bot.runtime.snapshot.blocked_users = ["20000"];
    await inner.onMessage(message(CHOSEN));
    expect(answered).toEqual([]);
  } finally {
    await bot.close();
    await rm(dir, { recursive: true, force: true });
  }
});

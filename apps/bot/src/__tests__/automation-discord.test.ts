// Automations on Discord (#234): which roles the bot gives, whom a post pings,
// and what of discord.js's events counts. Nothing here reaches Discord, but
// the reaction events go through discord.js's own handling of the gateway's.
import { describe, expect, test } from "bun:test";
import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  PermissionFlagsBits as P,
} from "discord.js";
import {
  DiscordAutomationTarget,
  listenForAutomations,
} from "../automation-discord";
import type { AutomationEvent } from "../automations";

const GUILD = "123456789012345678";
const CHANNEL = "323456789012345678";
const ROLE = "523456789012345678";
const USER = "623456789012345678";

function setup(
  options: {
    role?: { managed?: boolean; permissions?: bigint; position?: number };
    everyone?: bigint;
    bot?: bigint[];
    channel?: bigint[];
  } = {},
) {
  const done: unknown[][] = [];
  const bot = options.bot ?? [P.ManageRoles];
  const granted = options.channel ?? [
    P.ViewChannel,
    P.SendMessages,
    P.AddReactions,
    P.ReadMessageHistory,
  ];
  const role = {
    id: ROLE,
    managed: options.role?.managed ?? false,
    permissions: { bitfield: options.role?.permissions ?? 0n },
    position: options.role?.position ?? 1,
  };
  const member = {
    displayName: "*エマ*",
    user: { bot: false },
    roles: {
      add: async (r: { id: string }, reason: string) => {
        done.push(["add", r.id, reason]);
      },
      remove: async (r: { id: string }, reason: string) => {
        done.push(["remove", r.id, reason]);
      },
    },
  };
  const guild = {
    id: GUILD,
    name: "牢屋敷",
    roles: {
      cache: new Map([[ROLE, role]]),
      everyone: { permissions: { bitfield: options.everyone ?? 0n } },
    },
    members: {
      me: {
        permissions: { has: (p: bigint) => bot.includes(p) },
        roles: {
          highest: {
            comparePositionTo: (r: { position: number }) => 5 - r.position,
          },
        },
      },
      fetch: async (id: string) => {
        if (id === USER) return member;
        throw Object.assign(new Error("Unknown Member"), { code: 10007 });
      },
    },
  };
  const channel = {
    guildId: GUILD,
    guild,
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor: () => ({
      has: (needed: bigint[]) => needed.every((p) => granted.includes(p)),
    }),
    send: async (message: unknown) => {
      done.push(["send", message]);
    },
    messages: {
      react: async (id: string, emoji: string) => {
        done.push(["react", id, emoji]);
      },
    },
  };
  const target = new DiscordAutomationTarget({
    guilds: { cache: new Map([[GUILD, guild]]) },
    channels: { fetch: async () => channel },
  } as never);
  return { target, done };
}

describe("DiscordAutomationTarget", () => {
  test("gives and takes a role, with the automation as the reason", async () => {
    const { target, done } = setup();
    await target.setRole(GUILD, USER, ROLE, true, "why");
    await target.setRole(GUILD, USER, ROLE, false, "why");
    expect(done).toEqual([
      ["add", ROLE, "why"],
      ["remove", ROLE, "why"],
    ]);
  });

  test.each([
    [
      "that became an Administrator since it was saved",
      { role: { permissions: P.Administrator } },
      "management",
    ],
    ["an integration manages", { role: { managed: true } }, "managed"],
    ["above the bot's own", { role: { position: 9 } }, "not below the bot's"],
    ["level with the bot's own", { role: { position: 5 } }, "not below"],
    ["without Manage Roles", { bot: [] }, "no Manage Roles"],
  ])("refuses a role %s", async (_, options, message) => {
    const { target, done } = setup(options);
    await expect(
      target.setRole(GUILD, USER, ROLE, true, "why"),
    ).rejects.toThrow(message);
    expect(done).toEqual([]);
  });

  test("refuses a role that is not in the server", async () => {
    const { target } = setup();
    await expect(target.setRole(GUILD, USER, "1", true, "why")).rejects.toThrow(
      "is not in server",
    );
  });

  test("a post pings the member and nobody else", async () => {
    const { target, done } = setup();
    await target.post(GUILD, CHANNEL, "@everyone hi", USER);
    expect(done).toEqual([
      [
        "send",
        {
          content: "@everyone hi",
          allowedMentions: { parse: [], users: [USER] },
        },
      ],
    ]);
  });

  test("reacts only with the permissions for it", async () => {
    const ok = setup();
    await ok.target.react(GUILD, CHANNEL, "1", "✅");
    expect(ok.done).toEqual([["react", "1", "✅"]]);
    const no = setup({ channel: [P.ViewChannel, P.SendMessages] });
    await expect(no.target.react(GUILD, CHANNEL, "1", "✅")).rejects.toThrow(
      "may not react",
    );
  });

  test("names are escaped, and a member who left is null", async () => {
    const { target } = setup();
    expect(await target.member(GUILD, USER)).toEqual({
      bot: false,
      name: "\\*エマ\\*",
      server: "牢屋敷",
    });
    expect(await target.member(GUILD, "1")).toBeNull();
  });
});

describe("listenForAutomations", () => {
  function listening() {
    const events: AutomationEvent[] = [];
    // The same options as the bot (apps/bot/src/bot.ts).
    const client = new Client({
      intents: [GatewayIntentBits.Guilds],
      partials: [
        Partials.Channel,
        Partials.Message,
        Partials.Reaction,
        Partials.User,
      ],
    });
    listenForAutomations(client, { handle: (e) => void events.push(e) });
    return { client, events };
  }

  test("a reaction to a message from before the bot started is seen, on and off", () => {
    const { client, events } = listening();
    const internals = client as unknown as {
      user: { id: string };
      application: object;
      guilds: { _add(data: object): unknown };
      actions: Record<string, { handle(data: object): unknown }>;
    };
    // As the gateway's READY sets them.
    internals.user = { id: "1" };
    internals.application = { emojis: { cache: new Map() } };
    internals.guilds._add({
      id: GUILD,
      name: "牢屋敷",
      channels: [{ id: CHANNEL, type: 0, name: "general", guild_id: GUILD }],
      roles: [],
      members: [],
    });
    const data = {
      user_id: USER,
      message_id: "423456789012345678",
      channel_id: CHANNEL,
      guild_id: GUILD,
      emoji: { id: null, name: "❤️" },
    };
    internals.actions.MessageReactionAdd!.handle(data);
    internals.actions.MessageReactionRemove!.handle(data);
    internals.actions.MessageReactionRemove!.handle({
      ...data,
      emoji: { id: ROLE, name: null },
    });
    const event = {
      guildId: GUILD,
      userId: USER,
      channelId: CHANNEL,
      parentId: undefined,
      messageId: data.message_id,
    };
    expect(events).toEqual([
      { ...event, type: "reaction_add", emoji: "❤" },
      { ...event, type: "reaction_remove", emoji: "❤" },
      { ...event, type: "reaction_remove", emoji: ROLE },
    ]);
  });

  test("a member who has yet to accept the rules joins once they have", () => {
    const { client, events } = listening();
    const member = (pending: boolean, bot = false) =>
      ({ id: USER, guild: { id: GUILD }, user: { bot }, pending }) as never;
    client.emit(Events.GuildMemberAdd, member(true));
    expect(events).toEqual([]);
    client.emit(Events.GuildMemberUpdate, member(true), member(false));
    client.emit(Events.GuildMemberUpdate, member(false), member(false));
    expect(events).toEqual([
      { type: "member_join", guildId: GUILD, userId: USER },
    ]);
    client.emit(Events.GuildMemberAdd, member(false));
    client.emit(Events.GuildMemberAdd, member(false, true));
    expect(events).toHaveLength(2);
  });

  test("messages of bots, webhooks, Discord itself and DMs are left out", () => {
    const { client, events } = listening();
    const message = (over: object) =>
      ({
        id: "1",
        guildId: GUILD,
        author: { id: USER, bot: false },
        webhookId: null,
        system: false,
        channel: { id: CHANNEL, isThread: () => false },
        content: "hi",
        ...over,
      }) as never;
    for (const over of [
      { author: { id: USER, bot: true } },
      { webhookId: "1" },
      { system: true },
      { guildId: null },
    ])
      client.emit(Events.MessageCreate, message(over));
    expect(events).toEqual([]);
    client.emit(Events.MessageCreate, message({}));
    expect(events).toHaveLength(1);
  });
});

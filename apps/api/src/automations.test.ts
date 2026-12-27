import { describe, expect, test } from "bun:test";
import type { Automation, AutomationOptions } from "@hibana/shared/automations";
import { createApp, type AppHooks } from "./create-app";
import { guildOptions, type RawGuild } from "./discord";
import { loadTestEnv } from "./env";
import { MemoryStore } from "./store";

const GUILD = "123456789012345678";
const CHANNEL = "323456789012345678";
const MESSAGE = "423456789012345678";
const ROLE = "523456789012345678";
const MOD = "533456789012345678";
const BOOSTER = "543456789012345678";

const options: AutomationOptions = {
  roles: [
    { id: MOD, name: "モデレーター", problem: "management", above_bot: true },
    { id: BOOSTER, name: "Booster", problem: "managed", above_bot: false },
    { id: ROLE, name: "通知", problem: null, above_bot: false },
  ],
  voice_channels: [],
  emojis: [],
  bot_manages_roles: true,
};

async function setup(hooks: AppHooks = {}) {
  const env = loadTestEnv({ adminIds: ["admin-1"] });
  const store = new MemoryStore();
  await store.migrate();
  for (const who of ["member", "manager"]) {
    await store.upsertUser({ discord_id: who, username: who, avatar: null });
    await store.setUserRole(who, "free");
    await store.putSession(`sess-${who}`, who, `tok-${who}`, Date.now() + 6e4);
  }
  const app = createApp(env, store, {
    guildAccess: async () => true,
    guildManage: async (token) => token === "tok-manager",
    automationOptions: async () => options,
    ...hooks,
  });
  const call = (path: string, who = "manager", body?: unknown) =>
    app.handle(
      new Request(`http://127.0.0.1/api/guilds/${GUILD}/${path}`, {
        method: body === undefined ? "GET" : "PUT",
        headers: {
          cookie: `__Host-hibana_session=sess-${who}`,
          origin: "http://127.0.0.1:5173",
          "content-type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  const save = (automations: unknown, who?: string) =>
    call("automations", who, { automations });
  return { app, store, env, call, save };
}

const reactionRole = (over: Partial<Automation> = {}): Automation => ({
  id: "a1",
  name: "通知ロール",
  enabled: true,
  trigger: {
    type: "reaction_add",
    channel_id: CHANNEL,
    message_id: MESSAGE,
    emoji: "👍",
  },
  actions: [{ type: "add_role", role_id: ROLE }],
  ...over,
});

describe("automations API", () => {
  test("Manage Server saves the list, and the bot's snapshot carries it", async () => {
    const { app, env, call, save } = await setup();
    const saved = await save([reactionRole()]);
    expect(saved.status).toBe(200);
    expect((await saved.json()).automations).toEqual([reactionRole()]);
    expect(await (await call("automations", "member")).json()).toEqual({
      automations: [reactionRole()],
      can_edit: false,
    });
    const snapshot = async () =>
      (
        await (
          await app.handle(
            new Request("http://127.0.0.1/internal/snapshot", {
              headers: { authorization: `Bearer ${env.internalToken}` },
            }),
          )
        ).json()
      ).automations;
    expect(await snapshot()).toEqual({ [GUILD]: [reactionRole()] });
    expect((await save([])).status).toBe(200);
    expect(await snapshot()).toEqual({});
  });

  test("a member without Manage Server cannot save", async () => {
    const { store, save } = await setup();
    expect((await save([reactionRole()], "member")).status).toBe(403);
    expect(await store.getAutomations(GUILD)).toEqual([]);
  });

  test("a server the user cannot open answers 404", async () => {
    const { call, save } = await setup({ guildAccess: async () => false });
    expect((await call("automations")).status).toBe(404);
    expect((await call("automation-options")).status).toBe(404);
    expect((await save([reactionRole()])).status).toBe(404);
  });

  test.each([
    ["a management role given", "add_role", MOD, "管理系の権限"],
    ["a management role taken", "remove_role", MOD, "管理系の権限"],
    ["a managed role", "add_role", BOOSTER, "連携サービス"],
    ["@everyone, or a role that is gone", "add_role", GUILD, "見つかりません"],
  ] as const)("refuses %s", async (_, type, role_id, message) => {
    const { store, save } = await setup();
    const res = await save([
      // An automation that is off is checked as well: turning it on is one click.
      reactionRole({ enabled: false, actions: [{ type, role_id }] }),
    ]);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain(message);
    expect(await store.getAutomations(GUILD)).toEqual([]);
  });

  // The roles a message offers (#236) are held to the same rule.
  const picker = (...ids: string[]) =>
    reactionRole({
      trigger: {
        type: "reaction_role",
        channel_id: CHANNEL,
        message_id: MESSAGE,
        roles: ids.map((role_id, i) => ({ emoji: ["👍", "👎"][i]!, role_id })),
        remove: true,
      },
      actions: [],
    });
  test("saves a message to pick roles from, and refuses one with a management role in it", async () => {
    const { store, save } = await setup();
    const refused = await save([picker(ROLE, MOD)]);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain("管理系の権限");
    expect(await store.getAutomations(GUILD)).toEqual([]);
    expect((await save([picker(ROLE)])).status).toBe(200);
    expect(await store.getAutomations(GUILD)).toEqual([picker(ROLE)]);
  });

  test("without Discord's answer a role is not saved unchecked, and a post is", async () => {
    const { store, call, save } = await setup({
      automationOptions: async () => {
        throw new Error("discord down");
      },
    });
    expect((await save([reactionRole()])).status).toBe(502);
    expect((await save([picker(ROLE)])).status).toBe(502);
    expect(await store.getAutomations(GUILD)).toEqual([]);
    expect((await call("automation-options")).status).toBe(502);
    const post = reactionRole({
      actions: [{ type: "post", channel_id: null, text: "hi" }],
    });
    expect((await save([post])).status).toBe(200);
  });

  test.each([
    ["no actions", [reactionRole({ actions: [] })]],
    ["the same id twice", [reactionRole(), reactionRole()]],
    [
      "more than twenty",
      Array.from({ length: 21 }, (_, i) => reactionRole({ id: `a${i}` })),
    ],
    [
      "five actions",
      [
        reactionRole({
          actions: Array.from({ length: 5 }, () => ({
            type: "react" as const,
            emoji: "👍",
          })),
        }),
      ],
    ],
    [
      "a reaction to a member joining",
      [
        reactionRole({
          trigger: { type: "member_join" },
          actions: [{ type: "react", emoji: "👍" }],
        }),
      ],
    ],
    ["a field the schema does not know", [{ ...reactionRole(), when: "x" }]],
  ])("refuses %s", async (_, list) => {
    const { store, save } = await setup();
    expect((await save(list)).status).toBe(400);
    expect(await store.getAutomations(GUILD)).toEqual([]);
  });
});

describe("guildOptions", () => {
  const role = (id: string, position: number, permissions = "0") => ({
    id,
    name: id,
    position,
    managed: false,
    permissions,
  });
  const BOT = "553456789012345678";
  const LEVEL = "563456789012345678";
  const guild: RawGuild = {
    id: GUILD,
    roles: [
      role(GUILD, 0, "2048"),
      role(ROLE, 1),
      role(BOT, 2, String(1n << 28n)),
      role(LEVEL, 2),
      role(MOD, 3, "8"),
    ],
    emojis: [
      { id: MESSAGE, name: "ema", animated: true },
      { id: null, name: "👍" },
    ],
  };
  const above = (o: ReturnType<typeof guildOptions>) =>
    o.roles.filter((r) => r.above_bot).map((r) => r.id);

  test("highest first, without @everyone, and which the bot cannot reach", () => {
    const got = guildOptions(guild, [BOT]);
    // Of two at the same position, Discord puts the older one higher.
    expect(got.roles.map((r) => r.id)).toEqual([MOD, BOT, LEVEL, ROLE]);
    expect(above(got)).toEqual([MOD, BOT]);
    expect(got.roles.map((r) => r.problem)).toEqual([
      "management",
      "management",
      null,
      null,
    ]);
    expect(got.bot_manages_roles).toBe(true);
    expect(got.emojis).toEqual([{ id: MESSAGE, name: "ema", animated: true }]);
  });

  test("a bot with no role reaches none; an unknown one is not guessed at", () => {
    const none = guildOptions(guild, []);
    expect(above(none)).toHaveLength(4);
    expect(none.bot_manages_roles).toBe(false);
    const unknown = guildOptions(guild, null);
    expect(above(unknown)).toEqual([]);
    expect(unknown.bot_manages_roles).toBeNull();
  });
});

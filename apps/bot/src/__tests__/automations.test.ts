// Automations (#234): what sets one off, the order things are done in, and
// the bounds. Discord is a fake.
import { describe, expect, test } from "bun:test";
import type {
  Automation,
  AutomationAction,
  AutomationTrigger,
} from "@hibana/shared/automations";
import {
  AUTOMATION_MESSAGES_PER_MINUTE,
  AUTOMATION_PENDING_MAX,
  Automations,
  fillText,
  triggered,
  type AutomationEvent,
  type AutomationTarget,
} from "../automations";

const GUILD = "123456789012345678";
const CHANNEL = "323456789012345678";
const THREAD = "333456789012345678";
const VOICE = "343456789012345678";
const MESSAGE = "423456789012345678";
const ROLE = "523456789012345678";
const USER = "623456789012345678";

const reacted = (over: object = {}): AutomationEvent =>
  ({
    type: "reaction_add",
    guildId: GUILD,
    userId: USER,
    channelId: CHANNEL,
    messageId: MESSAGE,
    emoji: "👍",
    ...over,
  }) as AutomationEvent;
const onReaction = (over: object = {}): AutomationTrigger =>
  ({
    type: "reaction_add",
    channel_id: CHANNEL,
    message_id: MESSAGE,
    emoji: "👍",
    ...over,
  }) as AutomationTrigger;
const automation = (
  trigger: AutomationTrigger,
  actions: AutomationAction[],
  over: Partial<Automation> = {},
): Automation => ({
  id: "a1",
  name: "通知ロール",
  enabled: true,
  trigger,
  actions,
  ...over,
});
const giveRole: AutomationAction = { type: "add_role", role_id: ROLE };

function setup(
  list: unknown,
  over: Partial<AutomationTarget> = {},
  options: { disabled?: boolean; blocked?: boolean; now?: () => number } = {},
) {
  const calls: unknown[][] = [];
  const errors: string[] = [];
  const automations = new Automations({
    automations: () => ({ [GUILD]: list }),
    disabled: () => options.disabled ?? false,
    blocked: () => options.blocked ?? false,
    report: (e) => errors.push((e as Error).message),
    now: options.now,
    target: {
      member: async () => ({ bot: false, name: "エマ", server: "牢屋敷" }),
      setRole: async (_g, user, role, has, reason) => {
        calls.push([has ? "add" : "remove", user, role, reason]);
      },
      post: async (_g, channel, text) => {
        calls.push(["post", channel, text]);
      },
      react: async (_g, channel, message, emoji) => {
        calls.push(["react", channel, message, emoji]);
      },
      ...over,
    },
  });
  return { automations, calls, errors };
}

describe("triggered", () => {
  const voice = (from: string | null, to: string | null): AutomationEvent => ({
    type: "voice",
    guildId: GUILD,
    userId: USER,
    from,
    to,
  });
  const on = (type: "voice_join" | "voice_leave", channel_id: string | null) =>
    ({ type, channel_id }) as AutomationTrigger;
  const said = (content: string, over = {}): AutomationEvent => ({
    type: "message",
    guildId: GUILD,
    userId: USER,
    channelId: CHANNEL,
    messageId: MESSAGE,
    content,
    ...over,
  });
  test.each<[string, AutomationTrigger, AutomationEvent, boolean]>([
    ["the message and the emoji", onReaction(), reacted(), true],
    ["another emoji", onReaction(), reacted({ emoji: "👎" }), false],
    ["another message", onReaction(), reacted({ messageId: "1" }), false],
    ["taken off", onReaction(), reacted({ type: "reaction_remove" }), false],
    [
      "taken off, waited for",
      onReaction({ type: "reaction_remove" }),
      reacted({ type: "reaction_remove" }),
      true,
    ],
    ["any emoji", onReaction({ emoji: null }), reacted({ emoji: ROLE }), true],
    [
      "U+FE0F left out by the client",
      onReaction({ emoji: "❤️" }),
      reacted({ emoji: "❤" }),
      true,
    ],
    [
      "a custom emoji that was renamed",
      onReaction({ emoji: `<:before:${ROLE}>` }),
      reacted({ emoji: ROLE }),
      true,
    ],
    [
      "any message of the channel, in a thread of it",
      onReaction({ message_id: null }),
      reacted({ messageId: "1", channelId: THREAD, parentId: CHANNEL }),
      true,
    ],
    [
      "any message of the channel, elsewhere",
      onReaction({ message_id: null }),
      reacted({ messageId: "1", channelId: THREAD }),
      false,
    ],
    [
      "words in any channel",
      { type: "message", channel_id: null, match: "contains", text: "入部" },
      said("入部します"),
      true,
    ],
    [
      "words in another channel",
      { type: "message", channel_id: VOICE, match: "contains", text: "入部" },
      said("入部します"),
      false,
    ],
    ["entering voice", on("voice_join", null), voice(null, VOICE), true],
    ["moving within voice", on("voice_join", null), voice("1", VOICE), false],
    ["moving out of nowhere", on("voice_leave", null), voice("1", "2"), false],
    ["leaving voice", on("voice_leave", null), voice(VOICE, null), true],
    [
      "moving into the channel",
      on("voice_join", VOICE),
      voice("1", VOICE),
      true,
    ],
    ["moving out of it", on("voice_leave", VOICE), voice(VOICE, "1"), true],
    ["muting there", on("voice_join", VOICE), voice(VOICE, VOICE), false],
  ])("%s", (_, trigger, event, expected) => {
    expect(triggered(trigger, event)).toBe(expected);
  });
});

test("fillText fills each once, and leaves what it does not know", () => {
  expect(
    fillText("{user_name} が {server} に。{user} {channel} {everyone}", {
      user: "<@1>",
      user_name: "{server}",
      server: "牢屋敷",
    }),
  ).toBe("{server} が 牢屋敷 に。<@1> {channel} {everyone}");
  expect(
    fillText(`${"a".repeat(1999)}{user_name}`, { user_name: "👍" }),
  ).toHaveLength(1999);
});

describe("Automations", () => {
  test("a reaction on the message gives the role, then the rest in order", async () => {
    const s = setup([
      automation(onReaction(), [
        giveRole,
        { type: "post", channel_id: null, text: "{user} {channel}" },
        { type: "react", emoji: "✅" },
      ]),
      automation(onReaction({ emoji: "👎" }), [giveRole], { id: "a2" }),
      automation(onReaction(), [giveRole], { id: "a3", enabled: false }),
    ]);
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(s.calls).toEqual([
      ["add", USER, ROLE, "自動アクション: 通知ロール"],
      ["post", CHANNEL, `<@${USER}> <#${CHANNEL}>`],
      ["react", CHANNEL, MESSAGE, "✅"],
    ]);
    expect(s.errors).toEqual([]);
  });

  test("a post for someone leaving voice names the channel they left", async () => {
    const s = setup([
      automation({ type: "voice_leave", channel_id: null }, [
        { type: "post", channel_id: CHANNEL, text: "{user_name} {channel}" },
      ]),
    ]);
    s.automations.handle({
      type: "voice",
      guildId: GUILD,
      userId: USER,
      from: VOICE,
      to: null,
    });
    await s.automations.idle();
    expect(s.calls).toEqual([["post", CHANNEL, `エマ <#${VOICE}>`]]);
  });

  test("one that fails is reported and the rest still run", async () => {
    const s = setup(
      [
        automation(onReaction(), [
          giveRole,
          { type: "post", channel_id: CHANNEL, text: "hi" },
        ]),
      ],
      {
        setRole: async () => {
          throw new Error("Missing Permissions");
        },
      },
    );
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(s.errors).toEqual(["Missing Permissions"]);
    expect(s.calls).toEqual([["post", CHANNEL, "hi"]]);
  });

  test.each([
    [
      "a bot",
      { member: async () => ({ bot: true, name: "", server: "" }) },
      {},
    ],
    ["someone who has left", { member: async () => null }, {}],
    ["a server where the bot is off", {}, { disabled: true }],
    ["a blocked user", {}, { blocked: true }],
  ])("nothing runs for %s", async (_, over, options) => {
    const s = setup([automation(onReaction(), [giveRole])], over, options);
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(s.calls).toEqual([]);
    expect(s.errors).toEqual([]);
  });

  test("a reaction put on and taken off at once ends without the role", async () => {
    const list = [
      automation(onReaction(), [giveRole]),
      automation(
        onReaction({ type: "reaction_remove" }),
        [{ type: "remove_role", role_id: ROLE }],
        { id: "a2" },
      ),
    ];
    let first = true;
    const has: boolean[] = [];
    const s = setup(list, {
      setRole: async (_g, _u, _r, value) => {
        // The first request is the slow one.
        if (first) {
          first = false;
          await Bun.sleep(20);
        }
        has.push(value);
      },
    });
    s.automations.handle(reacted());
    s.automations.handle(reacted({ type: "reaction_remove" }));
    await s.automations.idle();
    expect(has).toEqual([true, false]);
  });

  describe("a message to pick roles from", () => {
    const OTHER = "533456789012345678";
    const picker = (remove: boolean) =>
      automation(
        {
          type: "reaction_role",
          channel_id: CHANNEL,
          message_id: MESSAGE,
          roles: [
            { emoji: "⚖️", role_id: ROLE },
            { emoji: `<:ema:${VOICE}>`, role_id: OTHER },
          ],
          remove,
        },
        [],
      );
    const off = { type: "reaction_remove" };
    const reason = "自動アクション: 通知ロール";

    test("each emoji gives its own role, and taking it off takes that one", async () => {
      const s = setup([picker(true)]);
      // Discord sends the emoji without U+FE0F or with it; the key has none.
      s.automations.handle(reacted({ emoji: "⚖" }));
      s.automations.handle(reacted({ emoji: VOICE }));
      s.automations.handle(reacted({ emoji: "⚖", ...off }));
      await s.automations.idle();
      expect(s.calls).toEqual([
        ["add", USER, ROLE, reason],
        ["add", USER, OTHER, reason],
        ["remove", USER, ROLE, reason],
      ]);
      expect(s.errors).toEqual([]);
    });

    test("the role stays when it is set to", async () => {
      const s = setup([picker(false)]);
      s.automations.handle(reacted({ emoji: "⚖" }));
      s.automations.handle(reacted({ emoji: "⚖", ...off }));
      await s.automations.idle();
      expect(s.calls).toEqual([["add", USER, ROLE, reason]]);
    });

    test("another emoji, and the same one on another message, do nothing", async () => {
      const s = setup([picker(true)]);
      for (const over of [{ emoji: "👍" }, { emoji: "⚖", messageId: "1" }]) {
        s.automations.handle(reacted(over));
        s.automations.handle(reacted({ ...over, ...off }));
      }
      await s.automations.idle();
      expect(s.calls).toEqual([]);
    });
  });

  test("posts stop at the limit for a minute; roles go on", async () => {
    let now = 1_000_000;
    const s = setup(
      [
        automation(onReaction(), [
          giveRole,
          { type: "post", channel_id: CHANNEL, text: "hi" },
        ]),
      ],
      {},
      { now: () => now },
    );
    const count = (kind: string) => s.calls.filter((c) => c[0] === kind).length;
    const times = AUTOMATION_MESSAGES_PER_MINUTE + 5;
    for (let i = 0; i < times; i++) s.automations.handle(reacted());
    await s.automations.idle();
    expect(count("post")).toBe(AUTOMATION_MESSAGES_PER_MINUTE);
    expect(count("add")).toBe(times);
    now += 60_000;
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(count("post")).toBe(AUTOMATION_MESSAGES_PER_MINUTE + 1);
  });

  test("a flood is cut off, reported once, and what follows it runs", async () => {
    const s = setup([automation(onReaction(), [giveRole])]);
    for (let i = 0; i < AUTOMATION_PENDING_MAX + 50; i++)
      s.automations.handle(reacted({ userId: String(i) }));
    await s.automations.idle();
    expect(s.calls).toHaveLength(AUTOMATION_PENDING_MAX);
    expect(s.errors).toHaveLength(1);
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(s.calls).toHaveLength(AUTOMATION_PENDING_MAX + 1);
  });

  test("closing waits for the one running and leaves out the rest", async () => {
    const s = setup([automation(onReaction(), [giveRole])], {
      member: async () => {
        await Bun.sleep(5);
        return { bot: false, name: "", server: "" };
      },
    });
    s.automations.handle(reacted());
    s.automations.handle(reacted());
    await s.automations.close();
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(s.calls).toEqual([]);
  });

  test("a stored list that does not parse runs nothing", async () => {
    const s = setup([{ ...automation(onReaction(), [giveRole]), id: "" }]);
    s.automations.handle(reacted());
    await s.automations.idle();
    expect(s.calls).toEqual([]);
  });
});

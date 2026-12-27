import { describe, expect, test } from "bun:test";
import {
  automationRoleIds,
  automationSchema,
  emojiKey,
  isAutomationEmoji,
  matchesText,
  parseMessageLink,
  roleProblem,
} from "../automations";

const GUILD = "123456789012345678";
const ID = "223456789012345678";

describe("emoji", () => {
  test.each([
    "👍",
    "❤️",
    "❤",
    "👨‍👩‍👧",
    "🇯🇵",
    "1️⃣",
    "👋🏽",
    `<:ema:${ID}>`,
    `<a:ema_dance:${ID}>`,
  ])("%s is one", (value) => expect(isAutomationEmoji(value)).toBe(true));
  test.each(["", "a", "1", "あ", ":ema:", "👍👍", "👍 ", "あ👍", "<:ema:1>"])(
    "%p is not",
    (value) => expect(isAutomationEmoji(value)).toBe(false),
  );
  test("a custom emoji is its ID, and U+FE0F makes no difference", () => {
    expect(emojiKey(`<:old_name:${ID}>`)).toBe(ID);
    expect(emojiKey("❤️")).toBe(emojiKey("❤"));
  });
});

describe("matchesText", () => {
  test.each([
    ["これはテストです", "contains", "テスト", true],
    ["ＨＥＬＬＯ world", "starts_with", "hello", true],
    ["say hello", "starts_with", "hello", false],
    [" はい ", "equals", "はい", true],
    ["はい、どうぞ", "equals", "はい", false],
    // A pattern is only its characters.
    ["aaaa", "contains", "a+", false],
    ["anything", "contains", "　", false],
  ] as const)("%p %s %p → %p", (content, match, text, expected) =>
    expect(matchesText(content, match, text)).toBe(expected),
  );
});

test("parseMessageLink", () => {
  const ids = { guild_id: GUILD, channel_id: ID, message_id: ID };
  for (const host of ["discord.com", "ptb.discord.com", "discordapp.com"])
    expect(
      parseMessageLink(` https://${host}/channels/${GUILD}/${ID}/${ID} `),
    ).toEqual(ids);
  for (const bad of [
    `https://discord.com/channels/${GUILD}/${ID}`,
    `https://discord.com/channels/@me/${ID}/${ID}`,
    `https://evil.example/channels/${GUILD}/${ID}/${ID}`,
    "",
  ])
    expect(parseMessageLink(bad)).toBeNull();
});

describe("roleProblem", () => {
  const role = (permissions: bigint, over = {}) => ({
    id: ID,
    managed: false,
    permissions,
    ...over,
  });
  const ADMINISTRATOR = 1n << 3n;
  const MENTION_EVERYONE = 1n << 17n;
  const SEND = 1n << 11n;
  test("a plain role may be used; one with power over the server may not", () => {
    expect(roleProblem(role(SEND), GUILD, 0n)).toBeNull();
    expect(roleProblem(role(SEND | ADMINISTRATOR), GUILD, 0n)).toBe(
      "management",
    );
  });
  test("what @everyone already has is not counted", () => {
    expect(roleProblem(role(MENTION_EVERYONE), GUILD, MENTION_EVERYONE)).toBe(
      null,
    );
    expect(roleProblem(role(MENTION_EVERYONE), GUILD, 0n)).toBe("management");
  });
  test("@everyone and a role an integration manages may not be used", () => {
    expect(roleProblem(role(0n, { id: GUILD }), GUILD, 0n)).toBe("everyone");
    expect(roleProblem(role(0n, { managed: true }), GUILD, 0n)).toBe("managed");
  });
});

describe("automationSchema", () => {
  const base = { id: "a", name: "", enabled: true };
  const ok = (value: unknown) => automationSchema.safeParse(value).success;
  test("without a message there is nothing to react to or answer in", () => {
    const react = { type: "react", emoji: "👍" };
    const answer = { type: "post", channel_id: null, text: "hi" };
    const message = {
      type: "message",
      channel_id: null,
      match: "contains",
      text: "a",
    };
    for (const action of [react, answer]) {
      expect(ok({ ...base, trigger: message, actions: [action] })).toBe(true);
      expect(
        ok({ ...base, trigger: { type: "member_join" }, actions: [action] }),
      ).toBe(false);
    }
  });

  describe("reaction_role", () => {
    const OTHER = "323456789012345678";
    const picker = (over: object = {}, rest: object = {}) => ({
      ...base,
      trigger: {
        type: "reaction_role",
        channel_id: ID,
        message_id: ID,
        roles: [
          { emoji: "👍", role_id: ID },
          { emoji: `<:ema:${ID}>`, role_id: OTHER },
        ],
        remove: true,
        ...over,
      },
      actions: [],
      ...rest,
    });
    const pairs = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        emoji: String.fromCodePoint(0x1f600 + i),
        role_id: String(BigInt(ID) + BigInt(i)),
      }));
    test.each<[string, unknown, boolean]>([
      ["an emoji for each role", picker(), true],
      ["twenty of them", picker({ roles: pairs(20) }), true],
      [
        "one more than a message can carry",
        picker({ roles: pairs(21) }),
        false,
      ],
      ["none", picker({ roles: [] }), false],
      ["no message", picker({ message_id: null }), false],
      [
        "the same emoji spelled two ways",
        picker({
          roles: [
            { emoji: "❤️", role_id: ID },
            { emoji: "❤", role_id: OTHER },
          ],
        }),
        false,
      ],
      [
        "the same role twice",
        picker({
          roles: [
            { emoji: "👍", role_id: ID },
            { emoji: "👎", role_id: ID },
          ],
        }),
        false,
      ],
      [
        "actions besides",
        picker({}, { actions: [{ type: "react", emoji: "👍" }] }),
        false,
      ],
    ])("%s", (_, value, expected) => expect(ok(value)).toBe(expected));

    test("automationRoleIds finds the roles in the trigger and in the actions", () => {
      const roles = (value: unknown) =>
        automationRoleIds(automationSchema.parse(value));
      expect(roles(picker())).toEqual([ID, OTHER]);
      expect(
        roles({
          ...base,
          trigger: { type: "member_join" },
          actions: [
            { type: "post", channel_id: ID, text: "hi" },
            { type: "remove_role", role_id: OTHER },
          ],
        }),
      ).toEqual([OTHER]);
    });
  });
});

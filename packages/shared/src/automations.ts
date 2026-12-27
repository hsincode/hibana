import { z } from "zod";

// Automations (自動アクション, #234): per server, something that happens on
// Discord (a reaction, a member joining, a message, voice) and what to do for
// the member who did it (a role, a post, a reaction). They run without a
// model. See docs/automations.md.

export const AUTOMATIONS_MAX = 20;
export const AUTOMATION_ACTIONS_MAX = 4;
/** As many as the different reactions one message can carry on Discord. */
export const AUTOMATION_REACTION_ROLES_MAX = 20;
export const AUTOMATION_NAME_MAX = 100;
export const AUTOMATION_TEXT_MAX = 2000;
export const AUTOMATION_MATCH_MAX = 100;

/** What `{…}` in a post may be; anything else is posted as written. */
export const AUTOMATION_PLACEHOLDERS = [
  "user",
  "user_name",
  "server",
  "channel",
] as const;
export type AutomationPlaceholder = (typeof AUTOMATION_PLACEHOLDERS)[number];

/**
 * Permissions over the server or over other members (Discord's permission
 * bits). A role that adds one of them can be neither given nor taken by an
 * automation: saving one asks for Manage Server, not Manage Roles, so it must
 * not become a way to hand those permissions out (#234).
 */
export const MANAGEMENT_PERMISSIONS = [
  1n << 1n, // Kick Members
  1n << 2n, // Ban Members
  1n << 3n, // Administrator
  1n << 4n, // Manage Channels
  1n << 5n, // Manage Server
  1n << 7n, // View Audit Log
  1n << 13n, // Manage Messages
  1n << 17n, // Mention Everyone
  1n << 22n, // Mute Members
  1n << 23n, // Deafen Members
  1n << 24n, // Move Members
  1n << 27n, // Manage Nicknames
  1n << 28n, // Manage Roles
  1n << 29n, // Manage Webhooks
  1n << 30n, // Manage Expressions
  1n << 33n, // Manage Events
  1n << 34n, // Manage Threads
  1n << 40n, // Time Out Members
  1n << 41n, // View Creator Monetization Analytics
].reduce((all, bit) => all | bit, 0n);

/** Why an automation may not give or take a role, or null when it may. */
export type RoleProblem = "everyone" | "managed" | "management";

/** `everyone`: the permissions of @everyone. What every member already has is
 *  not counted: Discord starts @everyone, and roles copied from it, with some
 *  of these. */
export function roleProblem(
  role: { id: string; managed: boolean; permissions: bigint },
  guildId: string,
  everyone: bigint,
): RoleProblem | null {
  if (role.id === guildId) return "everyone";
  if (role.managed) return "managed";
  if ((role.permissions & ~everyone & MANAGEMENT_PERMISSIONS) !== 0n)
    return "management";
  return null;
}

const CUSTOM_EMOJI = /^<a?:\w{2,32}:(\d{17,20})>$/;

/** An emoji as Discord writes it in a message: a character, or `<:name:id>`. */
export function isAutomationEmoji(value: string): boolean {
  if (CUSTOM_EMOJI.test(value)) return true;
  return (
    value.length <= 32 &&
    /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(value) &&
    [...new Intl.Segmenter().segment(value)].length === 1
  );
}

/** One spelling per emoji: a custom one is its ID (renaming it changes
 *  nothing), and U+FE0F, which clients add or leave out, is dropped. */
export function emojiKey(value: string): string {
  return CUSTOM_EMOJI.exec(value)?.[1] ?? value.replaceAll("\uFE0F", "");
}

/** Full width and half width, upper and lower case count as the same. */
const foldText = (value: string) =>
  value.normalize("NFKC").toLowerCase().trim();

export const AUTOMATION_MATCHES = [
  "contains",
  "equals",
  "starts_with",
] as const;
export type AutomationMatch = (typeof AUTOMATION_MATCHES)[number];

/** Plain text only, never a pattern: a pattern someone saves could keep the
 *  bot busy on every message. */
export function matchesText(
  content: string,
  match: AutomationMatch,
  text: string,
): boolean {
  const said = foldText(content);
  const wanted = foldText(text);
  if (!wanted) return false;
  if (match === "equals") return said === wanted;
  if (match === "starts_with") return said.startsWith(wanted);
  return said.includes(wanted);
}

/** The IDs in a message link, or null when it is not one. */
export function parseMessageLink(
  value: string,
): { guild_id: string; channel_id: string; message_id: string } | null {
  const m =
    /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/.exec(
      value.trim(),
    );
  return m ? { guild_id: m[1]!, channel_id: m[2]!, message_id: m[3]! } : null;
}

const snowflake = z.string().regex(/^\d{17,20}$/, "not a Discord ID");
const emoji = z.string().refine(isAutomationEmoji, "not an emoji");

const reactionFields = {
  channel_id: snowflake,
  /** Null: any message of the channel, its threads included. */
  message_id: snowflake.nullable(),
  /** Null: any emoji. */
  emoji: emoji.nullable(),
};
/** Refuses a second entry with the same key, at the entry's own path. */
const unique =
  <T>(path: string, keyOf: (item: T) => string) =>
  (list: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    list.forEach((item, i) => {
      const key = keyOf(item);
      if (seen.has(key))
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, path],
          message: `duplicate ${path}`,
        });
      seen.add(key);
    });
  };

// Null: any voice channel, and then moving between two of them is neither.
const voiceFields = { channel_id: snowflake.nullable() };

export const automationTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("reaction_add"), ...reactionFields }).strict(),
  z.object({ type: z.literal("reaction_remove"), ...reactionFields }).strict(),
  // One message to pick roles from (#236): each emoji gives its own role, so
  // the roles are here and not among the actions.
  z
    .object({
      type: z.literal("reaction_role"),
      channel_id: snowflake,
      message_id: snowflake,
      roles: z
        .array(z.object({ emoji, role_id: snowflake }).strict())
        .min(1)
        .max(AUTOMATION_REACTION_ROLES_MAX)
        .superRefine(unique("emoji", (r) => emojiKey(r.emoji)))
        // With one role behind two emojis, taking off either would take the
        // role from a member who still has the other one on.
        .superRefine(unique("role_id", (r) => r.role_id)),
      /** Taking the reaction off takes the role too. */
      remove: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal("member_join") }).strict(),
  z
    .object({
      type: z.literal("message"),
      /** Null: any channel. */
      channel_id: snowflake.nullable(),
      match: z.enum(AUTOMATION_MATCHES),
      text: z.string().trim().min(1).max(AUTOMATION_MATCH_MAX),
    })
    .strict(),
  z.object({ type: z.literal("voice_join"), ...voiceFields }).strict(),
  z.object({ type: z.literal("voice_leave"), ...voiceFields }).strict(),
]);

export const automationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("add_role"), role_id: snowflake }).strict(),
  z.object({ type: z.literal("remove_role"), role_id: snowflake }).strict(),
  z
    .object({
      type: z.literal("post"),
      /** Null: the channel it happened in. */
      channel_id: snowflake.nullable(),
      text: z.string().trim().min(1).max(AUTOMATION_TEXT_MAX),
    })
    .strict(),
  z.object({ type: z.literal("react"), emoji }).strict(),
]);

export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;
export type AutomationAction = z.infer<typeof automationActionSchema>;
export type AutomationTriggerType = AutomationTrigger["type"];

/** Whether it happens to a message, which "react" and a post to "the channel
 *  it happened in" need. */
export const hasMessage = (type: AutomationTriggerType) =>
  type === "reaction_add" ||
  type === "reaction_remove" ||
  type === "reaction_role" ||
  type === "message";

export const automationSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/, "bad id"),
    name: z.string().trim().max(AUTOMATION_NAME_MAX),
    enabled: z.boolean(),
    trigger: automationTriggerSchema,
    /** Empty for "reaction_role", which says itself what is done. */
    actions: z.array(automationActionSchema).max(AUTOMATION_ACTIONS_MAX),
  })
  .strict()
  .superRefine((automation, ctx) => {
    const own = automation.trigger.type === "reaction_role";
    if (own !== !automation.actions.length)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["actions"],
        message: own ? "this trigger takes no actions" : "no actions",
      });
    if (hasMessage(automation.trigger.type)) return;
    automation.actions.forEach((action, i) => {
      if (
        action.type === "react" ||
        (action.type === "post" && action.channel_id === null)
      )
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["actions", i],
          message: "this trigger has no message",
        });
    });
  });

export const automationsSchema = z
  .array(automationSchema)
  .max(AUTOMATIONS_MAX)
  .superRefine(unique("id", (a) => a.id));

export type Automation = z.infer<typeof automationSchema>;

/** Every role the automation can give or take. */
export function automationRoleIds({
  trigger,
  actions,
}: Pick<Automation, "trigger" | "actions">): string[] {
  return [
    ...(trigger.type === "reaction_role"
      ? trigger.roles.map((r) => r.role_id)
      : []),
    ...actions.flatMap((a) =>
      a.type === "add_role" || a.type === "remove_role" ? [a.role_id] : [],
    ),
  ];
}

/** Stored rows that no longer parse are dropped, not served half-valid. */
export function parseStoredAutomations(raw: unknown): Automation[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = automationSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** A role as the dashboard offers it. */
export type AutomationRole = {
  id: string;
  name: string;
  problem: RoleProblem | null;
  /** The bot's own highest role is not above it, so Discord would refuse.
   *  Saved all the same: it is put right on Discord, not here. */
  above_bot: boolean;
};

/** What the dashboard's editor chooses from (`GET …/automation-options`). */
export type AutomationOptions = {
  roles: AutomationRole[];
  voice_channels: { id: string; name: string; category: string | null }[];
  emojis: { id: string; name: string; animated: boolean }[];
  /** Whether the bot has Manage Roles; null when it could not be read. */
  bot_manages_roles: boolean | null;
};

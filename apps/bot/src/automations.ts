import {
  AUTOMATION_PLACEHOLDERS,
  AUTOMATION_TEXT_MAX,
  emojiKey,
  matchesText,
  parseStoredAutomations,
  type Automation,
  type AutomationAction,
  type AutomationPlaceholder,
  type AutomationTrigger,
} from "@hibana/shared/automations";

// Automations (自動アクション, #234): when something happens in a server, give
// or take a role, post, or react. No model runs. See docs/automations.md.

/** Events waiting or running at once in a server; more are dropped. A raid or
 *  a reaction spree must not build up a queue that outlives it. */
export const AUTOMATION_PENDING_MAX = 100;
/** Posts and reactions of one automation in any minute. Roles are not
 *  counted: skipping one would leave a member with the wrong roles. */
export const AUTOMATION_MESSAGES_PER_MINUTE = 10;

type Place = {
  channelId: string;
  /** The channel a thread is in: a trigger on that channel covers it. */
  parentId?: string;
};
export type AutomationEvent = { guildId: string; userId: string } & (
  | (Place & {
      type: "reaction_add" | "reaction_remove";
      messageId: string;
      /** As `emojiKey` spells it. */
      emoji: string;
    })
  | (Place & { type: "message"; messageId: string; content: string })
  | { type: "member_join" }
  | { type: "voice"; from: string | null; to: string | null }
);

/** Whether this is what the automation waits for. */
export function triggered(
  trigger: AutomationTrigger,
  event: AutomationEvent,
): boolean {
  switch (trigger.type) {
    case "reaction_add":
    case "reaction_remove":
      if (event.type !== trigger.type) return false;
      if (trigger.emoji !== null && emojiKey(trigger.emoji) !== event.emoji)
        return false;
      // A message is in one channel only, so its ID says enough.
      return trigger.message_id !== null
        ? trigger.message_id === event.messageId
        : inChannel(trigger.channel_id, event);
    case "reaction_role":
      return pickedRole(trigger, event) !== undefined;
    case "message":
      return (
        event.type === "message" &&
        (trigger.channel_id === null || inChannel(trigger.channel_id, event)) &&
        matchesText(event.content, trigger.match, trigger.text)
      );
    case "member_join":
      return event.type === "member_join";
    case "voice_join":
    case "voice_leave": {
      if (event.type !== "voice" || event.from === event.to) return false;
      const [here, other] =
        trigger.type === "voice_join"
          ? [event.to, event.from]
          : [event.from, event.to];
      // Without a channel it is the server's voice as a whole: moving from
      // one channel to another neither enters nor leaves it.
      return trigger.channel_id === null
        ? here !== null && other === null
        : here === trigger.channel_id;
    }
  }
}

/** The role this reaction gives, or takes when it was taken off. */
function pickedRole(
  trigger: Extract<AutomationTrigger, { type: "reaction_role" }>,
  event: AutomationEvent,
): string | undefined {
  if (
    event.type !== "reaction_add" &&
    !(event.type === "reaction_remove" && trigger.remove)
  )
    return undefined;
  if (event.messageId !== trigger.message_id) return undefined;
  return trigger.roles.find((r) => emojiKey(r.emoji) === event.emoji)?.role_id;
}

/** What the event makes the automation do. A reaction role has no actions of
 *  its own: the emoji says which role. */
function actionsFor(
  { trigger, actions }: Automation,
  event: AutomationEvent,
): AutomationAction[] {
  if (trigger.type !== "reaction_role") return actions;
  const role_id = pickedRole(trigger, event);
  if (!role_id) return [];
  return [
    {
      type: event.type === "reaction_remove" ? "remove_role" : "add_role",
      role_id,
    },
  ];
}

const inChannel = (id: string, at: Place) =>
  id === at.channelId || id === at.parentId;

/** The post with its `{…}` filled in, in one pass: a member named
 *  "{server}" stays that. One that has no value here is left as written. */
export function fillText(
  text: string,
  values: Partial<Record<AutomationPlaceholder, string>>,
): string {
  return (
    text
      .replace(
        new RegExp(`\\{(${AUTOMATION_PLACEHOLDERS.join("|")})\\}`, "g"),
        (written, key: AutomationPlaceholder) => values[key] ?? written,
      )
      .slice(0, AUTOMATION_TEXT_MAX)
      // Not half of a character the cut went through.
      .replace(/[\uD800-\uDBFF]$/, "")
  );
}

/** Discord, behind a seam so the rest can be tested. */
export type AutomationTarget = {
  /** Null once the member has left. The names are ready to post. */
  member(
    guildId: string,
    userId: string,
  ): Promise<{ bot: boolean; name: string; server: string } | null>;
  setRole(
    guildId: string,
    userId: string,
    roleId: string,
    has: boolean,
    reason: string,
  ): Promise<void>;
  /** Pings `userId` when the text mentions them, and nobody else. */
  post(
    guildId: string,
    channelId: string,
    text: string,
    userId: string,
  ): Promise<void>;
  react(
    guildId: string,
    channelId: string,
    messageId: string,
    emoji: string,
  ): Promise<void>;
};

export type AutomationsOptions = {
  /** Every server's automations, as the runtime holds them now. */
  automations: () => Record<string, unknown>;
  /** Servers where the bot is switched off (bot_disabled) run nothing. */
  disabled: (guildId: string) => boolean;
  /** Users who may not use the bot (blocked_users) trigger nothing. */
  blocked: (userId: string) => boolean;
  target: AutomationTarget;
  report: (error: unknown) => void;
  log?: (message: string, fields: Record<string, unknown>) => void;
  now?: () => number;
};

export class Automations {
  /** Parsed once per list the snapshot holds: every message asks for it. */
  private parsed = new WeakMap<object, Automation[]>();
  /** The last run of each member in each server, which the next waits for. */
  private tails = new Map<string, Promise<void>>();
  private pending = new Map<string, number>();
  private dropping = new Set<string>();
  /** `<guild>:<automation id>` → when it posted or reacted in the last minute. */
  private sent = new Map<string, number[]>();
  private closed = false;
  private now: () => number;
  constructor(private o: AutomationsOptions) {
    this.now = o.now ?? Date.now;
  }

  /** Starts what the event triggers. A member's events run one at a time, in
   *  the order they happened, so a reaction put on and taken off at once
   *  ends without the role. */
  handle(event: AutomationEvent) {
    if (this.closed) return;
    const { guildId, userId } = event;
    const due = this.list(guildId).filter(
      (a) => a.enabled && triggered(a.trigger, event),
    );
    if (!due.length || this.o.disabled(guildId) || this.o.blocked(userId))
      return;
    const waiting = this.pending.get(guildId) ?? 0;
    if (waiting >= AUTOMATION_PENDING_MAX) {
      // Once per flood, not once per event.
      if (!this.dropping.has(guildId)) {
        this.dropping.add(guildId);
        this.o.report(
          new Error(`Automations: too many events in server ${guildId}`),
        );
      }
      return;
    }
    this.pending.set(guildId, waiting + 1);
    const key = `${guildId}:${userId}`;
    const run = (this.tails.get(key) ?? Promise.resolve())
      .then(() => this.run(due, event))
      .catch(this.o.report)
      .then(() => {
        const left = this.pending.get(guildId)! - 1;
        if (left) this.pending.set(guildId, left);
        else {
          this.pending.delete(guildId);
          this.dropping.delete(guildId);
        }
        if (this.tails.get(key) === run) this.tails.delete(key);
      });
    this.tails.set(key, run);
  }

  /** Settles once everything triggered so far has finished. */
  async idle() {
    while (this.tails.size) await Promise.all([...this.tails.values()]);
  }

  /** Takes no more events, leaves out those still waiting, and waits for the
   *  ones running. */
  async close() {
    this.closed = true;
    await this.idle();
  }

  private list(guildId: string): Automation[] {
    const raw = this.o.automations()[guildId];
    if (!Array.isArray(raw)) return [];
    let list = this.parsed.get(raw);
    if (!list) this.parsed.set(raw, (list = parseStoredAutomations(raw)));
    return list;
  }

  private async run(due: Automation[], event: AutomationEvent) {
    if (this.closed) return;
    const member = await this.o.target.member(event.guildId, event.userId);
    // Never for a bot, this one included: its own posts and reactions would
    // set off the next.
    if (!member || member.bot) return;
    for (const automation of due) {
      this.o.log?.("Automation", {
        guild: event.guildId,
        automation: automation.id,
        trigger: automation.trigger.type,
      });
      for (const action of actionsFor(automation, event)) {
        if (this.closed) return;
        // One that fails is reported, and the rest still run.
        await this.act(automation, action, event, member).catch(this.o.report);
      }
    }
  }

  private async act(
    automation: Automation,
    action: AutomationAction,
    event: AutomationEvent,
    member: { name: string; server: string },
  ) {
    const { guildId, userId } = event;
    if (action.type === "add_role" || action.type === "remove_role")
      return this.o.target.setRole(
        guildId,
        userId,
        action.role_id,
        action.type === "add_role",
        `自動アクション: ${automation.name || automation.id}`,
      );
    if (!this.maySend(`${guildId}:${automation.id}`)) {
      this.o.log?.("Automation over its limit", {
        guild: guildId,
        automation: automation.id,
        action: action.type,
      });
      return;
    }
    const at =
      event.type === "voice"
        ? automation.trigger.type === "voice_join"
          ? event.to
          : event.from
        : event.type === "member_join"
          ? null
          : event.channelId;
    if (action.type === "react") {
      if ("messageId" in event)
        await this.o.target.react(
          guildId,
          event.channelId,
          event.messageId,
          action.emoji,
        );
      return;
    }
    const channelId = action.channel_id ?? at;
    if (!channelId) return;
    await this.o.target.post(
      guildId,
      channelId,
      fillText(action.text, {
        user: `<@${userId}>`,
        user_name: member.name,
        server: member.server,
        channel: at ? `<#${at}>` : undefined,
      }),
      userId,
    );
  }

  private maySend(key: string): boolean {
    const now = this.now();
    // Automations that are gone, or quiet, leave nothing behind.
    if (this.sent.size > 1000)
      for (const [k, times] of this.sent)
        if (now - times.at(-1)! >= 60_000) this.sent.delete(k);
    const recent = (this.sent.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= AUTOMATION_MESSAGES_PER_MINUTE) return false;
    this.sent.set(key, [...recent, now]);
    return true;
  }
}

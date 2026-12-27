import {
  escapeMarkdown,
  Events,
  PermissionFlagsBits,
  type Channel,
  type Client,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import { emojiKey, roleProblem } from "@hibana/shared/automations";
import type {
  AutomationEvent,
  Automations,
  AutomationTarget,
} from "./automations";
import { ownChannel, sendPermission } from "./discord-channel";

/** What automations do on Discord. Whoever saved one is not there to be asked
 *  for a permission, so the checks are the bot's own. */
export class DiscordAutomationTarget implements AutomationTarget {
  constructor(private client: Client) {}

  async member(guildId: string, userId: string) {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return null;
    const member = await guild.members.fetch(userId).catch((e) => {
      if ((e as { code?: unknown }).code === 10007) return null; // Unknown Member
      throw e;
    });
    return (
      member && {
        bot: member.user.bot,
        name: escapeMarkdown(member.displayName),
        server: escapeMarkdown(guild.name),
      }
    );
  }

  async setRole(
    guildId: string,
    userId: string,
    roleId: string,
    has: boolean,
    reason: string,
  ) {
    const guild = this.client.guilds.cache.get(guildId);
    const role = guild?.roles.cache.get(roleId);
    if (!guild || !role)
      throw new Error(`Automation: role ${roleId} is not in server ${guildId}`);
    // Checked when it was saved too, but a role can be changed after that.
    const problem = roleProblem(
      {
        id: role.id,
        managed: role.managed,
        permissions: role.permissions.bitfield,
      },
      guildId,
      guild.roles.everyone.permissions.bitfield,
    );
    if (problem)
      throw new Error(
        `Automation: role ${roleId} may not be given or taken (${problem})`,
      );
    const me = guild.members.me ?? (await guild.members.fetchMe());
    if (!me.permissions.has(PermissionFlagsBits.ManageRoles))
      throw new Error(
        `Automation: the bot has no Manage Roles in server ${guildId}`,
      );
    if (me.roles.highest.comparePositionTo(role) <= 0)
      throw new Error(`Automation: role ${roleId} is not below the bot's own`);
    // Asked of Discord even when the cache says it is so already: right after
    // a change the cache is still the one from before it.
    const { roles } = await guild.members.fetch(userId);
    await (has ? roles.add(role, reason) : roles.remove(role, reason));
  }

  async post(guildId: string, channelId: string, text: string, userId: string) {
    const channel = await ownChannel(
      this.client,
      guildId,
      channelId,
      "Automation post",
      (c) => [sendPermission(c)],
      "post",
    );
    await channel.send({
      content: text,
      allowedMentions: { parse: [], users: [userId] },
    });
  }

  async react(
    guildId: string,
    channelId: string,
    messageId: string,
    emoji: string,
  ) {
    const channel = await ownChannel(
      this.client,
      guildId,
      channelId,
      "Automation reaction",
      () => [
        PermissionFlagsBits.AddReactions,
        PermissionFlagsBits.ReadMessageHistory,
      ],
      "react",
    );
    await channel.messages.react(messageId, emoji);
  }
}

const place = (channel: Channel) => ({
  channelId: channel.id,
  parentId: channel.isThread() ? (channel.parentId ?? undefined) : undefined,
});

/** Hands what happens in the bot's servers to the automations. Bots are left
 *  out here where the event says so, and again before anything runs. */
export function listenForAutomations(
  client: Client,
  automations: Pick<Automations, "handle">,
) {
  const reaction =
    (type: "reaction_add" | "reaction_remove") =>
    (
      { message, emoji }: MessageReaction | PartialMessageReaction,
      user: User | PartialUser,
    ) => {
      if (!message.guildId || user.bot) return;
      automations.handle({
        type,
        guildId: message.guildId,
        userId: user.id,
        ...place(message.channel),
        messageId: message.id,
        emoji: emoji.id ?? emojiKey(emoji.name ?? ""),
      });
    };
  client.on(Events.MessageReactionAdd, reaction("reaction_add"));
  client.on(Events.MessageReactionRemove, reaction("reaction_remove"));
  client.on(Events.MessageCreate, (m) => {
    if (!m.guildId || m.author.bot || m.webhookId || m.system) return;
    automations.handle({
      type: "message",
      guildId: m.guildId,
      userId: m.author.id,
      ...place(m.channel),
      messageId: m.id,
      content: m.content,
    });
  });
  const joined = (member: {
    id: string;
    guild: { id: string };
    user: { bot: boolean };
  }) => {
    if (member.user.bot) return;
    const event: AutomationEvent = {
      type: "member_join",
      guildId: member.guild.id,
      userId: member.id,
    };
    automations.handle(event);
  };
  // A server may ask new members to accept its rules first (`pending`). They
  // count as joined once they have: a role given before would let them past.
  client.on(Events.GuildMemberAdd, (m) => {
    if (!m.pending) joined(m);
  });
  client.on(Events.GuildMemberUpdate, (before, after) => {
    if (before.pending && !after.pending) joined(after);
  });
  client.on(Events.VoiceStateUpdate, (before, after) => {
    if (before.channelId === after.channelId || after.member?.user.bot) return;
    automations.handle({
      type: "voice",
      guildId: after.guild.id,
      userId: after.id,
      from: before.channelId,
      to: after.channelId,
    });
  });
}

import {
  PermissionFlagsBits,
  type Client,
  type GuildTextBasedChannel,
} from "discord.js";

/** A server's text channel that the bot itself may act in, for what runs
 *  without anyone asking in the moment: scheduled actions (#163) and
 *  automations (#234). The channel must be in the server, and the bot must
 *  see it and have the permissions. `label` starts the error. */
export async function ownChannel(
  client: Client,
  guildId: string,
  channelId: string,
  label: string,
  needed: (channel: GuildTextBasedChannel) => bigint[],
  may: string,
): Promise<GuildTextBasedChannel> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !("guildId" in channel) || channel.guildId !== guildId)
    throw new Error(
      `${label}: channel ${channelId} is not in server ${guildId}`,
    );
  if (!channel.isTextBased() || !("send" in channel))
    throw new Error(`${label}: channel ${channelId} takes no messages`);
  const me =
    channel.guild.members.me ?? (await channel.guild.members.fetchMe());
  if (
    !channel
      .permissionsFor(me)
      ?.has([PermissionFlagsBits.ViewChannel, ...needed(channel)])
  )
    throw new Error(`${label}: the bot may not ${may} in channel ${channelId}`);
  return channel;
}

export const sendPermission = (channel: GuildTextBasedChannel) =>
  channel.isThread()
    ? PermissionFlagsBits.SendMessagesInThreads
    : PermissionFlagsBits.SendMessages;

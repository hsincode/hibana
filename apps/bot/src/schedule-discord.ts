import {
  AttachmentBuilder,
  PermissionFlagsBits,
  type Client,
} from "discord.js";
import { ownChannel, sendPermission } from "./discord-channel";
import type { ScheduleTarget } from "./schedules";

/** Where the bot can be in voice in a server: a `/join` conversation or a
 *  recording. A server has one voice connection, so at most one answers. */
type VoicePlayer = {
  play(guildId: string, path: string, maxMs: number): Promise<boolean>;
};

/** Scheduled actions on Discord. Nobody asked for them in the moment, so the
 *  checks are the bot's own: the channel must be in the server, and the bot
 *  must be able to see it, send there and attach files. */
export class DiscordScheduleTarget implements ScheduleTarget {
  constructor(
    private client: Client,
    private voices: VoicePlayer[],
  ) {}

  async post(
    guildId: string,
    channelId: string,
    message: { text: string; file?: { name: string; data: Buffer } },
  ) {
    const channel = await ownChannel(
      this.client,
      guildId,
      channelId,
      "Scheduled post",
      (c) => [
        sendPermission(c),
        ...(message.file ? [PermissionFlagsBits.AttachFiles] : []),
      ],
      message.file ? "post files" : "post",
    );
    await channel.send({
      content: message.text.trim() || undefined,
      files: message.file
        ? [
            new AttachmentBuilder(message.file.data, {
              name: message.file.name,
            }),
          ]
        : undefined,
      allowedMentions: { parse: [] },
    });
  }

  async play(guildId: string, path: string, maxMs: number) {
    for (const voice of this.voices)
      if (await voice.play(guildId, path, maxMs)) return "played" as const;
    return "absent" as const;
  }
}

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Client, PermissionFlagsBits } from "discord.js";
import {
  PERSONA_PRESETS,
  type Persona,
  type PersonaPreset,
} from "@hibana/shared/settings";
import { atomicJson, readJson } from "./io";

/** What a server shows for the bot; a null avatar is the bot's own, global
 *  one. */
export type Profile = { name: string; avatar: Buffer | null };

export interface ProfileTarget {
  /** Every server the bot is in; `ready` is false during a Discord outage. */
  guilds(): { id: string; ready: boolean }[];
  apply(guildId: string, profile: Profile): Promise<void>;
}

const ICONS = join(import.meta.dir, "../../../packages/shared/personas");
const TICK_MS = 5_000;
/** Discord limits how often an avatar may change. */
const RETRY_MS = 10 * 60_000;

/** The profile a preset gives. The bot's own icon is 桜羽エマ's, so the
 *  default clears the server's; its own name is not (Ema), so the default
 *  sets one. 火花 has a name and no icon. */
export async function presetProfile(id: PersonaPreset): Promise<Profile> {
  return {
    name: PERSONA_PRESETS.find((p) => p.id === id)!.label,
    avatar:
      id === "default" || id === "hibana"
        ? null
        : await readFile(join(ICONS, `${id}.png`)),
  };
}

/**
 * Gives the bot, in each server, the name and icon of the preset persona
 * picked there (decision record: #246). It compares the settings with what it
 * applied last, so a restart changes nothing and a server that never picked
 * another preset keeps the nickname its people gave the bot. A custom persona
 * leaves the profile as it is.
 */
export class PersonaProfiles {
  private applied: Record<string, PersonaPreset> = {};
  private readonly retryAt = new Map<string, number>();
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(
    private readonly options: {
      statePath: string;
      persona: (guildId: string) => Persona;
      target: ProfileTarget;
      report: (error: unknown) => void;
      now?: () => number;
    },
  ) {}

  async start() {
    this.applied = await readJson(this.options.statePath, {});
    this.timer = setInterval(() => {
      this.running ??= this.sync()
        .catch(this.options.report)
        .finally(() => (this.running = undefined));
    }, TICK_MS);
  }

  async close() {
    clearInterval(this.timer);
    await this.running;
  }

  async sync() {
    const now = this.options.now ?? Date.now;
    const guilds = this.options.target.guilds();
    // Leaving a server drops the profile the bot had there.
    const here = new Set(guilds.map((g) => g.id));
    for (const id of Object.keys(this.applied))
      if (!here.has(id)) await this.record(id, "default");
    for (const { id, ready } of guilds) {
      if (!ready || (this.retryAt.get(id) ?? 0) > now()) continue;
      const persona = this.options.persona(id);
      if (persona === "custom") continue;
      if (persona === (this.applied[id] ?? "default")) continue;
      try {
        await this.options.target.apply(id, await presetProfile(persona));
        this.retryAt.delete(id);
        await this.record(id, persona);
      } catch (e) {
        this.retryAt.set(id, now() + RETRY_MS);
        this.options.report(e);
      }
    }
  }

  private async record(id: string, persona: PersonaPreset) {
    if (persona === "default") delete this.applied[id];
    else this.applied[id] = persona;
    await atomicJson(this.options.statePath, this.applied);
  }
}

export class DiscordProfileTarget implements ProfileTarget {
  constructor(private readonly client: Client) {}
  guilds() {
    return [...this.client.guilds.cache.values()].map((g) => ({
      id: g.id,
      ready: g.available,
    }));
  }
  async apply(guildId: string, { name, avatar }: Profile) {
    const guild = await this.client.guilds.fetch(guildId);
    const me = guild.members.me ?? (await guild.members.fetchMe());
    await guild.members.editMe({
      avatar,
      // Without the permission Discord refuses the whole request; the icon
      // needs none, so it still changes.
      ...(me.permissions.has(PermissionFlagsBits.ChangeNickname)
        ? { nick: name }
        : {}),
      reason: "Persona",
    });
  }
}

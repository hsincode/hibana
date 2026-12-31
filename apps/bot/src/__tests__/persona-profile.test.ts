import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PermissionsBitField, type Client } from "discord.js";
import { PERSONA_PRESETS, type Persona } from "@hibana/shared/settings";
import {
  DiscordProfileTarget,
  PersonaProfiles,
  presetProfile,
  type Profile,
} from "../persona-profile";

async function setup() {
  const statePath = join(await mkdtemp(join(tmpdir(), "profile-")), "s.json");
  const personas: Record<string, Persona> = { a: "default", b: "default" };
  const guilds = [
    { id: "a", ready: true },
    { id: "b", ready: true },
  ];
  const calls: [string, Profile][] = [];
  const state = { fail: false, now: 0, errors: 0 };
  const make = async () => {
    const profiles = new PersonaProfiles({
      statePath,
      persona: (id) => personas[id]!,
      target: {
        guilds: () => guilds,
        apply: async (id, profile) => {
          if (state.fail) throw new Error("too fast");
          calls.push([id, profile]);
        },
      },
      report: () => state.errors++,
      now: () => state.now,
    });
    await profiles.start();
    await profiles.close();
    return profiles;
  };
  const names = () => calls.map(([id, p]) => [id, p.name, !!p.avatar]);
  return { personas, guilds, state, make, names };
}

test("a server gets the picked preset's name and icon once, and the default clears them", async () => {
  const t = await setup();
  const profiles = await t.make();
  // Nothing was picked: a nickname people gave the bot stays.
  await profiles.sync();
  expect(t.names()).toEqual([]);

  t.personas.a = "sherry";
  await profiles.sync();
  await profiles.sync();
  expect(t.names()).toEqual([["a", "橘シェリー", true]]);

  // A restart remembers it, and a custom persona keeps it.
  const next = await t.make();
  await next.sync();
  t.personas.a = "custom";
  await next.sync();
  expect(t.names()).toHaveLength(1);

  t.personas.a = "hibana";
  await next.sync();
  t.personas.a = "default";
  await next.sync();
  expect(t.names().slice(1)).toEqual([
    ["a", "火花", false],
    ["a", null, false],
  ]);
});

test("a refused change is tried again later, and an unavailable server waits", async () => {
  const t = await setup();
  const profiles = await t.make();
  t.personas.a = "hiro";
  t.state.fail = true;
  await profiles.sync();
  t.state.fail = false;
  await profiles.sync();
  expect(t.state.errors).toBe(1);
  expect(t.names()).toEqual([]);
  t.state.now = 10 * 60_000;
  t.guilds[0]!.ready = false;
  await profiles.sync();
  expect(t.names()).toEqual([]);
  t.guilds[0]!.ready = true;
  await profiles.sync();
  expect(t.names()).toEqual([["a", "二階堂ヒロ", true]]);

  // Leaving and joining again starts from the bot's own profile.
  const [left] = t.guilds.splice(0, 1);
  await profiles.sync();
  t.guilds.push(left!);
  await profiles.sync();
  expect(t.names()).toHaveLength(2);
});

test("every preset has a profile, and its icon is a PNG", async () => {
  for (const { id, label } of PERSONA_PRESETS) {
    const { name, avatar } = await presetProfile(id);
    expect(name).toBe(id === "default" ? null : label);
    if (["default", "hibana"].includes(id)) expect(avatar).toBeNull();
    else expect(avatar!.subarray(1, 4).toString()).toBe("PNG");
  }
});

test("without Change Nickname only the icon is sent", async () => {
  const sent: object[] = [];
  const target = (permission: bigint) =>
    new DiscordProfileTarget({
      guilds: {
        fetch: async () => ({
          members: {
            me: { permissions: new PermissionsBitField(permission) },
            editMe: async (body: object) => sent.push(body),
          },
        }),
      },
    } as unknown as Client);
  const profile = { name: "火花", avatar: null };
  await target(PermissionsBitField.Flags.ChangeNickname).apply("1", profile);
  await target(0n).apply("1", profile);
  expect(sent).toEqual([
    { avatar: null, nick: "火花", reason: "Persona" },
    { avatar: null, reason: "Persona" },
  ]);
});

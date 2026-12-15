import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../config";
import { Sandbox } from "../tools/sandbox";
import type { Context } from "../types";

const ctx: Context = {
  guildId: "100",
  channelId: "200",
  userId: "300",
  botId: "400",
  thread: false,
  depth: 0,
  delivered: false,
};

async function sandboxWith(minFree: string | undefined) {
  const root = await mkdtemp(join(tmpdir(), "hibana-free-space-"));
  const config = loadConfig({
    SANDBOX_WORKSPACE_ROOT: root,
    ...(minFree === undefined ? {} : { SANDBOX_MIN_FREE_BYTES: minFree }),
  });
  return {
    config,
    sandbox: new Sandbox(config),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

test("the free space floor defaults to 1 GiB and can be turned off", async () => {
  const a = await sandboxWith(undefined);
  const b = await sandboxWith("0");
  try {
    expect(a.config.workspaceMinFreeBytes).toBe(1024 ** 3);
    expect(b.config.workspaceMinFreeBytes).toBe(0);
    expect(() => loadConfig({ SANDBOX_MIN_FREE_BYTES: "-1" })).toThrow();
  } finally {
    await a.close();
    await b.close();
  }
});

// Production, 2026-12-14: the workspace limits (3 GB and 8 GB) were above
// what the disk had free, so a workspace filled the disk (#211).
test("workspace writes are refused below the free space floor", async () => {
  const s = await sandboxWith(String(Number.MAX_SAFE_INTEGER));
  try {
    await expect(s.sandbox.write(ctx, "a.txt", "x")).rejects.toThrow(
      /free disk space/i,
    );
  } finally {
    await s.close();
  }
});

test("workspace writes go through with the floor turned off", async () => {
  const s = await sandboxWith("0");
  try {
    expect(await s.sandbox.write(ctx, "a.txt", "x")).toMatchObject({
      ok: true,
      bytes: 1,
    });
  } finally {
    await s.close();
  }
});

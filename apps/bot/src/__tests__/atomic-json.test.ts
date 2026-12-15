import { expect, test } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicJson } from "../io";

test("atomicJson replaces the file and leaves no temporary file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hibana-atomic-json-"));
  try {
    const path = join(dir, "state.json");
    await atomicJson(path, { a: 1 });
    await atomicJson(path, { a: 2 });
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ a: 2 });
    expect(await readdir(dir)).toEqual(["state.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Production, 2026-12-14: saves that failed on a full disk left 58
// `*.json.<uuid>.tmp` files behind (#211). A rename that fails takes the same
// path as a write that fails.
test("atomicJson removes its temporary file when the save fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hibana-atomic-json-"));
  try {
    const path = join(dir, "state.json");
    await mkdir(path);
    await writeFile(join(path, "occupied"), "");
    await expect(atomicJson(path, { a: 1 })).rejects.toThrow();
    expect(await readdir(dir)).toEqual(["state.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

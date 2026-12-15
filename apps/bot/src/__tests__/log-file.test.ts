import { describe, expect, test } from "bun:test";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { dailyLogFile } from "../log-file";

const enospc = () =>
  Object.assign(new Error("ENOSPC: no space left on device, write"), {
    code: "ENOSPC",
  });

/** Write one line and resolve with the error the destination's callback got. */
const writeLine = (destination: Writable, line: string) =>
  new Promise<Error | null | undefined>((resolve) =>
    destination.write(line, (error) => resolve(error)),
  );

async function withDir<T>(fn: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), "hibana-log-file-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("daily log file", () => {
  test("writes each UTC day to its own file", () =>
    withDir(async (dir) => {
      let day = "2026-12-14";
      const log = await dailyLogFile(dir, { today: () => day });
      expect(await writeLine(log.destination, "a\n")).toBeFalsy();
      day = "2026-12-15";
      expect(await writeLine(log.destination, "b\n")).toBeFalsy();
      log.end();
      await Bun.sleep(20);
      expect((await readdir(dir)).sort()).toEqual([
        "hibana-2026-12-14.log",
        "hibana-2026-12-15.log",
      ]);
      expect(await readFile(join(dir, "hibana-2026-12-15.log"), "utf8")).toBe(
        "b\n",
      );
    }));

  // Production, 2026-12-14: a full disk made a log line fail, the destination
  // emitted "error" with no listener and the process exited (#211).
  test("a failed write does not error the destination, and the next line opens the file again", () =>
    withDir(async (dir) => {
      const reports: string[] = [];
      const lines: string[] = [];
      let opened = 0;
      const log = await dailyLogFile(dir, {
        today: () => "2026-12-14",
        report: (message) => reports.push(message),
        open: () => {
          const full = opened++ === 0;
          return new Writable({
            write(chunk, _encoding, callback) {
              if (full) return callback(enospc());
              lines.push(String(chunk));
              callback();
            },
          });
        },
      });
      const errors: unknown[] = [];
      log.destination.on("error", (error) => errors.push(error));
      expect(await writeLine(log.destination, "lost\n")).toBeFalsy();
      expect(await writeLine(log.destination, "kept\n")).toBeFalsy();
      await Bun.sleep(20);
      expect(errors).toEqual([]);
      expect(log.destination.destroyed).toBe(false);
      expect(opened).toBe(2);
      expect(lines).toEqual(["kept\n"]);
      expect(reports.some((r) => r.includes("ENOSPC"))).toBe(true);
    }));

  test.skipIf(!existsSync("/dev/full"))(
    "a real file stream on a full device does not error the destination",
    () =>
      withDir(async (dir) => {
        let full = true;
        const reports: string[] = [];
        const log = await dailyLogFile(dir, {
          today: () => "2026-12-14",
          report: (message) => reports.push(message),
          open: (path) => {
            const target = full ? "/dev/full" : path;
            full = false;
            return createWriteStream(target, { flags: "a" });
          },
        });
        const errors: unknown[] = [];
        log.destination.on("error", (error) => errors.push(error));
        expect(await writeLine(log.destination, "lost\n")).toBeFalsy();
        expect(await writeLine(log.destination, "kept\n")).toBeFalsy();
        log.end();
        await Bun.sleep(20);
        expect(errors).toEqual([]);
        expect(await readFile(join(dir, "hibana-2026-12-14.log"), "utf8")).toBe(
          "kept\n",
        );
        expect(reports.some((r) => r.includes("ENOSPC"))).toBe(true);
      }),
  );

  test("reports a run of failures once, until a line is written again", () =>
    withDir(async (dir) => {
      const reports: string[] = [];
      let fail = true;
      const log = await dailyLogFile(dir, {
        today: () => "2026-12-14",
        report: (message) => reports.push(message),
        open: () =>
          new Writable({
            write(_chunk, _encoding, callback) {
              callback(fail ? enospc() : undefined);
            },
          }),
      });
      for (let i = 0; i < 5; i++) await writeLine(log.destination, "x\n");
      expect(reports.length).toBe(1);
      fail = false;
      await writeLine(log.destination, "y\n");
      fail = true;
      await writeLine(log.destination, "z\n");
      expect(reports.length).toBe(3);
    }));
});

import { createWriteStream } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Writable } from "node:stream";

const LOG_NAME = /^hibana-\d{4}-\d{2}-\d{2}\.log$/;
const RETENTION_MS = 14 * 86400000;

/** Remove daily log files older than the retention period. */
export async function pruneLogs(dir: string, now = Date.now()) {
  for (const name of await readdir(dir)) {
    if (!LOG_NAME.test(name)) continue;
    const path = join(dir, name);
    if (now - (await stat(path)).mtimeMs > RETENTION_MS) await rm(path);
  }
}

export interface DailyLogOptions {
  /** Opens the day's file; replaced in tests. */
  open?: (path: string) => Writable;
  /** UTC date of the line being written, `YYYY-MM-DD`. */
  today?: () => string;
  /** Where failures of the file itself are reported. */
  report?: (message: string) => void;
}

/**
 * A pino destination that appends to `hibana-YYYY-MM-DD.log` in `dir`,
 * starting a new file when the UTC date changes and pruning old files.
 */
export async function dailyLogFile(dir: string, options: DailyLogOptions = {}) {
  const open =
    options.open ??
    ((path: string) => createWriteStream(path, { flags: "a", mode: 0o600 }));
  const today = options.today ?? (() => new Date().toISOString().slice(0, 10));
  const report =
    options.report ?? ((message: string) => process.stderr.write(message));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await pruneLogs(dir);
  let day = "";
  let file: Writable | undefined;
  const destination = new Writable({
    write(chunk, encoding, callback) {
      const date = today();
      if (date !== day) {
        file?.end();
        day = date;
        file = open(join(dir, `hibana-${day}.log`));
        file.on("error", (error) =>
          report(`Log write failed: ${error.message}\n`),
        );
        void pruneLogs(dir).catch((error) =>
          report(`Log retention failed: ${String(error)}\n`),
        );
      }
      file!.write(chunk, encoding, callback);
    },
  });
  return { destination, end: () => file?.end() };
}

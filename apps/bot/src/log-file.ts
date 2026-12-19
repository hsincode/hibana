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
 *
 * The destination never fails. A line the file cannot take (a full disk) is
 * left to the other pino stream, stdout, which reaches the journal: passing
 * the error on would make the destination emit "error" with no listener, and
 * the process would exit (#211). The failed file is closed and the next line
 * opens it again. A run of failures is reported once, and so is the recovery.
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
  let failing = false;
  // A failed stream reports through its write callback and its "error" event;
  // count it once, so a late event does not reopen a run already recovered.
  const failed = new WeakSet<Writable>();
  const fail = (stream: Writable, error: Error) => {
    if (failed.has(stream)) return;
    failed.add(stream);
    if (file === stream) file = undefined;
    stream.destroy();
    if (failing) return;
    failing = true;
    report(
      `Log write failed: ${error.message}; lines go to stdout only until the file can be written\n`,
    );
  };
  const destination = new Writable({
    write(chunk, encoding, callback) {
      const date = today();
      if (date !== day) {
        file?.end();
        file = undefined;
        day = date;
        void pruneLogs(dir).catch((error) =>
          report(`Log retention failed: ${String(error)}\n`),
        );
      }
      if (!file) {
        const opened = open(join(dir, `hibana-${day}.log`));
        // A file stream also emits its write and open errors as events.
        opened.on("error", (error) => fail(opened, error));
        file = opened;
      }
      const current = file;
      current.write(chunk, encoding, (error) => {
        if (error) fail(current, error);
        else if (failing) {
          failing = false;
          report("Log writes resumed\n");
        }
        callback();
      });
    },
  });
  return { destination, end: () => file?.end() };
}

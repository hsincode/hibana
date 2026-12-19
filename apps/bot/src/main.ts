import pino from "pino";
import { loadConfig } from "./config";
import { isClosedControllerError } from "./io";
import { dailyLogFile } from "./log-file";
import { Hibana } from "./bot";

const config = loadConfig();
const redact = {
  paths: [
    "token",
    "apiKey",
    "password",
    "authorization",
    "req.headers.authorization",
    "*.apiKey",
    "*.token",
  ],
  censor: "[REDACTED]",
};
let log = pino({ level: config.logLevel, redact });
let logFile: Awaited<ReturnType<typeof dailyLogFile>> | undefined;
if (config.logDir) {
  logFile = await dailyLogFile(config.logDir);
  log = pino(
    { level: config.logLevel, redact },
    pino.multistream([
      { stream: process.stdout },
      { stream: logFile.destination },
    ]),
  );
}
if (process.argv.includes("--check")) {
  log.info(
    { provider: config.selection.provider, model: config.selection.model },
    "Hibana configuration is valid",
  );
  process.exit(0);
}
const bot = new Hibana(config, log);
let closing = false;
const close = async () => {
  if (closing) return;
  closing = true;
  log.info("Stopping Hibana");
  const timeout = setTimeout(() => process.exit(1), 25000);
  timeout.unref();
  await bot.close();
  clearTimeout(timeout);
  log.flush();
  logFile?.end();
};
process.once("SIGINT", () => void close());
process.once("SIGTERM", () => void close());
process.on("uncaughtException", (error) => {
  if (isClosedControllerError(error)) {
    log.error(
      { error: error.message },
      "Bun stream adapter closed a fetch body; continuing",
    );
    return;
  }
  log.fatal(
    { error: error instanceof Error ? error.message : String(error) },
    "Uncaught exception",
  );
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (isClosedControllerError(reason)) {
    log.error(
      { error: message },
      "Bun stream adapter closed a fetch body; continuing",
    );
    return;
  }
  log.error({ error: message }, "Unhandled rejection");
});
try {
  await bot.start();
} catch (error) {
  log.error(
    { error: error instanceof Error ? error.message : String(error) },
    "Hibana failed to start",
  );
  await bot.close();
  process.exitCode = 1;
}

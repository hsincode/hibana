import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PersonaContext } from "@hibana/shared/settings";
import type { Runtime } from "./runtime";

const FALLBACK =
  "You are Hibana (火花), a helpful Discord assistant. Respond naturally in Japanese unless asked otherwise.";

/** Who the bot is under these settings. A preset fills `persona`; a custom
 *  persona fills `custom` alone, which both prompt paths send as the server's
 *  or the person's own text, with no other persona beside it. */
export async function personaText(
  runtime: Runtime,
  context: PersonaContext | null,
): Promise<{ persona: string; custom: string }> {
  const id = context?.persona ?? "default";
  if (id === "custom") return { persona: "", custom: context!.text };
  if (id !== "default")
    return {
      persona: await readFile(
        join(import.meta.dir, "../personas", `${id}.md`),
        "utf8",
      ),
      custom: "",
    };
  const standard = await readFile(runtime.config.personaFile, "utf8").catch(
    (e) => {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw e;
    },
  );
  return { persona: standard.trim() ? standard : FALLBACK, custom: "" };
}

// Prints the night folder name the crew will use, for the Night workflow.
// A trial when TRIAL_MINUTES is set, otherwise the night of NIGHT_START and NIGHT_END.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { nightWindowFor, trialWindow, workHoursFromEnv } from "../src/scheduler.ts";

export function nightName(env: Readonly<Record<string, string | undefined>>, now: Date): string {
  const minutes = env["TRIAL_MINUTES"]?.trim() ?? "";
  if (minutes !== "") return trialWindow(now, Number(minutes), env["TRIAL_LABEL"]?.trim() || undefined).name;
  return nightWindowFor(now, workHoursFromEnv(env)).name;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && realpathSync(entry) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) console.log(nightName(process.env, new Date()));

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { nightName } from "../scripts/actions-night-name.ts";

describe("actions night name", () => {
  // 22:30 IST on the 21st, when the Night workflow starts.
  const evening = new Date("2026-12-21T17:00:00.000Z");

  it("names a real night after the morning it ends", () => {
    expect(nightName({ NIGHT_START: "00:00", NIGHT_END: "06:00" }, evening)).toBe("2026-12-22");
    expect(nightName({ TRIAL_MINUTES: " " }, evening)).toBe("2026-12-22");
  });

  it("names a trial after today, with its label", () => {
    expect(nightName({ TRIAL_MINUTES: "60", TRIAL_LABEL: "gh" }, new Date("2026-12-21T08:00:00.000Z"))).toBe("2026-12-21-trial-gh");
    expect(nightName({ TRIAL_MINUTES: "60", TRIAL_LABEL: "" }, new Date("2026-12-21T08:00:00.000Z"))).toBe("2026-12-21-trial");
  });

  it("prints the name when run as a script", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/actions-night-name.ts"], {
      env: { ...process.env, TRIAL_MINUTES: "30", TRIAL_LABEL: "x1" },
    });
    expect(stdout.trim()).toMatch(/^\d{4}-\d{2}-\d{2}-trial-x1$/);
  });
});

import { describe, expect, it } from "vitest";
import { makeScrub, namePattern, scrubFromEnv, scrubJson, stateDir, targetNames } from "../src/scrub.ts";

describe("scrub", () => {
  it("hides a name in any case and with any separator between its words", () => {
    const scrub = makeScrub(["MoonBase"]);
    expect(scrub("MoonBase moonbase MOONBASE moon-base Moon_Base moon base")).toBe(
      "target-app target-app target-app target-app target-app target-app",
    );
    expect(scrub("import MoonBaseLoading from '@/components/MoonBaseLoading'")).toBe("import target-appLoading from '@/components/target-appLoading'");
    expect(scrub("owner_MoonBase and https://github.com/owner/MoonBase/pull/5")).toBe("owner_target-app and https://github.com/owner/target-app/pull/5");
    expect(scrub("the moon is a base")).toBe("the moon is a base");
  });

  it("ignores names too short to hide safely, and empty ones", () => {
    expect(namePattern("ab")).toBeNull();
    expect(namePattern("   ")).toBeNull();
    expect(makeScrub(["", "ab"])("ab stays")).toBe("ab stays");
  });

  it("escapes names that hold regex characters", () => {
    expect(makeScrub(["c++app"])("c++app and cxxapp")).toBe("target-app and cxxapp");
  });

  it("reads the name from the target repo setting", () => {
    expect(targetNames({ TARGET_REPO: "https://github.com/owner/MoonBase.git" })).toEqual(["MoonBase"]);
    expect(targetNames({ TARGET_REPO: "owner/MoonBase/" })).toEqual(["MoonBase"]);
    expect(targetNames({})).toEqual([]);
    expect(scrubFromEnv({ TARGET_REPO: "owner/MoonBase" })("moon-base")).toBe("target-app");
    expect(scrubFromEnv({})("moon-base")).toBe("moon-base");
  });

  it("scrubs every string in a JSON value", () => {
    const scrub = makeScrub(["MoonBase"]);
    expect(scrubJson({ MoonBase: ["src/MoonBase.tsx", 3], ok: true }, scrub)).toEqual({ "target-app": ["src/target-app.tsx", 3], ok: true });
  });

  it("keeps raw state in a folder inside the night folder", () => {
    expect(stateDir("runs/2026-12-20")).toBe("runs/2026-12-20/.state");
  });
});

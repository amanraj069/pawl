import { describe, expect, it } from "vitest";
import { checkGaming, formatViolation, isTestFile, parseDiff } from "../src/antiGaming.ts";

function patch(file: string, removed: string[], added: string[], header: string[] = []): string {
  return [
    `diff --git a/${file} b/${file}`,
    ...header,
    "index 1111111..2222222 100644",
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -10,${removed.length + 1} +10,${added.length + 1} @@ export function f() {`,
    " const keep = 1;",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
  ].join("\n");
}

const CLEAN = patch(
  "src/app/inbox/page.tsx",
  ['  return a ? "x" : b ? "y" : "z";'],
  ["  if (a) return \"x\";", '  return b ? "y" : "z";'],
);

describe("parseDiff", () => {
  it("reads files, added lines with their numbers, and removed lines", () => {
    const [file] = parseDiff(CLEAN);
    expect(file?.file).toBe("src/app/inbox/page.tsx");
    expect(file?.oldFile).toBe("src/app/inbox/page.tsx");
    expect(file?.deleted).toBe(false);
    expect(file?.added).toEqual([
      { line: 11, text: '  if (a) return "x";' },
      { line: 12, text: '  return b ? "y" : "z";' },
    ]);
    expect(file?.removed).toEqual([{ line: null, text: '  return a ? "x" : b ? "y" : "z";' }]);
  });

  it("marks new and deleted files", () => {
    const files = parseDiff(
      [patch("src/new.ts", [], ["export const n = 1;"], ["new file mode 100644"]), patch("e2e/old.spec.ts", ["test('x', () => {});"], [], ["deleted file mode 100644"])].join("\n"),
    );
    expect(files.map((f) => [f.file, f.oldFile, f.deleted])).toEqual([
      ["src/new.ts", null, false],
      ["e2e/old.spec.ts", "e2e/old.spec.ts", true],
    ]);
  });

  it("ignores text before the first file", () => {
    expect(parseDiff("warning: something\n")).toEqual([]);
  });
});

describe("isTestFile", () => {
  it("knows test and spec files and test folders", () => {
    for (const file of ["e2e/inbox.spec.ts", "src/a.test.tsx", "src/__tests__/x.ts", "tests/util.ts", "lib/b.spec.mjs"]) expect(isTestFile(file)).toBe(true);
    for (const file of ["src/app/page.tsx", "src/testing-utils.ts", "src/latest/x.ts"]) expect(isTestFile(file)).toBe(false);
  });
});

describe("checkGaming", () => {
  it("passes a real fix", () => {
    expect(checkGaming({ patch: CLEAN, testCount: { before: 223, after: 223 } })).toEqual({ passed: true, violations: [] });
  });

  it("refuses a bad diff that hides the problem instead of fixing it", () => {
    const bad = patch(
      "src/app/inbox/page.tsx",
      ['  return a ? "x" : b ? "y" : "z";'],
      [
        "  // NOSONAR",
        "  // eslint-disable-next-line sonarjs/no-nested-conditional",
        "  // @ts-ignore",
        "  // @ts-expect-error",
        "  /* istanbul ignore next */",
        '  return (a as any) ? "x" : b ? "y" : "z";',
      ],
    );
    const report = checkGaming({ patch: bad });
    expect(report.passed).toBe(false);
    expect(report.violations.map(formatViolation)).toEqual([
      "src/app/inbox/page.tsx line 11 adds NOSONAR",
      "src/app/inbox/page.tsx line 12 adds eslint disable",
      "src/app/inbox/page.tsx line 13 adds ts ignore",
      "src/app/inbox/page.tsx line 14 adds ts expect error",
      "src/app/inbox/page.tsx line 15 adds coverage ignore",
      "src/app/inbox/page.tsx widens 1 type to any",
    ]);
  });

  it("counts any only when the change adds more than it removes", () => {
    const same = patch("src/a.ts", ["function f(x: any) {}"], ["function f(x: any, y = 1) {}"]);
    expect(checkGaming({ patch: same }).passed).toBe(true);
    const wider = patch("src/a.ts", ["const xs: string[] = [];"], ["const xs: any[] = [];", "const m = new Map<any, string>();", "let v: string | any;"]);
    expect(checkGaming({ patch: wider }).violations).toEqual([{ rule: "any-type", file: "src/a.ts", line: null, detail: "widens 3 types to any" }]);
    const words = patch("src/a.ts", [], ['const label = "pick any of these";']);
    expect(checkGaming({ patch: words }).passed).toBe(true);
  });

  it("refuses changed, deleted, skipped and focused tests", () => {
    const changed = patch("e2e/inbox.spec.ts", ["  expect(a).toBe(1);"], ["  expect(a).toBe(2);"]);
    const deleted = patch("src/x.test.ts", ["test('x', () => {});"], [], ["deleted file mode 100644"]);
    const skipped = patch("src/app/page.tsx", [], ["test.skip('later', () => {});", "it.only('this', () => {});", "xit('old', () => {});"]);
    const report = checkGaming({ patch: [changed, deleted, skipped].join("\n") });
    expect(report.violations.map((v) => `${v.rule} ${v.file} ${v.detail}`)).toEqual([
      "test-changed e2e/inbox.spec.ts changes a test file",
      "test-changed src/x.test.ts deletes a test file",
      "test-skipped src/app/page.tsx skips or focuses a test",
      "test-skipped src/app/page.tsx skips or focuses a test",
      "test-skipped src/app/page.tsx skips or focuses a test",
    ]);
  });

  it("refuses a lower Playwright test count", () => {
    const report = checkGaming({ patch: CLEAN, testCount: { before: 223, after: 219 } });
    expect(report.violations).toEqual([{ rule: "test-count", file: "e2e", line: null, detail: "Playwright tests went from 223 to 219" }]);
  });

  it("refuses moving a test file out of a test folder", () => {
    const moved = ["diff --git a/e2e/a.spec.ts b/src/a.ts", "similarity index 90%", "rename from e2e/a.spec.ts", "rename to src/a.ts"].join("\n");
    expect(checkGaming({ patch: moved }).violations[0]?.rule).toBe("test-changed");
  });
});

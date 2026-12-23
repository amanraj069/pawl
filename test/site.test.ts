import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyLadder, ensureRule, recordReview, saveLadder } from "../src/ladder.ts";
import { Ledger } from "../src/ledger.ts";
import { buildReceipt, writeReceipt, type Receipt } from "../src/receipts.ts";
import {
  blobUrl,
  buildDecisions,
  buildSite,
  checkRow,
  crashesIn,
  limitsIn,
  logEntries,
  parseReport,
  reportUrl,
  trajectoryByRule,
  vortexLine,
  waitingActivations,
} from "../src/site.ts";
import { main as morningVoice } from "../scripts/morning-voice.ts";
import { main as siteData } from "../scripts/site-data.ts";
import type { NightView } from "../src/siteTypes.ts";
import { solveOutcome, urlOf, verification } from "./fixtures.ts";

const REPO = "owner/pawl";
const OPENED = new Date("2026-12-19T17:30:00.000Z");
const CONFIG = `allowedPaths: ["src/**"]
maxPrsPerNight: 2
maxLinesPerPr: 200
budget: { maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 }
toolFirewall: { default: deny, allow: [sonar.read] }
pauseLabel: pawl-pause
evals: { setOn: "2026-12-20", thresholds: { steps: 0.7 } }
`;

function receipt(batch: string, over: Partial<Receipt> = {}): Receipt {
  const base = buildReceipt({ solve: solveOutcome({ batchId: batch, idempotencyKey: `typescript:S3358:${batch}` }), verification: verification(), omegaRunId: "night-1" });
  return { ...base, createdAt: "2026-12-19T18:00:00.000Z", ...over };
}

function clock(start: Date): () => Date {
  let t = start.getTime();
  return () => {
    t += 60_000;
    return new Date(t);
  };
}

/** A night folder written the way the crew writes one, with a crash and a resume in its log. */
async function night(root: string, name: string, withReport = true): Promise<void> {
  const dir = join(root, "runs", name);
  await mkdir(join(dir, "batches", "S3358-01"), { recursive: true });
  const ledger = new Ledger(join(dir, "ledger.json"), { now: clock(OPENED) });
  await ledger.log("step.completed", "run-a", { step: "window.opened", closesAt: "2026-12-20T01:30:00.000Z", trial: false });
  await ledger.log("budget.limit", "run-a", { reason: "the rule budget of $2 is spent" });
  await ledger.log("run.started", "run-b");
  await ledger.log("refusal", "run-b", { batch: "S3358-03", rule: "typescript:S3358", reason: "Tirion asked for a permission" });
  await ledger.log("refusal", "run-b", { batch: "S3358-02", rule: "typescript:S3358", reason: "in its receipt" });
  await ledger.log("step.completed", "run-b", { step: "window.closed", reason: "no batch was left in the queue" });
  await ledger.log("run.completed", "run-b");
  await writeReceipt(dir, receipt("S3358-01", { prNumber: 54, costUsd: 0.4, trajectoryScore: 0.8 }));
  await writeReceipt(dir, receipt("S3358-02", { verdict: "refused", reason: "tests failed", costUsd: null, createdAt: "2026-12-19T18:05:00.000Z" }));
  await writeFile(join(dir, "batches", "S3358-01", "diff.patch"), "--- a/src/a.ts\n+++ b/src/a.ts\n");
  await writeFile(join(dir, "plan.json"), JSON.stringify({ createdAt: "2026-12-19T17:31:00.000Z", rules: [{ key: "typescript:S3358", name: "Ternary operators should not be nested", impact: "MAINTAINABILITY:MEDIUM", violations: 175, files: 56 }] }));
  await mkdir(join(dir, "activation"));
  await writeFile(join(dir, "activation", "typescript-S3358.json"), JSON.stringify({ rule: "typescript:S3358", eslintRule: "sonarjs/no-nested-conditional", ready: true, reason: null, prNumber: 70, violationsOnMain: 0, createdAt: "2026-12-20T01:40:00.000Z" }));
  if (withReport) await writeFile(join(dir, "morning-report.md"), `# Pawl morning report ${name}: 1 fix verified, 2 refused\n\n**Night ${name}: 1 fix.**\n`);
}

async function repoRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pawl-site-"));
  await writeFile(join(root, "pawl.config.yaml"), CONFIG);
  let ladder = ensureRule(emptyLadder(), "typescript:S3358", new Date("2026-12-19T17:40:00.000Z"));
  ladder = recordReview(ladder, "typescript:S3358", { fix: "k1", batch: "S3358-01", receipt: "r", prNumber: 54, verdict: "accepted", source: "merge", decidedAt: "2026-12-20T03:00:00.000Z" }, new Date("2026-12-20T03:00:00.000Z"));
  await saveLadder(join(root, "ladder.json"), ladder);
  return root;
}

function input(root: string) {
  return { runsDir: join(root, "runs"), ladderPath: join(root, "ladder.json"), configPath: join(root, "pawl.config.yaml"), plugTestPath: join(root, "plug-test.json"), repo: REPO, now: new Date("2026-12-20T04:00:00.000Z") };
}

describe("buildSite", () => {
  it("builds a night from the crew's own files", async () => {
    const root = await repoRoot();
    await night(root, "2026-12-20");
    const site = await buildSite(input(root));
    expect(site.problems).toEqual([]);
    const n = site.nights[0];
    expect(n).toBeDefined();
    if (n === undefined) return;
    expect(n).toMatchObject({ name: "2026-12-20", trial: false, verdict: "Night 2026-12-20: 1 fix.", closesAt: "2026-12-20T01:30:00.000Z", closeReason: "no batch was left in the queue" });
    expect(n.numbers).toMatchObject({ accepted: 1, refused: 2, removed: 5, rules: 1, unknownCost: 1, perFixUsd: 0.4, promoted: 0, reviewMinutes: 1 });
    expect(n.numbers.demoted).toBe(0);
    // In time order: the refusal without a receipt was logged before the receipts were written.
    expect(n.batches.map((b) => [b.batch, b.verdict, b.receipt === null])).toEqual([
      ["S3358-03", "refused", true],
      ["S3358-01", "accepted", false],
      ["S3358-02", "refused", false],
    ]);
    expect(n.batches[1]?.patch).toContain("+++ b/src/a.ts");
    expect(n.batches[1]?.receiptUrl).toBe("https://github.com/owner/pawl/blob/main/runs/2026-12-20/receipts/S3358-01.json");
    expect(n.batches[0]).toMatchObject({ reason: "Tirion asked for a permission", receiptUrl: null, patch: null });
    expect(n.limits).toEqual(["Budget: the rule budget of $2 is spent"]);
    expect(n.crashes).toEqual([{ stoppedAt: n.stretches[0]?.end, resumedAt: n.stretches[1]?.start }]);
    expect(n.chain).toEqual({ ok: true, entries: 7, brokenAt: null });
    expect(n.unattendedMs).toBe(5 * 60_000);
    expect(n.trajectory).toEqual([{ rule: "typescript:S3358", mean: 0.8, runs: 1 }]);
    expect(n.activations[0]).toMatchObject({ ready: true, prNumber: 70 });
  });

  it("builds rules, settings and the plug test", async () => {
    const root = await repoRoot();
    await night(root, "2026-12-20");
    await writeFile(join(root, "plug-test.json"), JSON.stringify({ mode: "quick", doubles: ["Tirion"], startedAt: "2026-12-19T10:00:00.000Z", finishedAt: "2026-12-19T11:00:00.000Z", runsAsked: 1, cleanRuns: 1, passed: true, runs: [] }));
    const site = await buildSite(input(root));
    expect(site.rules).toEqual([
      expect.objectContaining({ rule: "typescript:S3358", name: "Ternary operators should not be nested", state: "probation", accepted: 1, reviewed: 1, reverted: 0, planned: { violations: 175, files: 56, night: "2026-12-20", at: "2026-12-19T17:31:00.000Z" } }),
    ]);
    expect(site.rules[0]?.activation).toMatchObject({ night: "2026-12-20", prNumber: 70 });
    expect(site.rules[0]?.moves[0]?.to).toBe("probation");
    expect(site.settings).toMatchObject({ evals: { setOn: "2026-12-20", thresholds: { steps: 0.7 } }, maxPrsPerNight: 2 });
    expect(site.settings.safetyFile).toBe(CONFIG);
    expect(site.settings.firewall).toEqual({ allow: ["sonar.read"], morningOnly: [] });
    expect(site.settings.budget).toEqual({ maxRunUsdPerNight: 8, maxRunUsdPerRule: 2 });
    expect(site.plugTest?.passed).toBe(true);
  });

  it("leaves out nights without a report and says which files could not be read", async () => {
    const root = await repoRoot();
    await night(root, "2026-12-20", false);
    await mkdir(join(root, "runs", ".hidden"));
    await mkdir(join(root, "runs", "2026-12-21"));
    await writeFile(join(root, "runs", "2026-12-21", "morning-report.md"), "# t\n");
    await writeFile(join(root, "runs", "2026-12-21", "ledger.json"), "not json");
    await writeFile(join(root, "plug-test.json"), "{}");
    const site = await buildSite(input(root));
    expect(site.nights).toEqual([]);
    expect(site.problems).toHaveLength(2);
    expect(site.problems[0]).toMatch(/^runs\/2026-12-21 could not be read/);
    expect(site.problems[1]).toMatch(/^plug-test.json could not be read/);
    expect(site.plugTest).toBeNull();
  });

  it("falls back to the log's first and last entries and the folder name", async () => {
    const root = await repoRoot();
    const dir = join(root, "runs", "2026-12-19-trial");
    await mkdir(dir, { recursive: true });
    const ledger = new Ledger(join(dir, "ledger.json"), { now: clock(OPENED) });
    await ledger.log("run.started", "run-a");
    await ledger.log("refusal", "run-a", { reason: "no batch named" });
    await ledger.log("step.completed", "run-a", { step: "pull decisions" });
    await writeFile(join(dir, "morning-report.md"), "no title\n");
    const site = await buildSite(input(root));
    expect(site.nights[0]).toMatchObject({ trial: true, title: "", verdict: "", closeReason: null, batches: [], openedAt: "2026-12-19T17:31:00.000Z", closedAt: "2026-12-19T17:33:00.000Z", closesAt: "2026-12-19T17:33:00.000Z" });
    expect(site.nights[0]?.numbers.perFixUsd).toBeNull();
  });

  it("reports a file it cannot read for a reason other than missing", async () => {
    const root = await repoRoot();
    await mkdir(join(root, "runs", "2026-12-20", "morning-report.md"), { recursive: true });
    await mkdir(join(root, "plug-test.json"));
    const site = await buildSite(input(root));
    expect(site.problems).toHaveLength(2);
    expect(site.problems[0]).toContain("EISDIR");
  });

  it("works with no runs folder at all", async () => {
    const root = await repoRoot();
    const site = await buildSite(input(root));
    expect(site).toMatchObject({ nights: [], plugTest: null, problems: [], timeZone: "Asia/Kolkata", ladderUrl: "https://github.com/owner/pawl/blob/main/ladder.json" });
  });
});

describe("decisions", () => {
  it("lists every human decision newest first, with the night read from the receipt path", () => {
    let ladder = ensureRule(emptyLadder(), "typescript:S1", new Date("2026-12-20T00:00:00.000Z"));
    ladder = recordReview(ladder, "typescript:S1", { fix: "k1", batch: "S1-01", receipt: "runs/2026-12-20/receipts/S1-01.json", prNumber: 5, verdict: "accepted", source: "merge", decidedAt: "2026-12-20T03:00:00.000Z" }, new Date("2026-12-20T03:00:00.000Z"));
    ladder = ensureRule(ladder, "typescript:S2", new Date("2026-12-20T00:00:00.000Z"));
    ladder = recordReview(ladder, "typescript:S2", { fix: "k2", batch: "S2-01", receipt: "r", prNumber: null, verdict: "rejected", source: "checkbox", decidedAt: "2026-12-21T03:00:00.000Z" }, new Date("2026-12-21T03:00:00.000Z"));
    expect(buildDecisions(ladder)).toEqual([
      { rule: "typescript:S2", night: null, batch: "S2-01", prNumber: null, verdict: "rejected", source: "checkbox", decidedAt: "2026-12-21T03:00:00.000Z" },
      { rule: "typescript:S1", night: "2026-12-20", batch: "S1-01", prNumber: 5, verdict: "accepted", source: "merge", decidedAt: "2026-12-20T03:00:00.000Z" },
    ]);
  });

  it("puts the decisions into the site", async () => {
    const root = await repoRoot();
    const site = await buildSite(input(root));
    expect(site.decisions).toEqual([{ rule: "typescript:S3358", night: null, batch: "S3358-01", prNumber: 54, verdict: "accepted", source: "merge", decidedAt: "2026-12-20T03:00:00.000Z" }]);
  });
});

describe("helpers", () => {
  it("reads the title and verdict of a report", () => {
    expect(parseReport("# Pawl morning report x\n\n**Night x: done.**\n")).toEqual({ title: "Pawl morning report x", verdict: "Night x: done." });
    expect(parseReport("nothing")).toEqual({ title: "", verdict: "" });
  });

  it("links to the files and the report issue", () => {
    expect(blobUrl(REPO, "ladder.json")).toBe("https://github.com/owner/pawl/blob/main/ladder.json");
    expect(reportUrl(REPO, "Pawl morning report 2026-12-20")).toBe(`https://github.com/owner/pawl/issues?q=${encodeURIComponent('is:issue in:title "Pawl morning report 2026-12-20"')}`);
  });

  it("shows checks that did not run", () => {
    expect(checkRow(null).map((c) => `${c.letter}${c.status}`)).toEqual(["Anot run", "Snot run", "Bnot run", "Tnot run", "Qnot run", "Enot run"]);
  });

  it("only counts a stop that did not finish as a crash", () => {
    const run = (start: string, finished: "completed" | "failed" | "open") => ({ runId: start, start, end: `${start}z`, durationMs: 0, resumes: 0, finished, humanInputs: 0, longestUnattendedMs: 0 });
    expect(crashesIn([run("b", "completed"), run("a", "completed")])).toEqual([]);
    expect(crashesIn([run("b", "completed"), run("a", "failed")])).toEqual([{ stoppedAt: "az", resumedAt: "b" }]);
  });

  it("writes Vortex and trajectory lines like the report", () => {
    const measured = receipt("S3358-01", { vortex: { phase: "ready", introduced: 2, solvedByVortex: 1, leftAfterFreshAnalysis: 0 } });
    expect(vortexLine([measured])).toBe("Introduced 2, solved by Vortex 1.");
    expect(vortexLine([])).toBe("Off. A fresh SonarQube analysis checks every fix.");
    expect(vortexLine([receipt("a"), receipt("b", { vortex: { phase: "pending", introduced: null, solvedByVortex: null, leftAfterFreshAnalysis: null } })])).toMatch(/^Not measured, Vortex is \w+ or pending/);
    const partial = receipt("c", { vortex: { phase: "ready", introduced: 1, solvedByVortex: null, leftAfterFreshAnalysis: null } });
    expect(vortexLine([partial])).toBe("Introduced 1, solved by Vortex 0.");
    expect(trajectoryByRule([receipt("a", { trajectoryScore: 0.5 }), receipt("b", { trajectoryScore: 1 }), receipt("c")])).toEqual([{ rule: "typescript:S3358", mean: 0.75, runs: 2 }]);
  });

  it("lists budget limits, firewall denials and a full PR cap", () => {
    const entry = (action: string, decision: string, metadata: Record<string, string> = {}) => ({ authorization: { action, decision, metadata } }) as unknown as Parameters<typeof limitsIn>[0][number];
    expect(limitsIn([entry("budget.limit", "allow"), entry("github.pr.create", "deny"), entry("scan.local", "allow")], 2, 2)).toEqual([
      "Budget: a budget limit was hit",
      "Firewall denied github.pr.create",
      "PR cap of 2 reached",
    ]);
  });

  it("shows log entries without the run id", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-site-log-"));
    const ledger = new Ledger(join(dir, "ledger.json"), { now: clock(OPENED) });
    await ledger.log("refusal", "run-a", { batch: "S3358-01", count: 2 });
    const [entry] = logEntries(await ledger.entries());
    expect(entry).toMatchObject({ index: 0, action: "refusal", decision: "allow", details: "batch S3358-01, count 2" });
    expect(entry?.hash).toMatch(/^[0-9a-f]{16,}$/);
  });

  it("links each entry to the hash of the one before it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-site-chain-"));
    const ledger = new Ledger(join(dir, "ledger.json"), { now: clock(OPENED) });
    await ledger.log("run.started", "run-a", {});
    await ledger.log("run.completed", "run-a", {});
    const [first, second] = logEntries(await ledger.entries());
    expect(second?.previousHash).toBe(first?.hash);
  });

  it("shows an entry without hashes as unlinked instead of failing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pawl-site-nohash-"));
    const ledger = new Ledger(join(dir, "ledger.json"), { now: clock(OPENED) });
    await ledger.log("run.started", "run-a", {});
    const [entry] = await ledger.entries();
    if (entry === undefined) throw new Error("no entry");
    const [view] = logEntries([{ entryId: entry.entryId, recordedAt: entry.recordedAt, authorization: entry.authorization }]);
    expect(view).toMatchObject({ hash: "", previousHash: null });
  });
});

describe("site-data script", () => {
  it("writes the data file and scrubs the target's name", async () => {
    const root = await repoRoot();
    await night(root, "2026-12-20");
    const out = join(root, "dashboard", "data", "site.json");
    const lines: string[] = [];
    const io = { out: (l: string) => lines.push(l), env: { REPORT_REPO: REPO, TARGET_REPO: "owner/pawl" }, now: () => new Date("2026-12-20T04:00:00.000Z") };
    expect(await siteData(["--root", root, "--out", out], io)).toBe(0);
    const text = await readFile(out, "utf8");
    expect(text).not.toContain("owner/pawl/");
    expect(text).toContain("owner/target-app/blob/main/ladder.json");
    expect(lines[0]).toBe(`Wrote ${out}: 1 nights, 1 rules, plug test not run yet`);
  });

  it("needs the repo and lists problems", async () => {
    const root = await repoRoot();
    const lines: string[] = [];
    const io = { out: (l: string) => lines.push(l), env: {}, now: () => new Date() };
    expect(await siteData(["--root", root], io)).toBe(1);
    expect(lines[0]).toContain("owner/name");
    await writeFile(join(root, "plug-test.json"), "{}");
    expect(await siteData(["--root", root, "--repo", REPO, "--out", join(root, "s.json")], io)).toBe(0);
    expect(lines.at(-1)).toMatch(/^\* plug-test.json could not be read/);
  });
});

describe("waitingActivations", () => {
  const night = (activations: Partial<NightView["activations"][number]>[]): NightView => ({ activations } as unknown as NightView);
  const act = { rule: "typescript:S1854", ready: true, prNumber: 100 };

  it("keeps an activation PR of an earlier night until the rule is enforced", () => {
    const ladder = ensureRule(emptyLadder(), "typescript:S1854", new Date("2026-12-20T00:00:00Z"));
    expect(waitingActivations([night([act]), night([act, { rule: "r2", ready: false, prNumber: null }, { rule: "r3", ready: true, prNumber: null }])], ladder)).toEqual([{ rule: "typescript:S1854", prNumber: 100 }]);
    const enforced = { ...ladder, rules: { "typescript:S1854": { ...ladder.rules["typescript:S1854"], state: "enforced" } } } as typeof ladder;
    expect(waitingActivations([night([act])], enforced)).toEqual([]);
  });
});

describe("morning-voice script", () => {
  const ENV = { REPORT_REPO: REPO, PIPER_VOICE: "joe.onnx", TELEGRAM_BOT_TOKEN: "1:token", TELEGRAM_CHAT_ID: "42" };
  const fakeRun = async (file: string, args: readonly string[]): Promise<void> => {
    if (file === "ffmpeg") await writeFile(args.at(-1) ?? "", "ID3");
  };

  function io(env: Record<string, string>, at = "2026-12-20T04:00:00.000Z", fetchFn?: typeof fetch) {
    const lines: string[] = [];
    return { lines, io: { out: (l: string) => lines.push(l), env, now: () => new Date(at), run: fakeRun, sleep: () => Promise.resolve(), ...(fetchFn === undefined ? {} : { fetch: fetchFn }) } };
  }

  it("prints the handover script, and says when there is no night to read", async () => {
    const root = await repoRoot();
    const empty = io(ENV);
    expect(await morningVoice(["--root", root], empty.io)).toBe(1);
    expect(empty.lines[0]).toContain("No night has a morning report yet");
    await night(root, "2026-12-20");
    const text = io(ENV);
    expect(await morningVoice(["--root", root, "--text-only"], text.io)).toBe(0);
    expect(text.lines[0]).toMatch(/^Handover of 2026-12-20: Good morning, this is Pawl with the handover from last night\./);
    const missing = io(ENV);
    expect(await morningVoice(["--root", root, "--night", "2026-12-01"], missing.io)).toBe(1);
    expect(missing.lines[0]).toBe("Night 2026-12-01 has no morning report in runs/.");
    const noVoice = io({ REPORT_REPO: REPO });
    expect(await morningVoice(["--root", root], noVoice.io)).toBe(1);
    expect(noVoice.lines.at(-1)).toContain("Set PIPER_VOICE");
  });

  it("makes the voice note and sends it as the one morning message, with the exact report link", async () => {
    const root = await repoRoot();
    await night(root, "2026-12-20");
    await writeFile(join(root, "pawl.config.yaml"), CONFIG.replace("allow: [sonar.read]", "allow: [sonar.read], morningOnly: [notify.phone]"));
    const out = join(root, "handover.mp3");
    const made = io(ENV);
    expect(await morningVoice(["--root", root, "--out", out], made.io)).toBe(0);
    expect(made.lines.at(-1)).toBe(`Wrote ${out}, 0 KB`);
    expect(await readFile(out, "utf8")).toBe("ID3");
    const dir = join(root, "public", "voice");
    expect(await morningVoice(["--root", root, "--out-dir", dir], io(ENV).io)).toBe(0);
    expect(await readFile(join(dir, "2026-12-20.mp3"), "utf8")).toBe("ID3");

    // GitHub says which issue the report is, and Telegram takes the audio with the handover under it.
    const sentForms: FormData[] = [];
    const services = (telegram: () => Response, issues: unknown = [{ title: "Pawl morning report 2026-12-20: 1 fix verified, 2 refused", html_url: `https://github.com/${REPO}/issues/63` }]): typeof fetch =>
      (url, init) => {
        if (urlOf(url).hostname === "api.github.com") return Promise.resolve(Response.json(issues));
        if (init?.body instanceof FormData) sentForms.push(init.body);
        return Promise.resolve(telegram());
      };
    const ok = (): Response => Response.json({ ok: true, result: { message_id: 5 } });
    const sent = io(ENV, "2026-12-20T04:00:00.000Z", services(ok));
    expect(await morningVoice(["--root", root, "--night", "2026-12-20", "--out", out, "--send"], sent.io)).toBe(0);
    expect(sent.lines.at(-1)).toBe("The voice note sent to Telegram.");
    const caption = sentForms[0]?.get("caption") as string;
    expect(caption).toMatch(/^<b>Pawl handover, Night 2026-12-20<\/b>\n\n<b>Done<\/b>\n/);
    expect(caption.endsWith(`<b>Report</b>\nhttps://github.com/${REPO}/issues/63`)).toBe(true);
    expect(JSON.parse(sentForms[0]?.get("reply_markup") as string)).toEqual({ inline_keyboard: [[{ text: "Open the report", url: `https://github.com/${REPO}/issues/63` }]] });
    expect(sentForms[0]?.get("title")).toBe("Handover, Night 2026-12-20: 1 fix proved, 2 refused, S3358 ready to switch on");

    // When GitHub cannot say, the search link stands in.
    sentForms.length = 0;
    expect(await morningVoice(["--root", root, "--out", out, "--send"], io({ ...ENV, DASHBOARD_URL: "https://owner.github.io/pawl/morning/" }, "2026-12-20T04:00:00.000Z", services(ok, [])).io)).toBe(0);
    expect(sentForms[0]?.get("caption") as string).toContain(`https://github.com/${REPO}/issues?q=`);
    expect((JSON.parse(sentForms[0]?.get("reply_markup") as string) as { inline_keyboard: { text: string }[][] }).inline_keyboard[0]?.map((b) => b.text)).toEqual(["Open the report", "Open the dashboard"]);

    const night1 = io(ENV, "2026-12-19T20:00:00.000Z", services(ok));
    expect(await morningVoice(["--root", root, "--out", out, "--send"], night1.io)).toBe(0);
    expect(night1.lines.at(-1)).toContain("still the night window");
    const off = io({ REPORT_REPO: REPO, PIPER_VOICE: "joe.onnx" });
    expect(await morningVoice(["--root", root, "--out", out, "--send"], off.io)).toBe(0);
    expect(off.lines.at(-1)).toBe("Telegram is not set up, so the handover was not sent.");
    const failed = io(ENV, "2026-12-20T04:00:00.000Z", services(() => Response.json({ ok: false, description: "Forbidden" }, { status: 403 })));
    expect(await morningVoice(["--root", root, "--out", out, "--send"], failed.io)).toBe(1);
    expect(failed.lines.at(-1)).toBe("The voice note was not sent: Telegram answered 403: Forbidden");
  });

  it("sends the written handover alone when the audio cannot be made, so the morning never goes quiet", async () => {
    const root = await repoRoot();
    await night(root, "2026-12-20");
    await writeFile(join(root, "pawl.config.yaml"), CONFIG.replace("allow: [sonar.read]", "allow: [sonar.read], morningOnly: [notify.phone]"));
    const texts: string[] = [];
    const telegram: typeof fetch = (url, init) => {
      if (urlOf(url).hostname === "api.github.com") return Promise.resolve(Response.json([]));
      texts.push(typeof init?.body === "string" ? (JSON.parse(init.body) as { text: string }).text : "");
      return Promise.resolve(Response.json({ ok: true, result: { message_id: 6 } }));
    };
    const noTools = io({ REPORT_REPO: REPO, TELEGRAM_BOT_TOKEN: "1:token", TELEGRAM_CHAT_ID: "42" }, "2026-12-20T04:00:00.000Z", telegram);
    expect(await morningVoice(["--root", root, "--send"], noTools.io)).toBe(0);
    expect(noTools.lines.at(-1)).toBe("The written handover sent to Telegram.");
    expect(texts[0]).toMatch(/^Pawl handover, Night 2026-12-20\n\nDone\n/);
    const broken = io(ENV, "2026-12-20T04:00:00.000Z", telegram);
    const failing = { ...broken.io, run: () => Promise.reject(new Error("piper failed: no voice")) };
    expect(await morningVoice(["--root", root, "--send"], failing)).toBe(0);
    expect(broken.lines).toContain("The voice note could not be made: piper failed: no voice");
    expect(await morningVoice(["--root", root], failing)).toBe(1);
  });
});

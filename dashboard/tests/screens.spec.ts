// Every screen in both themes: WCAG AA through axe, the banned patterns from the design file, and a saved screenshot.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { Site } from "../lib/site";

const site = JSON.parse(readFileSync(join(process.cwd(), "data", "site.json"), "utf8")) as Site;
const night = site.nights[0];
// The newest real night, whose page also carries the handover as the phone showed it.
const real = site.nights.find((n) => !n.trial);
const batch = night?.batches.find((b) => b.verdict === "accepted") ?? night?.batches[0];
const rule = [...site.rules].sort((a, b) => b.accepted - a.accepted)[0];

const SCREENS: readonly { name: string; path: string }[] = [
  { name: "overview", path: "/" },
  { name: "morning", path: "/morning/" },
  { name: "night", path: "/night/" },
  ...(real !== undefined ? [{ name: "night-handover", path: `/night/${real.name}/` }] : []),
  { name: "rules", path: "/rules/" },
  ...(rule !== undefined ? [{ name: "rule", path: `/rules/${rule.rule.replace(":", "-")}/` }] : []),
  ...(night !== undefined && batch !== undefined ? [{ name: "receipt", path: `/receipts/${night.name}/${batch.batch}/` }] : []),
  { name: "plug-test", path: "/plug-test/" },
  { name: "log", path: "/log/" },
  { name: "settings", path: "/settings/" },
];

/** What section 9 bans, read off the rendered page rather than the source. */
async function bannedOnPage(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const s = getComputedStyle(el);
      const name = `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""}`;
      if (s.backgroundImage.includes("gradient")) out.push(`gradient on ${name}`);
      if (s.boxShadow !== "none") out.push(`shadow on ${name}`);
      if (s.backdropFilter !== "none" && s.backdropFilter !== "") out.push(`backdrop filter on ${name}`);
      if (Number.parseFloat(s.borderTopLeftRadius) > 6) out.push(`radius ${s.borderTopLeftRadius} on ${name}`);
      const left = Number.parseFloat(s.borderLeftWidth) > 0;
      const right = Number.parseFloat(s.borderRightWidth) > 0;
      if (left !== right) out.push(`one sided border on ${name}`);
    }
    if (document.querySelectorAll(".button.primary").length > 1) out.push("more than one primary button");
    if (/\p{Extended_Pictographic}/u.test(document.body.innerText)) out.push("emoji in the copy");
    return out;
  });
}

for (const theme of ["light", "dark"] as const) {
  for (const screen of SCREENS) {
    test(`${screen.name} in ${theme}`, async ({ page }) => {
      await page.addInitScript((t) => { localStorage.setItem("pawl-theme", t); }, theme);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(screen.path, { waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.evaluate(() => document.fonts.ready);
      expect(await bannedOnPage(page)).toEqual([]);
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      await page.screenshot({ path: join("tests", "screens", `${screen.name}-${theme}.png`), fullPage: true });
    });
  }
}

test("keyboard reaches every navigation link and the theme switch", async ({ page }) => {
  await page.goto("/");
  const reached: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    await page.keyboard.press("Tab");
    reached.push(await page.evaluate(() => document.activeElement?.textContent?.trim() ?? ""));
  }
  expect(reached[0]).toBe("Skip to content");
  for (const label of ["Overview", "Morning", "Night", "Rules", "Plug test", "Log", "Safety file", "System", "Light", "Dark"]) expect(reached).toContain(label);
});

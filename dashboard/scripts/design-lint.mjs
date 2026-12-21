// Fails the build on anything the design file bans. Run before every build.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIRS = ["app", "components", "lib"];
const TOKENS_FILE = join("app", "globals.css");

const BANNED = [
  [/gradient/i, "gradients"],
  [/backdrop-blur|backdrop-filter/i, "backdrop blur"],
  [/shadow-lg|shadow-xl|box-shadow:(?!\s*none)/i, "shadows"],
  [/rounded-xl|rounded-2xl|rounded-full/i, "large rounded corners"],
  [/\bborder-l\b|border-left|border-right|border-inline-(start|end)/i, "one sided borders"],
  [/purple|indigo|violet/i, "the default palette"],
  [/\bInter\b|Geist/, "Inter or Geist"],
  [/spinner|animation:(?!\s*none)|@keyframes/i, "spinners and looping animation"],
  [/\p{Extended_Pictographic}/u, "emoji"],
  [/text-align:\s*center|textAlign:\s*"center"|justify-content:\s*center/i, "centered layouts"],
];

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(tsx?|css|mjs)$/.test(name) ? [path] : [];
  });
}

const problems = [];
let brandUses = 0;
for (const file of DIRS.flatMap((d) => files(join(ROOT, d)))) {
  const rel = relative(ROOT, file);
  const text = readFileSync(file, "utf8");
  // Raw colours may only sit in the token blocks at the top of the stylesheet.
  const tokenEnd = rel === TOKENS_FILE ? text.indexOf("\n* {") : 0;
  text.split("\n").forEach((line, i) => {
    for (const [pattern, what] of BANNED) if (pattern.test(line)) problems.push(`${rel}:${String(i + 1)} uses ${what}: ${line.trim()}`);
  });
  const rest = text.slice(Math.max(0, tokenEnd));
  for (const match of rest.matchAll(/#[0-9a-f]{3,8}\b(?![\w-])/gi)) {
    if (!/^#\d+$/.test(match[0]) || match[0].length > 4) problems.push(`${rel} has a raw colour outside the tokens: ${match[0]}`);
  }
  brandUses += (rest.match(/var\(--brand\)/g) ?? []).length;
}
if (brandUses !== 1) problems.push(`The brand colour must be used once, on the logo, and is used ${String(brandUses)} times`);

if (problems.length > 0) {
  console.error(`Design lint found ${String(problems.length)} problems:\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("Design lint passed");

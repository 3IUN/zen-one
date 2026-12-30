#!/usr/bin/env node
// Erzeugt src/web_embed.ts aus web/ (gzip + base64) - fuer den Windows-exe-Build.
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "..", "web");
const outFile = join(here, "..", "src", "web_embed.ts");

const items = [
  ["/index.html", "index.html", "text/html; charset=utf-8", true],
  ["/setup.html", "setup.html", "text/html; charset=utf-8", true],
  ["/flow.js", "flow.js", "application/javascript; charset=utf-8", true],
  ["/favicon.svg", "favicon.svg", "image/svg+xml", false],
  ["/favicon-16.png", "favicon-16.png", "image/png", false],
  ["/favicon-32.png", "favicon-32.png", "image/png", false],
  ["/favicon-64.png", "favicon-64.png", "image/png", false],
  ["/favicon-180.png", "favicon-180.png", "image/png", false],
  ["/deko-ny.png", "deko-ny.png", "image/png", false],
  ["/fonts/orbitron-800.woff2", "fonts/orbitron-800.woff2", "font/woff2", false],
  ["/wakelock.mp4", "wakelock.mp4", "video/mp4", false],
];

let out = "// Automatisch erzeugt von tools/gen_web_embed.mjs\n";
out += "export const WEB_EMBED: Record<string, { ct: string; gz: boolean; b64: string }> = {\n";
for (const [key, fn, ct, gz] of items) {
  const raw = readFileSync(join(web, fn));
  const data = gz ? gzipSync(raw, { level: 9 }) : raw;
  out += `  ${JSON.stringify(key)}: { ct: ${JSON.stringify(ct)}, gz: ${gz}, b64: ${JSON.stringify(data.toString("base64"))} },\n`;
}
out += "};\n";
writeFileSync(outFile, out, "utf8");
console.log(`geschrieben: ${outFile}`);

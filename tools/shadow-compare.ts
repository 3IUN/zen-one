#!/usr/bin/env node
// Schattenlauf-Vergleich: zendure-one-shadow (dryRun) vs. Surfer-Controller.
//
//   node tools/shadow-compare.ts [--since "24 hours ago"] [--tol 25] [--max-gap 2500] [--json]
//
// Beide schreiben dieselbe Logsprache ins Journal ("Netzsaldo: ... W | Ist-Summe: ... | Regelsignal: ..."
// und je Gerät "Label: SOC ..% | socL .. | gridR .. | Ist .. W | Soll .. W | acMode .."). Die Zyklen
// werden zeitlich zugeordnet (nächstgelegener Surfer-Zyklus innerhalb max-gap) und die Sollwerte
// sowie das Regelsignal verglichen. Messzeitpunkt-bedingte Unterschiede sind erwartbar —
// deshalb Toleranz + Statistik statt strikter Gleichheit.

import { execFileSync } from "node:child_process";

interface DevLine {
  soc: number;
  socLimit: number;
  gridReverse: number;
  ist: number;
  soll: number;
  acMode: number;
}

interface Cycle {
  ts: number; // ms
  saldo: number;
  istSumme: number;
  signal: number;
  lade: number;
  devices: Record<string, DevLine>;
}

interface Args {
  since: string;
  tol: number;
  maxGap: number;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { since: "24 hours ago", tol: 25, maxGap: 2500, json: false };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === "--since") a.since = argv[++i] ?? a.since;
    else if (k === "--tol") a.tol = Number(argv[++i]) || a.tol;
    else if (k === "--max-gap") a.maxGap = Number(argv[++i]) || a.maxGap;
    else if (k === "--json") a.json = true;
  }
  return a;
}

function readJournal(unit: string, since: string): string[] {
  let out: string;
  try {
    out = execFileSync("journalctl", ["-u", unit, "--since", since, "-o", "json", "--no-pager"], {
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
    });
  } catch {
    return [];
  }
  const lines: string[] = [];
  for (const raw of out.split("\n")) {
    if (!raw.trim()) continue;
    try {
      const j = JSON.parse(raw) as { MESSAGE?: string | number[]; __REALTIME_TIMESTAMP?: string };
      let msg = "";
      if (Array.isArray(j.MESSAGE)) msg = Buffer.from(j.MESSAGE).toString("utf8");
      else if (typeof j.MESSAGE === "string") msg = j.MESSAGE;
      const ts = Number(j.__REALTIME_TIMESTAMP ?? 0) / 1000; // µs → ms
      if (msg && ts) lines.push(`${Math.round(ts)}\t${msg.replace(/\n/g, " ")}`);
    } catch {
      /* defekte Zeile ignorieren */
    }
  }
  return lines;
}

const RE_SALDO = /Netzsaldo:\s*(-?\d+)\s*W\s*\|\s*Ist-Summe:\s*(-?\d+)\s*W\s*\|\s*Regelsignal:\s*(-?\d+)\s*W(?:\s*\[FIX\])?\s*\|\s*Ladekorrektur:\s*(-?\d+)\s*W/;
const RE_DEV =
  /^\s*(.+?):\s*SOC\s*(\d+)%\s*\|\s*socL\s*(-?\d+)\s*\|\s*gridR\s*(-?\d+)\s*\|\s*Ist\s*(-?\d+)\s*W\s*\|\s*Soll\s*(-?\d+)\s*W\s*\|\s*acMode\s*(\d+)/;

function parseCycles(lines: string[]): Cycle[] {
  const cycles: Cycle[] = [];
  let cur: Cycle | null = null;
  for (const l of lines) {
    const tab = l.indexOf("\t");
    if (tab < 0) continue;
    const ts = Number(l.slice(0, tab));
    const msg = l.slice(tab + 1);
    const m = RE_SALDO.exec(msg);
    if (m) {
      if (cur) cycles.push(cur);
      cur = {
        ts,
        saldo: Number(m[1]),
        istSumme: Number(m[2]),
        signal: Number(m[3]),
        lade: Number(m[4]),
        devices: {},
      };
      continue;
    }
    const d = RE_DEV.exec(msg);
    if (d && cur) {
      cur.devices[d[1].trim()] = {
        soc: Number(d[2]),
        socLimit: Number(d[3]),
        gridReverse: Number(d[4]),
        ist: Number(d[5]),
        soll: Number(d[6]),
        acMode: Number(d[7]),
      };
    }
  }
  if (cur) cycles.push(cur);
  return cycles;
}

function nearest(sorted: Cycle[], ts: number, maxGap: number): Cycle | null {
  // binäre Suche nach dem zeitlich nächsten Zyklus
  let lo = 0;
  let hi = sorted.length - 1;
  let best: Cycle | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = sorted[mid];
    if (!best || Math.abs(c.ts - ts) < Math.abs(best.ts - ts)) best = c;
    if (c.ts < ts) lo = mid + 1;
    else hi = mid - 1;
  }
  if (best && Math.abs(best.ts - ts) <= maxGap) return best;
  return null;
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * (sorted.length - 1))));
  return sorted[i];
}

function main(): void {
  const args = parseArgs(process.argv);
  const ours = parseCycles(readJournal("zendure-one-shadow", args.since));
  const surfer = parseCycles(readJournal("zendure-controller-pi", args.since));
  surfer.sort((a, b) => a.ts - b.ts);

  const diffs: number[] = [];
  const sollDiffs: number[] = [];
  const mismatches: Array<{ ts: string; label: string; ours: number; surfer: number }> = [];
  let matched = 0;

  for (const o of ours) {
    const s = nearest(surfer, o.ts, args.maxGap);
    if (!s) continue;
    matched++;
    diffs.push(Math.abs(o.signal - s.signal));
    const labels = new Set([...Object.keys(o.devices), ...Object.keys(s.devices)]);
    for (const label of labels) {
      const a = o.devices[label]?.soll ?? 0;
      const b = s.devices[label]?.soll ?? 0;
      const ds = Math.abs(a - b);
      sollDiffs.push(ds);
      if (ds > args.tol && mismatches.length < 20) {
        mismatches.push({ ts: new Date(o.ts).toISOString(), label, ours: a, surfer: b });
      }
    }
  }

  diffs.sort((a, b) => a - b);
  sollDiffs.sort((a, b) => a - b);

  const report = {
    since: args.since,
    toleranceW: args.tol,
    cyclesOurs: ours.length,
    cyclesSurfer: surfer.length,
    matched,
    signalDiffW: diffs.length
      ? { mean: Math.round(diffs.reduce((a, b) => a + b, 0) / diffs.length), p95: pct(diffs, 95), max: diffs[diffs.length - 1] }
      : null,
    sollDiffW: sollDiffs.length
      ? {
          mean: Math.round(sollDiffs.reduce((a, b) => a + b, 0) / sollDiffs.length),
          p95: pct(sollDiffs, 95),
          max: sollDiffs[sollDiffs.length - 1],
          withinTolPct: Math.round((sollDiffs.filter((d) => d <= args.tol).length / sollDiffs.length) * 100),
        }
      : null,
    mismatches,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`Schattenlauf-Vergleich (seit ${args.since})`);
  console.log(`Zyklen: Schattenlauf ${report.cyclesOurs} · Surfer ${report.cyclesSurfer} · zugeordnet ${report.matched}`);
  if (report.signalDiffW) {
    console.log(
      `Regelsignal-Abweichung: Mittel ${report.signalDiffW.mean} W · p95 ${report.signalDiffW.p95} W · max ${report.signalDiffW.max} W`,
    );
  }
  if (report.sollDiffW) {
    console.log(
      `Sollwert-Abweichung: Mittel ${report.sollDiffW.mean} W · p95 ${report.sollDiffW.p95} W · max ${report.sollDiffW.max} W · innerhalb ±${args.tol} W: ${report.sollDiffW.withinTolPct} %`,
    );
  }
  if (mismatches.length) {
    console.log("Größte Abweichungen:");
    for (const m of mismatches.slice(0, 10)) console.log(`  ${m.ts} ${m.label}: unser ${m.ours} W vs. Surfer ${m.surfer} W`);
  } else {
    console.log(`Keine Sollwert-Abweichung > ${args.tol} W.`);
  }
}

main();

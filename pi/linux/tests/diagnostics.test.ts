import assert from "node:assert/strict";
import { test } from "node:test";
import { branchWarning, logExcerpt, redact, secretValues } from "../src/diagnostics.ts";

const cfg: any = {
  devices: [{ id: "a", sn: "EEB4AEP1P000001" }],
  broker: { host: "1.2.3.4", user: "u", password: "BrokerPW999" },
  ui: { user: "admin", password: "GeheimPW123", auth: true },
  cloud: { appToken: "TOKENabcdef123456", enabled: true },
  forecast: { solcastKey: "SOLCASTkey00112233" },
};

test("secretValues sammelt Passwoerter/Tokens/Keys", () => {
  const v = secretValues(cfg);
  for (const s of ["BrokerPW999", "GeheimPW123", "TOKENabcdef123456", "SOLCASTkey00112233"]) assert.ok(v.includes(s), s);
  assert.ok(!v.includes("1.2.3.4"));
});

test("redact schwaerzt Geheimnisse und kuerzt Seriennummern", () => {
  const t = redact("login GeheimPW123 token TOKENabcdef123456 sn EEB4AEP1P000001 pack JO2AEP1P0400002", cfg, ["JO2AEP1P0400002"]);
  assert.ok(!t.includes("GeheimPW123") && !t.includes("TOKENabcdef123456"));
  assert.ok(!t.includes("EEB4AEP1P000001") && t.includes("***0001"));
  assert.ok(t.includes("***0002"));
});

test("logExcerpt: nur Auffaelliges mit Kontextzeile, Begrenzung, Minutenfilter", () => {
  const now = new Date();
  const ts = (min: number) => {
    const d = new Date(now.getTime() - min * 60000);
    const p = (n: number) => String(n).padStart(2, "0");
    return `[${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}]`;
  };
  const lines = [`${ts(120)} alt normal`, `${ts(30)} ruhig`, `${ts(29)} Geraet X offline`, `${ts(5)} alles ok`, `${ts(2)} Fehler beim Schreiben`];
  const issues = logExcerpt(lines, "issues", 0, 300);
  assert.equal(issues.length, 4); // 2 Treffer + je 1 Kontextzeile davor (die Zeilen 29 und 5 ueberlappen nicht)
  assert.ok(issues.some((l) => l.includes("offline")) && issues.some((l) => l.includes("Fehler beim Schreiben")));
  assert.ok(!issues.some((l) => l.includes("alt normal")));
  const last15 = logExcerpt(lines, "all", 15, 300);
  assert.deepEqual(last15.map((l) => l.replace(/^\[[^\]]+\] /, "")), ["alles ok", "Fehler beim Schreiben"]);
  const many = Array.from({ length: 50 }, (_, i) => `zeile ${i}`);
  assert.equal(logExcerpt(many, "all", 0, 3).length, 10); // Untergrenze 10
  assert.equal(logExcerpt(many, "all", 0, 20).length, 20);
  assert.equal(logExcerpt(many, "all", 0, 20)[19], "zeile 49");
});

test("branchWarning nur bei Git-Branch ungleich main", () => {
  assert.ok(branchWarning({ source: "git", branch: "fix/x", commit: "abc", date: "", dirty: false }).includes("fix/x"));
  assert.equal(branchWarning({ source: "git", branch: "main", commit: "abc", date: "", dirty: false }), "");
  assert.equal(branchWarning({ source: "release", branch: "", commit: "", date: "", dirty: false }), "");
  assert.equal(branchWarning({ source: "exe", branch: "", commit: "", date: "", dirty: false }), "");
});

test("redact kuerzt Standort-Koordinaten mit *** (konfiguriert und als Paar)", () => {
  const c: any = { ...cfg, location: { lat: 52.9914, lon: 9.1471, tz: "Europe/Berlin" } };
  const a = redact("Fehler: No PVGIS database available for 52.9914, 9.1471 (3327769)", c);
  assert.ok(!a.includes("52.9914") && !a.includes("9.1471"), a);
  assert.ok(a.includes("52.***14") && a.includes("9.***71"), a);
  const b = redact("Forecast fuer 48.1372, 11.5755 nicht verfuegbar", cfg);
  assert.ok(b.includes("48.***72, 11.***55"), b);
  assert.ok(redact("Zyklus 12.5 s, Netz 1922.5 W", cfg).includes("12.5 s"));
});

import assert from "node:assert/strict";
import test from "node:test";
import { parseForecastSolar, parseSolcast } from "../src/io/forecast.ts";

test("parseForecastSolar: wh_days und nächster Watt-Wert", () => {
  const now = new Date(2026, 11, 20, 12, 5);
  const j = {
    result: {
      watts: { "2026-12-20 11:45": 1800, "2026-12-20 12:00": 1900, "2026-12-20 12:15": 2000 },
      wh_days: { "2026-12-20": 6500, "2026-12-21": 7200 },
    },
  };
  const p = parseForecastSolar(j, now);
  assert.equal(p.today_kwh, 6.5);
  assert.equal(p.tomorrow_kwh, 7.2);
  assert.equal(p.now_w, 1900); // letzter Zeitstempel <= jetzt (+1 min Toleranz)
});

test("parseSolcast: 30-min-Slots zu kWh summieren, jetzt-Wert", () => {
  const now = new Date(2026, 11, 20, 12, 20);
  const mk = (iso: string, kw: number) => ({ period_end: iso, pv_estimate: kw });
  const j = {
    forecasts: [
      mk("2026-12-20T10:00:00.0000000Z", 1.0),
      mk("2026-12-20T10:30:00.0000000Z", 2.0),
      mk("2026-12-21T10:00:00.0000000Z", 3.0),
    ],
  };
  const p = parseSolcast(j, now);
  // 10:00Z = 11:00 lokal (CET), 10:30Z = 11:30 lokal → beide am 20.12.
  assert.ok(p.today_kwh !== null && p.today_kwh > 1.0);
  assert.ok(p.tomorrow_kwh !== null);
  assert.equal(p.now_w, null); // kein Slot in der Nähe von 12:20
});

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

import { fetchForecast, httpErrorDetail } from "../src/io/forecast.ts";

test("httpErrorDetail liest den Grund aus Forecast.Solar-/Solcast-Antworten", async () => {
  const r1 = new Response(JSON.stringify({ result: "No PVGIS database available for 52.6, 13.4", message: { code: 601, text: "No PVGIS database available for 52.6, 13.4 (3324789)" } }), { status: 422 });
  assert.match(await httpErrorDetail(r1), /No PVGIS database available/);
  const r2 = new Response("422 Unprocessable Entity, invalid location, invalid plane definition or kWp == 0", { status: 422 });
  assert.match(await httpErrorDetail(r2), /kWp == 0/);
  const r3 = new Response("", { status: 500 });
  assert.equal(await httpErrorDetail(r3), "");
});

test("fetchForecast: HTTP-Fehler enthaelt Klartext, bei kWp 0 mit Hinweis", async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async () => new Response("422 Unprocessable Entity, invalid location, invalid plane definition or kWp == 0", { status: 422 })) as typeof fetch;
  try {
    await assert.rejects(
      fetchForecast({ source: "forecastsolar", intervalMin: 60, tilt: 30, azimuth: 0, kwp: 0, solcastKey: "", solcastSite: "" } as any, { lat: 52.5, lon: 13.4 } as any),
      (e: Error) => /HTTP 422/.test(e.message) && /kWp == 0/.test(e.message) && /Anlagengröße kWp ist 0/.test(e.message),
    );
  } finally {
    globalThis.fetch = orig;
  }
});

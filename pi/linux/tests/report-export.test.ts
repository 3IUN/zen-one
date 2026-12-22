import assert from "node:assert/strict";
import test from "node:test";
import { reportCsv, reportPdf, type ReportExportData } from "../src/report_export.ts";

const data: ReportExportData = {
  days: [
    {
      date: "2026-12-20",
      pv_kwh: 2.5, grid_import_kwh: 5.1, grid_export_kwh: 0.2, charge_kwh: 1.0, discharge_kwh: 1.8, home_kwh: 6.3,
      soc_min: 40, soc_max: 80, autarky_pct: 55.5, samples: 100,
      regel_im_band_pct: 61.2, regel_median_abw_w: 12, regel_versatz_w: -3,
      zyklus_avg_ms: 2000, zyklus_max_ms: 9000, zyklus_n: 1500,
      stellbefehle: { a: 2, b: 3 }, stoerungen: { nicht_erreichbar: 1, takt_uebersprungen: 2, watchdog: 0 },
    },
  ],
  totals: { pv_kwh: 2.5, grid_import_kwh: 5.1, grid_export_kwh: 0.2, charge_kwh: 1.0, discharge_kwh: 1.8, home_kwh: 6.3, autarky_pct: 55.5 },
  devices: [{ id: "a", label: "Gerät A" }, { id: "b", label: "Gerät B" }],
  devSocByDay: { "2026-12-20": { "0": { min: 45, max: 79 }, "1": { min: 38, max: 76 } } },
};

test("CSV-Export: Kopf, Tageswerte, Summe", () => {
  const csv = reportCsv(data);
  assert.match(csv, /Datum;Solar_kWh;Haus_kWh/);
  assert.match(csv, /SOC_Gerät A_min;SOC_Gerät A_max;SOC_Gerät B_min;SOC_Gerät B_max/);
  assert.match(csv, /2026-12-20;2,50;6,30;5,10;0,20;1,00;1,80;55,50;40,00;80,00;45,00;79,00;38,00;76,00;61,20;12,00;-3,00;2000;9000;1500;2;3;1;2;0/);
  assert.match(csv, /Summe;2,50;6,30;5,10;0,20;1,00;1,80;55,50/);
});

test("PDF-Export: gueltiges PDF mit Tageswerten", () => {
  const pdf = reportPdf(data, { from: "2026-12-20", to: "2026-12-20", now: new Date(2026, 11, 21, 15, 0) });
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const txt = pdf.toString("latin1");
  assert.match(txt, /ZEN ONE - Bericht/);
  assert.match(txt, /20\.12\.2026/);
  assert.match(txt, /Seite 1/);
  assert.match(txt, /%%EOF/);
});

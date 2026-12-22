// Export des Berichts (gewählter Zeitraum): CSV und PDF (ohne externe Abhängigkeiten).
import type { DaySummary } from "./store/stats.ts";

export interface ReportExportData {
  days: DaySummary[];
  totals: {
    pv_kwh: number;
    grid_import_kwh: number;
    grid_export_kwh: number;
    charge_kwh: number;
    discharge_kwh: number;
    home_kwh: number;
    autarky_pct: number | null;
  } | null;
  devices?: Array<{ id: string; label: string }>;
  /** date -> deviceIndex -> {min,max} */
  devSocByDay?: Record<string, Record<string, { min: number | null; max: number | null }>>;
}

function n2(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return "";
  return (Math.round(Number(v) * 100) / 100).toFixed(2);
}

function n2de(v: number | null | undefined): string {
  const s = n2(v);
  return s ? s.replace(".", ",") : "-";
}

function devLabel(devices: ReportExportData["devices"], i: number): string {
  const d = devices && devices[i];
  return (d && d.label) || "Gerät " + (i + 1);
}

/** CSV (Trennzeichen ;, Dezimalkomma) mit Tageswerten, Stellbefehlen je Gerät, Störungen und SOC je Gerät. */
export function reportCsv(r: ReportExportData): string {
  const nDev = (r.devices || []).length;
  const socCols: string[] = [];
  const wrCols: string[] = [];
  for (let i = 0; i < nDev; i++) {
    const lbl = devLabel(r.devices, i).replace(/[;,]/g, " ").trim();
    socCols.push(`SOC_${lbl}_min`, `SOC_${lbl}_max`);
    wrCols.push(`Stellbefehle_${lbl}`);
  }
  const head = [
    "Datum", "Solar_kWh", "Haus_kWh", "Netzbezug_kWh", "Einspeisung_kWh", "Batterie_geladen_kWh", "Batterie_entladen_kWh",
    "Autarkie_%", "SOC_min_%", "SOC_max_%",
    ...socCols,
    "Regelguete_%", "Regel_Median_Abw_W", "Regel_Versatz_W",
    "Zyklus_avg_ms", "Zyklus_max_ms", "Zyklen",
    ...wrCols,
    "Stoer_nicht_erreichbar", "Stoer_takt_uebersprungen", "Stoer_watchdog",
  ];
  const lines: string[] = [head.join(";")];
  for (const d of r.days) {
    const row: string[] = [
      d.date,
      n2de(d.pv_kwh), n2de(d.home_kwh), n2de(d.grid_import_kwh), n2de(d.grid_export_kwh),
      n2de(d.charge_kwh), n2de(d.discharge_kwh), n2de(d.autarky_pct),
      n2de(d.soc_min), n2de(d.soc_max),
    ];
    const devSoc = (r.devSocByDay || {})[d.date] || {};
    for (let i = 0; i < nDev; i++) {
      const rec = devSoc[String(i)];
      row.push(rec ? n2de(rec.min) : "", rec ? n2de(rec.max) : "");
    }
    row.push(
      n2de(d.regel_im_band_pct), n2de(d.regel_median_abw_w), n2de(d.regel_versatz_w),
      d.zyklus_avg_ms === null || d.zyklus_avg_ms === undefined ? "" : String(Math.round(d.zyklus_avg_ms)),
      d.zyklus_max_ms === null || d.zyklus_max_ms === undefined ? "" : String(Math.round(d.zyklus_max_ms)),
      String(d.zyklus_n ?? ""),
    );
    for (let i = 0; i < nDev; i++) {
      const did = r.devices && r.devices[i] && r.devices[i].id;
      row.push(String((d.stellbefehle && did && d.stellbefehle[did]) || 0));
    }
    const s = d.stoerungen;
    row.push(String((s && s.nicht_erreichbar) || 0), String((s && s.takt_uebersprungen) || 0), String((s && s.watchdog) || 0));
    lines.push(row.join(";"));
  }
  if (r.totals) {
    const t = r.totals;
    const sum: string[] = [
      "Summe", n2de(t.pv_kwh), n2de(t.home_kwh), n2de(t.grid_import_kwh), n2de(t.grid_export_kwh),
      n2de(t.charge_kwh), n2de(t.discharge_kwh), n2de(t.autarky_pct),
    ];
    for (let i = 0; i < nDev * 2; i++) sum.push(""); // SOC je Gerät: keine Summe
    sum.push("", "", "", "", "", ""); // Regelgüte/Median/Versatz/Zyklus
    for (let i = 0; i < nDev; i++) {
      let total = 0;
      for (const d of r.days) {
        const did = r.devices && r.devices[i] && r.devices[i].id;
        if (did) total += Number((d.stellbefehle && d.stellbefehle[did]) || 0);
      }
      sum.push(String(total));
    }
    sum.push("", "", ""); // Störungen: keine Summe
    lines.push(sum.join(";"));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

// ---- Minimaler PDF-Writer (Helvetica, WinAnsi, ohne Abhängigkeiten) --------

function esc(s: string): string {
  // WinAnsi-kompatible Zeichen (Latin-1) + PDF-Escapes
  const latin = s.replace(/[^\x00-\xff]/g, "?").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  return latin;
}

class Pdf {
  private pages: string[] = [];
  private cur = "";
  private w: number;
  private h: number;
  constructor(w: number, h: number) { this.w = w; this.h = h; }
  newPage(): void {
    if (this.cur) this.pages.push(this.cur);
    this.cur = "";
  }
  text(x: number, y: number, size: number, bold: boolean, s: string): void {
    this.cur += `BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${(this.h - y).toFixed(1)} Tm (${esc(s)}) Tj ET\n`;
  }
  textRight(x: number, y: number, size: number, bold: boolean, s: string): void {
    // grobe Breitenberechnung (Helvetica ~0.55em pro Zeichen)
    const w = s.length * size * 0.55;
    this.text(x - w, y, size, bold, s);
  }
  hline(x1: number, x2: number, y: number): void {
    const yy = (this.h - y).toFixed(1);
    this.cur += `${x1.toFixed(1)} ${yy} m ${x2.toFixed(1)} ${yy} l 0.5 w S\n`;
  }
  build(): Buffer {
    if (this.cur) { this.pages.push(this.cur); this.cur = ""; }
    const objs: string[] = [];
    const nPages = this.pages.length;
    // 1 catalog, 2 pages, 3 font F1, 4 font F2, danach page/content Paare
    const firstPageObj = 5;
    const kids = Array.from({ length: nPages }, (_, i) => `${firstPageObj + i * 2} 0 R`).join(" ");
    objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${nPages} >>`;
    objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    for (let i = 0; i < nPages; i++) {
      const pObj = firstPageObj + i * 2;
      const cObj = pObj + 1;
      objs[pObj] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.w} ${this.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cObj} 0 R >>`;
      const stream = this.pages[i];
      objs[cObj] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream`;
    }
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (let i = 1; i < objs.length; i++) {
      offsets[i] = Buffer.byteLength(out, "latin1");
      out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
    }
    const xrefPos = Buffer.byteLength(out, "latin1");
    out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
}

function deDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

/** PDF-Bericht: Kopf, Summen, Tageswerte-Tabelle (A4 quer, mehrere Seiten). */
export function reportPdf(r: ReportExportData, meta: { from: string; to: string; now?: Date }): Buffer {
  const W = 842, H = 595, margin = 36;
  const pdf = new Pdf(W, H);
  const now = meta.now ?? new Date();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const stamp = `${pad2(now.getDate())}.${pad2(now.getMonth() + 1)}.${now.getFullYear()} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;

  // Spalten: [Titel, x, rechtsbuendig?]
  const cols: Array<{ t: string; x: number; w: number; right?: boolean }> = [
    { t: "Datum", x: 0, w: 70 },
    { t: "Solar", x: 70, w: 52, right: true },
    { t: "Haus", x: 130, w: 52, right: true },
    { t: "Bezug", x: 190, w: 52, right: true },
    { t: "Einspeisung", x: 250, w: 66, right: true },
    { t: "Laden", x: 322, w: 52, right: true },
    { t: "Entladen", x: 380, w: 58, right: true },
    { t: "Autarkie", x: 446, w: 55, right: true },
    { t: "SOC min", x: 506, w: 52, right: true },
    { t: "SOC max", x: 562, w: 52, right: true },
    { t: "Regelgüte", x: 620, w: 62, right: true },
  ];

  let page = 0;
  const startPage = (first: boolean) => {
    if (!first) pdf.newPage();
    page++;
    if (first) {
      pdf.text(margin, 42, 16, true, "ZEN ONE - Bericht");
      pdf.text(margin, 60, 9, false, `Zeitraum: ${deDate(meta.from)} bis ${deDate(meta.to)}  -  ${r.days.length} Tage  -  erstellt ${stamp}`);
      const t = r.totals;
      if (t) {
        pdf.text(margin, 80, 10, true, "Summen (Zeitraum)");
        pdf.text(margin, 94, 9, false,
          `Solar ${n2de(t.pv_kwh)} kWh   Haus ${n2de(t.home_kwh)} kWh   Netzbezug ${n2de(t.grid_import_kwh)} kWh   Einspeisung ${n2de(t.grid_export_kwh)} kWh`);
        pdf.text(margin, 106, 9, false,
          `Batterie geladen ${n2de(t.charge_kwh)} kWh   Batterie entladen ${n2de(t.discharge_kwh)} kWh   Autarkie ${t.autarkie_pct === null ? "-" : n2de(t.autarkie_pct) + " %"}`);
      }
    } else {
      pdf.text(margin, 30, 9, false, `ZEN ONE - Bericht ${deDate(meta.from)} bis ${deDate(meta.to)} (Fortsetzung)`);
    }
    const yHead = first ? 126 : 46;
    // Kopfzeile Tabelle
    for (const c of cols) {
      if (c.right) pdf.textRight(margin + c.x + c.w, yHead, 8, true, c.t);
      else pdf.text(margin + c.x, yHead, 8, true, c.t);
    }
    pdf.hline(margin, W - margin, yHead + 3);
    pdf.textRight(W - margin, yHead - 10, 7, false, `Seite ${page}`);
    return yHead + 14;
  };

  let y = startPage(true);
  for (const d of r.days) {
    if (y > H - 36) y = startPage(false);
    const vals = [
      deDate(d.date), n2de(d.pv_kwh), n2de(d.home_kwh), n2de(d.grid_import_kwh), n2de(d.grid_export_kwh),
      n2de(d.charge_kwh), n2de(d.discharge_kwh), d.autarkie_pct === null ? "-" : n2de(d.autarkie_pct),
      d.soc_min === null ? "-" : n2de(d.soc_min), d.soc_max === null ? "-" : n2de(d.soc_max),
      d.regel_im_band_pct === null || d.regel_im_band_pct === undefined ? "-" : n2de(d.regel_im_band_pct),
    ];
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      if (c.right) pdf.textRight(margin + c.x + c.w, y, 8, false, vals[i]);
      else pdf.text(margin + c.x, y, 8, false, vals[i]);
    }
    y += 12.5;
  }
  // Zusammenfassung / SoC je Gerät + Stellbefehle + Störungen (nur letzte Seite)
  const nDev = (r.devices || []).length;
  const lastY0 = Math.min(H - 40, y + 8);
  let ly = lastY0;
  pdf.text(margin, ly, 8, true, "Detail (SOC je Gerät, min–max in %; Stellbefehle je Gerät; Störungen)");
  ly += 12;
  for (let i = 0; i < nDev; i++) {
    const lbl = devLabel(r.devices, i);
    const stops = ["nicht erreichbar", "Takt übersprungen", "Watchdog"].join("/");
    // Sammelwerte über den Zeitraum
    let socMin = Infinity, socMax = -Infinity;
    for (const d of r.days) {
      const rec = (r.devSocByDay || {})[d.date] && (r.devSocByDay || {})[d.date][String(i)];
      if (rec && rec.min !== null) socMin = Math.min(socMin, rec.min);
      if (rec && rec.max !== null) socMax = Math.max(socMax, rec.max);
    }
    const socTxt = socMin === Infinity ? "-" : `${socMin}–${socMax} %`;
    let wr = 0, st = 0;
    for (const d of r.days) {
      const did = r.devices && r.devices[i] && r.devices[i].id;
      if (did && d.stellbefehle) wr += Number(d.stellbefehle[did] || 0);
      if (d.stoerungen) st += (d.stoerungen.nicht_erreichbar || 0) + (d.stoerungen.takt_uebersprungen || 0) + (d.stoerungen.watchdog || 0);
    }
    const line = `${lbl}: SOC ${socTxt}  |  Stellbefehle ${wr}  |  Störungen ${st} (${stops})`;
    if (ly > H - 44) { pdf.newPage(); ly = 40; pdf.text(margin, ly, 8, true, "Detail (Fortsetzung)"); ly += 12; }
    pdf.text(margin, ly, 8, false, line.slice(0, 120));
    ly += 11;
  }
  return pdf.build();
}

// PV-Prognose: zwei wählbare Quellen (wie aus dem HA-Setup portiert, aber ohne HA):
//  - Forecast.Solar (öffentliche API, ohne Key): /estimate/{lat}/{lon}/{decl}/{az}/{kwp}
//  - Solcast (Hobby-API, API-Key + Site-ID): /rooftop_sites/{id}/forecasts

import type { ForecastConfig, LocationConfig } from "../core/types.ts";

export interface ForecastData {
  source: "forecastsolar" | "solcast";
  today_kwh: number | null;
  tomorrow_kwh: number | null;
  now_w: number | null;
  updated_at: number;
}

function dateKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function r2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Forecast.Solar-Antwort: { result: { watts: {"YYYY-MM-DD HH:MM": W}, wh_days: {"YYYY-MM-DD": Wh} } } */
export function parseForecastSolar(j: any, now: Date = new Date()): Pick<ForecastData, "today_kwh" | "tomorrow_kwh" | "now_w"> {
  const res = j?.result ?? j ?? {};
  const watts: Record<string, number> = res.watts ?? {};
  const whDays: Record<string, number> = res.watt_hours_day ?? res.wh_days ?? {};
  const today = dateKey(now);
  const tm = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrow = dateKey(tm);

  const today_kwh = typeof whDays[today] === "number" ? r2(whDays[today] / 1000) : null;
  const tomorrow_kwh = typeof whDays[tomorrow] === "number" ? r2(whDays[tomorrow] / 1000) : null;

  // Leistung "jetzt": letzter Zeitstempel <= jetzt (Format "YYYY-MM-DD HH:MM")
  let nowW: number | null = null;
  let best = 0;
  for (const k of Object.keys(watts)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(k);
    if (!m) continue;
    const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
    if (t <= now.getTime() + 60_000 && (!best || t > best)) {
      best = t;
      nowW = Number(watts[k]);
    }
  }
  if (nowW === null) {
    // Fallback: erster Eintrag (falls Liste in der Zukunft beginnt)
    const first = Object.keys(watts).sort()[0];
    if (first) nowW = Number(watts[first]);
  }
  return { today_kwh, tomorrow_kwh, now_w: nowW === null || !Number.isFinite(nowW) ? null : Math.round(nowW) };
}

/** Solcast-Antwort: { forecasts: [{ period_end: ISO, pv_estimate: kW (30-min-Slot), ... }] } */
export function parseSolcast(j: any, now: Date = new Date()): Pick<ForecastData, "today_kwh" | "tomorrow_kwh" | "now_w"> {
  const list: any[] = Array.isArray(j?.forecasts) ? j.forecasts : [];
  const today = dateKey(now);
  const tm = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrow = dateKey(tm);

  let todayKwh = 0;
  let tomorrowKwh = 0;
  let seenToday = false;
  let seenTomorrow = false;
  let nowW: number | null = null;
  let bestDist = Infinity;

  for (const f of list) {
    const pe = new Date(f.period_end);
    if (isNaN(pe.getTime())) continue;
    const kw = Number(f.pv_estimate);
    if (!Number.isFinite(kw)) continue;
    // 30-Minuten-Slot: Energie = kW * 0,5 h
    const dk = dateKey(pe);
    if (dk === today) {
      todayKwh += kw * 0.5;
      seenToday = true;
    } else if (dk === tomorrow) {
      tomorrowKwh += kw * 0.5;
      seenTomorrow = true;
    }
    // "jetzt": Slot, dessen Ende am nächsten an jetzt liegt (max. 45 min Abstand)
    const dist = Math.abs(pe.getTime() - now.getTime());
    if (dist < bestDist && dist <= 45 * 60 * 1000) {
      bestDist = dist;
      nowW = Math.round(kw * 1000);
    }
  }

  return {
    today_kwh: seenToday ? r2(todayKwh) : null,
    tomorrow_kwh: seenTomorrow ? r2(tomorrowKwh) : null,
    now_w: nowW,
  };
}

/** Fehlertext aus einer HTTP-Fehlerantwort (z. B. Forecast.Solar 422: "kWp == 0", "No PVGIS database ...") kurz zusammenfassen. */
export async function httpErrorDetail(res: Response): Promise<string> {
  let text = "";
  try { text = (await res.text()).trim(); } catch { /* egal */ }
  if (!text) return "";
  try {
    const j = JSON.parse(text);
    const m = j?.message?.text ?? j?.result?.message ?? j?.response_status?.message ?? (typeof j?.result === "string" ? j.result : "") ?? "";
    if (typeof m === "string" && m) text = m;
  } catch { /* kein JSON: Rohtext */ }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 160 ? text.slice(0, 157) + "..." : text;
}

export async function fetchForecast(
  cfg: ForecastConfig,
  loc: LocationConfig | null,
  now: Date = new Date(),
  timeoutMs = 15000,
): Promise<ForecastData> {
  if (cfg.source === "forecastsolar") {
    if (!loc) throw new Error("Standort (lat/lon) fehlt");
    const url =
      `https://api.forecast.solar/estimate/${loc.lat}/${loc.lon}/${cfg.tilt}/${cfg.azimuth}/${cfg.kwp}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
    if (!res.ok) { const d = await httpErrorDetail(res); throw new Error(`Forecast.Solar HTTP ${res.status}${d ? ": " + d : ""}${res.status === 422 && cfg.kwp <= 0 ? " (Anlagengröße kWp ist 0)" : ""}`); }
    const j = await res.json();
    const p = parseForecastSolar(j, now);
    return { source: "forecastsolar", ...p, updated_at: Date.now() };
  }
  if (cfg.source === "solcast") {
    if (!cfg.solcastKey) throw new Error("Solcast API-Key fehlt");
    if (!cfg.solcastSite) throw new Error("Solcast Site-ID fehlt");
    const url = `https://api.solcast.com.au/rooftop_sites/${encodeURIComponent(cfg.solcastSite)}/forecasts?format=json`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/json", Authorization: `Bearer ${cfg.solcastKey}` },
    });
    if (!res.ok) { const d = await httpErrorDetail(res); throw new Error(`Solcast HTTP ${res.status}${d ? ": " + d : ""}`); }
    const j = await res.json();
    const p = parseSolcast(j, now);
    return { source: "solcast", ...p, updated_at: Date.now() };
  }
  throw new Error("keine Prognose-Quelle");
}

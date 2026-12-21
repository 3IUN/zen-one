// Zeitplan-Modell (eigene Umsetzung, nach bewährtem Vorbild):
// Fenster mit Betriebsarten zero | fixed | charge | locked, Außen-Modus,
// Sonnenzeiten (sunrise/sunset mit Versatz), ausgenommene Geräte und
// minSoc-Reserve je Kalendermonat.

import type { LocationConfig, ScheduleConfig, ScheduleMode, ScheduleWindow } from "./types.ts";

export const MAX_WINDOWS = 20;

/** "HH:MM" → Minuten seit Mitternacht (oder null bei ungültig). */
export function parseHm(hm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function isSunTime(v: string): boolean {
  return v === "sunrise" || v === "sunset";
}

/** Datums-/Uhrzeitanteile eines Zeitpunkts in einer IANA-Zeitzone (Fallback: Host-Zeitzone). */
function zonedParts(date: Date, tz?: string): { y: number; mo: number; d: number; h: number; mi: number; offMin: number } {
  const fallback = () => ({
    y: date.getFullYear(), mo: date.getMonth() + 1, d: date.getDate(),
    h: date.getHours(), mi: date.getMinutes(), offMin: -date.getTimezoneOffset(),
  });
  if (!tz) return fallback();
  try {
    const dtf = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    const g: Record<string, string> = {};
    for (const p of dtf.formatToParts(date)) g[p.type] = p.value;
    const y = Number(g.year), mo = Number(g.month), d = Number(g.day);
    const h = Number(g.hour) % 24, mi = Number(g.minute);
    if (![y, mo, d, h, mi].every(Number.isFinite)) return fallback();
    const asUtc = Date.UTC(y, mo - 1, d, h, mi);
    const offMin = Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
    return { y, mo, d, h, mi, offMin };
  } catch {
    return fallback();
  }
}

/**
 * Sonnenauf-/-untergang in lokalen Minuten der Standort-Zeitzone (NOAA-Näherung).
 * Ohne `loc.tz` wird die Host-Zeitzone verwendet. null bei fehlendem Standort oder Polartag/-nacht.
 */
export function sunTimes(date: Date, loc: LocationConfig | null | undefined): { sunrise: number; sunset: number } | null {
  if (!loc) return null;
  const zp = zonedParts(date, loc.tz);
  const start = Date.UTC(zp.y, 0, 1);
  const dayOfYear = Math.floor((Date.UTC(zp.y, zp.mo - 1, zp.d) - start) / 86400000) + 1;
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + 0.5);
  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const lat = (loc.lat * Math.PI) / 180;
  const cosHa =
    Math.cos((90.833 * Math.PI) / 180) / (Math.cos(lat) * Math.cos(decl)) - Math.tan(lat) * Math.tan(decl);
  if (cosHa < -1 || cosHa > 1) return null; // Polartag / Polarnacht
  const haDeg = (Math.acos(cosHa) * 180) / Math.PI;
  const tzOffsetMin = zp.offMin; // Minuten östlich von UTC in der Standort-Zeitzone
  const norm = (m: number) => ((Math.round(m) % 1440) + 1440) % 1440;
  const sunriseUtc = 720 - 4 * (loc.lon + haDeg) - eqtime;
  const sunsetUtc = 720 - 4 * (loc.lon - haDeg) - eqtime;
  return { sunrise: norm(sunriseUtc + tzOffsetMin), sunset: norm(sunsetUtc + tzOffsetMin) };
}

function boundMinutes(v: string, offset: number | undefined, sun: { sunrise: number; sunset: number } | null): number | null {
  if (v === "sunrise") return sun ? (((sun.sunrise + (offset ?? 0)) % 1440) + 1440) % 1440 : null;
  if (v === "sunset") return sun ? (((sun.sunset + (offset ?? 0)) % 1440) + 1440) % 1440 : null;
  return parseHm(v);
}

/** Start-/End-Minute eines Fensters (aufgelöst inkl. Sonnenzeiten); null wenn ungültig/kein Standort. */
export function windowBounds(w: ScheduleWindow, now: Date, loc?: LocationConfig | null): { from: number; to: number } | null {
  const sun = isSunTime(w.from) || isSunTime(w.to) ? sunTimes(now, loc) : null;
  if ((isSunTime(w.from) || isSunTime(w.to)) && !sun) return null;
  const from = boundMinutes(w.from, w.fromOffset, sun);
  const to = boundMinutes(w.to, w.toOffset, sun);
  if (from === null || to === null || from === to) return null;
  return { from, to };
}

/** Ist das Fenster zur lokalen Zeit `now` aktiv? (Über Mitternacht: from > to.) */
export function windowActive(w: ScheduleWindow, now: Date, loc?: LocationConfig | null): boolean {
  const b = windowBounds(w, now, loc);
  if (!b) return false;
  // Wochentag: falls das Fenster über Mitternacht geht, gehört der Teil nach 00:00 zum Vortag.
  const day = now.getDay();
  const prevDay = (day + 6) % 7;
  const dayOk = (w.days ?? []).includes(day);
  const prevOk = (w.days ?? []).includes(prevDay);
  if (!dayOk && !(b.from > b.to && prevOk)) return false;

  const cur = now.getHours() * 60 + now.getMinutes();
  if (b.from < b.to) return dayOk && cur >= b.from && cur < b.to;
  // über Mitternacht
  if (cur >= b.from) return dayOk;
  if (cur < b.to) return prevOk;
  return false;
}

export interface ResolvedSchedule {
  /** true, wenn der Zeitplan aktiv ist (enabled + mindestens ein Fenster) */
  active: boolean;
  mode: ScheduleMode;
  window: ScheduleWindow | null;
}

/**
 * Aktuelle Betriebsart: aktives Fenster (erstes passendes), sonst der Außen-Modus
 * ("locked" = Entladen gesperrt, "zero" = normale Regelung).
 */
export function resolveMode(schedule: ScheduleConfig | undefined | null, now: Date, loc?: LocationConfig | null): ResolvedSchedule {
  const s = schedule;
  if (!s || !s.enabled || !s.windows || s.windows.length === 0) {
    return { active: false, mode: "zero", window: null };
  }
  for (const w of s.windows) {
    if (windowActive(w, now, loc)) {
      return { active: true, mode: w.mode, window: w };
    }
  }
  return { active: true, mode: s.outside === "zero" ? "zero" : "locked", window: null };
}

/** Vereinfachte Minute-für-Minute-Zeitleiste eines Tages (für die Übersichts-Balken). */
export interface TimelineSegment {
  from: number;
  to: number;
  mode: ScheduleMode;
  windowId: string | null;
}

export function timelineSegments(schedule: ScheduleConfig | undefined | null, day: Date, loc?: LocationConfig | null): TimelineSegment[] {
  const s = schedule;
  const segs: TimelineSegment[] = [];
  if (!s || !s.enabled || !s.windows || s.windows.length === 0) return segs;

  let curMode: ScheduleMode | null = null;
  let curWid: string | null = null;
  let segStart = 0;
  for (let m = 0; m < 1440; m++) {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m, 0);
    const r = resolveMode(s, d, loc);
    const mode = r.mode;
    const wid = r.window ? r.window.id : null;
    if (curMode === null) {
      curMode = mode;
      curWid = wid;
      segStart = 0;
    } else if (mode !== curMode || wid !== curWid) {
      segs.push({ from: segStart, to: m, mode: curMode, windowId: curWid });
      curMode = mode;
      curWid = wid;
      segStart = m;
    }
  }
  if (curMode !== null) segs.push({ from: segStart, to: 1440, mode: curMode, windowId: curWid });
  return segs;
}

/** minSoc-Reserve für den angegebenen Monat (0 = Januar … 11 = Dezember) oder null, wenn aus. */
export function minSocForMonth(schedule: ScheduleConfig | undefined | null, month: number): number | null {
  if (!schedule?.minSoc?.enabled) return null;
  const v = schedule.minSoc.values?.[month];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

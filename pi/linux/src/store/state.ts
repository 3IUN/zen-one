import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PersistentState {
  /** Geräte-ID → Datum des letzten Vollladens ("YYYY-MM-DD") */
  lastFull: Record<string, string>;
  /** Datum der zuletzt gesendeten Tagesübersicht */
  lastSummaryDate: string | null;
  /** Datum des zuletzt gesendeten Abendberichts (PV 0 W) */
  lastEveningDate?: string | null;
  /** Zeitpunkt (Unix-Sekunden) der zuletzt gesendeten Berichte – für die Differenz-Angaben */
  lastMorningAt?: number | null;
  lastEveningAt?: number | null;
  /** Bereits gemeldete schwache Packs (Schlüssel: deviceId:packSn) */
  packLow: Record<string, boolean>;
  /** Zuletzt erfolgreich geholte PV-Prognose (überlebt Neustarts / 429er) */
  forecast?: { data: unknown; at: number } | null;
  /** Kälte-Weckruf: Tageszähler und letztes Ende je Geräte-ID */
  cold?: Record<string, { d: string; n: number; end: number; block: boolean }>;
  /** Monat (YYYY-MM), für den die monatliche minSoc-Vorgabe zuletzt am Monatsersten geschrieben wurde */
  minSocApplied?: string | null;
}

export function defaultPersistentState(): PersistentState {
  return { lastFull: {}, lastSummaryDate: null, lastEveningDate: null, lastMorningAt: null, lastEveningAt: null, packLow: {}, cold: {} };
}

/** Kleiner JSON-Zustandsspeicher (data/state.json), atomar geschrieben. */
export class StateStore {
  data: PersistentState;
  private file: string;

  constructor(file: string) {
    this.file = file;
    let loaded: Partial<PersistentState> = {};
    if (existsSync(file)) {
      try {
        loaded = JSON.parse(readFileSync(file, "utf8")) as Partial<PersistentState>;
      } catch {
        loaded = {};
      }
    }
    this.data = {
      lastFull: loaded.lastFull && typeof loaded.lastFull === "object" ? loaded.lastFull : {},
      lastSummaryDate: loaded.lastSummaryDate ?? null,
      lastEveningDate: loaded.lastEveningDate ?? null,
      lastMorningAt: typeof loaded.lastMorningAt === "number" ? loaded.lastMorningAt : null,
      lastEveningAt: typeof loaded.lastEveningAt === "number" ? loaded.lastEveningAt : null,
      packLow: loaded.packLow && typeof loaded.packLow === "object" ? loaded.packLow : {},
      forecast: loaded.forecast ?? null,
      cold: loaded.cold && typeof loaded.cold === "object" ? loaded.cold : {},
      minSocApplied: typeof loaded.minSocApplied === "string" ? loaded.minSocApplied : null,
    };
  }

  save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = this.file + ".tmp";
      writeFileSync(tmp, JSON.stringify(this.data, null, 2) + "\n", "utf8");
      renameSync(tmp, this.file);
    } catch {
      /* Zustand ist nicht kritisch — Fehler nicht in die Regelung tragen */
    }
  }
}

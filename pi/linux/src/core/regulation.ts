// Regelkern — eigene Umsetzung (TypeScript) der Regelung aus surfer1264/Zendure-Stuff (MIT):
// Copyright (c) 2025-2026 Jörg Ihlefeld, https://github.com/surfer1264/Zendure-Stuff, https://surfer1264.github.io/Zendure-Stuff/
// Ohne Shelly-Abhängigkeiten und ohne KVS. Alle Funktionen sind rein
// (kein I/O, keine Timer); der Regulator (src/regulator.ts) ruft sie auf.

import type {
  AppConfig,
  Band,
  DerivedParams,
  DeviceConfig,
  DeviceState,
  DeviceWrite,
  ModeState,
  Plan,
  PreparedConfig,
  RegulatorState,
} from "./types.ts";

export const SOC_GAP = 5;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clampBand(b: Band): void {
  if (b.concentrateBelow < 35) b.concentrateBelow = 35;
  if (b.spreadAbove < 50) b.spreadAbove = 50;
  if (b.concentrateBelow >= b.spreadAbove) b.spreadAbove = b.concentrateBelow + 15;
}

/** Normalisiert Config (Grenzen wie im Original) und berechnet die abgeleiteten Parameter. */
export function prepare(raw: AppConfig): PreparedConfig {
  const cfg: AppConfig = structuredClone(raw);
  const r = cfg.regulation;

  r.intervalMs = Math.max(2000, r.intervalMs || 4000);

  if (!cfg.safety) cfg.safety = { enabled: true, blockBelow: 2.9, releaseAbove: 3.1 };
  for (const d of cfg.devices) {
    if (typeof d.participates !== "boolean") d.participates = true;
    if (typeof d.minSoc !== "number") d.minSoc = 10;
    if (typeof d.maxSoc !== "number") d.maxSoc = 100;
    d.minSoc = Math.max(5, Math.min(100 - SOC_GAP, d.minSoc));
    d.maxSoc = Math.max(d.minSoc + SOC_GAP, Math.min(100, d.maxSoc));
    if (typeof d.inputLimit !== "number") d.inputLimit = 0;
    d.inputLimit = Math.max(0, Math.min(d.maxInputPower, d.inputLimit));
  }

  r.dampingFactor = clamp(r.dampingFactor, 0.4, 0.8);
  r.setpoint = clamp(r.setpoint, -1000, 1000);   // Sollwert frei einstellbar (wie Leistungsbereich)
  r.hysteresis = clamp(r.hysteresis, 5, 40);
  r.rebalance.socMargin = clamp(r.rebalance.socMargin, 5, 25);
  r.chargeResetMargin = clamp(r.chargeResetMargin, 10, 25);

  if (r.reverseStopPower >= r.reverseStartupPower) r.reverseStartupPower = r.reverseStopPower + 15;
  if (r.dischargeStopPower < 0) r.dischargeStopPower = 15;
  if (r.dischargeStopPower >= r.dischargeStartupPower) r.dischargeStartupPower = r.dischargeStopPower + 15;
  r.dischargeResetMargin = clamp(r.dischargeResetMargin || 3, 3, 79);
  r.directionChangeHoldCycles = clamp(r.directionChangeHoldCycles, 4, 20);

  clampBand(r.discharge);
  clampBand(r.charge);

  r.idleSkip.cyclesUnchanged = clamp(r.idleSkip.cyclesUnchanged, 3, 50);
  r.idleSkip.maxSkipSeconds = Math.max(r.intervalMs / 1000, r.idleSkip.maxSkipSeconds);

  const params: DerivedParams = {
    jumpThreshold: Math.min(3 * r.hysteresis, 50),
    jumpFactor: clamp(r.jumpFactor ?? 0.9, 0.4, 0.9),
    concentrateHoldCycles: Math.max(5, Math.round((r.concentrateHoldMinutes * 60000) / r.intervalMs)),
    spreadTriggerCycles: 1,
    idleSkipCycles: Math.max(3, Math.round((r.idleSkip.maxSkipSeconds * 1000) / r.intervalMs)),
    standbyHoldCycles: 15,
  };

  return { config: cfg, params };
}

// --------------------------------------------------------------------------
// Verteilung
// --------------------------------------------------------------------------

export function zeroOutputs(n: number): number[] {
  return new Array<number>(n).fill(0);
}

export function dischargeResetMarginFor(dc: DeviceConfig, cfg: AppConfig): number {
  return Math.max(3, Math.min(cfg.regulation.dischargeResetMargin, dc.maxSoc - dc.minSoc - 11));
}

function computeDischargeWeights(
  cfg: AppConfig,
  st: RegulatorState,
  exclude?: boolean[],
): { weight: number[]; active: boolean[] } {
  const t = cfg.devices.length;
  const weight = zeroOutputs(t);
  const active = new Array<boolean>(t).fill(false);
  for (let n = 0; n < t; n++) {
    const ds = st.devices[n];
    const dc = cfg.devices[n];
    if (ds.available && ds.soc !== null) {
      if (ds.socLimit === 2 || ds.soc <= dc.minSoc) ds.dischargeLocked = true;
      else if (ds.soc >= dc.minSoc + dischargeResetMarginFor(dc, cfg)) ds.dischargeLocked = false;
    }
    if (
      !ds.available ||
      ds.soc === null ||   // SoC unbekannt (z. B. Akku-Erkennung läuft noch): weder entladen noch laden
      dc.participates === false ||
      dc.dischargeAllowed === false ||
      ds.socLimit === 2 ||
      ds.dischargeLocked ||
      ds.socStatus === 1 ||
      (exclude && exclude[n])
    ) {
      weight[n] = 0;
      active[n] = false;
      continue;
    }
    let a = ds.soc - dc.minSoc;
    if (a < 0) a = 0;
    weight[n] = a;
    active[n] = a > 0;
  }
  return { weight, active };
}

function evaluateChargeCapacity(
  cfg: AppConfig,
  st: RegulatorState,
  log: (m: string) => void,
): { weight: number[]; active: boolean[] } {
  const t = cfg.devices.length;
  const weight = zeroOutputs(t);
  const active = new Array<boolean>(t).fill(false);
  for (let i = 0; i < t; i++) {
    const ds = st.devices[i];
    const dc = cfg.devices[i];
    if (ds.socLimit === 1 || ds.socStatus === 1) {
      weight[i] = 0;
      active[i] = false;
      continue;
    }
    if (!ds.available || ds.soc === null || dc.participates === false || !dc.reverse) {
      weight[i] = 0;
      active[i] = false;
      continue;
    }
    let s = dc.maxSoc - ds.soc;
    if (s < 0) s = 0;
    weight[i] = s;
    active[i] = s > 0;
    if (s === 0) {
      if (!ds.maxSocLogged) {
        log(`${dc.label}: maxSoc erreicht (${ds.soc}/${dc.maxSoc}%)`);
        ds.maxSocLogged = true;
      }
    } else if (ds.maxSocLogged) {
      log(`${dc.label}: unter maxSoc (${ds.soc}/${dc.maxSoc}%)`);
      ds.maxSocLogged = false;
    }
  }
  return { weight, active };
}

function updateMode(modeState: ModeState, target: number, band: Band, overMax: boolean, params: DerivedParams): "single" | "spread" {
  if (modeState.mode === "single") {
    if (target > band.spreadAbove || overMax) {
      modeState.triggerCycles += 1;
      if (modeState.triggerCycles > params.spreadTriggerCycles) {
        modeState.triggerCycles = 0;
        modeState.holdCycles = 0;
        return "spread";
      }
      return "single";
    }
    modeState.triggerCycles = 0;
    return "single";
  }
  if (target > band.spreadAbove) {
    modeState.holdCycles = 0;
    return "spread";
  }
  if (target < band.concentrateBelow) {
    modeState.holdCycles += 1;
    if (modeState.holdCycles >= params.concentrateHoldCycles) {
      modeState.holdCycles = 0;
      return "single";
    }
    return "spread";
  }
  return "spread";
}

function pickStickyDevice(
  weight: number[],
  active: boolean[],
  modeState: ModeState,
  socMargin: number,
  labels: string[],
  log: (m: string) => void,
): number {
  const r = weight.length;
  if (modeState.active !== null && (!active[modeState.active] || weight[modeState.active] <= 0)) {
    modeState.active = null;
  }
  let best = -1;
  let bestW = -1;
  for (let i = 0; i < r; i++) {
    if (active[i] && weight[i] > bestW) {
      bestW = weight[i];
      best = i;
    }
  }
  if (modeState.active === null) {
    modeState.active = best;
    return modeState.active;
  }
  if (best === -1 || best === modeState.active) {
    return modeState.active;
  }
  const diff = weight[best] - weight[modeState.active];
  if (diff >= socMargin) {
    log(`Ausgleich -> ${labels[best]} (+${Math.round(diff)}%)`);
    modeState.active = best;
  }
  return modeState.active;
}

function waterFillDischarge(target: number, weight: number[], active: boolean[], cfg: AppConfig): number[] {
  const r = weight.length;
  const n = zeroOutputs(r);
  const act = active.slice();
  let remaining = target;
  let guard = 0;
  while (remaining > 0 && guard <= r) {
    guard++;
    let sum = 0;
    for (let i = 0; i < r; i++) if (act[i]) sum += weight[i];
    if (sum <= 0) break;
    let limited = false;
    for (let i = 0; i < r; i++) {
      if (!act[i]) continue;
      const v = (remaining * weight[i]) / sum;
      const max = cfg.devices[i].maxOutput;
      if (v >= max) {
        n[i] = max;
        remaining -= max;
        act[i] = false;
        limited = true;
      }
    }
    if (!limited) {
      for (let i = 0; i < r; i++) if (act[i]) n[i] = (remaining * weight[i]) / sum;
      remaining = 0;
    }
  }
  for (let i = 0; i < r; i++) {
    let v = Math.round(n[i]);
    if (v < cfg.regulation.dischargeStopPower) v = 0;
    n[i] = v;
  }
  return n;
}

function waterFillCharge(target: number, weight: number[], active: boolean[], cfg: AppConfig): number[] {
  const r = weight.length;
  let need = -target;
  const s = zeroOutputs(r);
  const act = active.slice();
  let guard = 0;
  while (need > 0 && guard <= r) {
    guard++;
    let sum = 0;
    for (let i = 0; i < r; i++) if (act[i]) sum += weight[i];
    if (sum <= 0) break;
    let limited = false;
    for (let i = 0; i < r; i++) {
      if (!act[i]) continue;
      const v = (need * weight[i]) / sum;
      const max = cfg.devices[i].maxInputPower;
      if (v >= max) {
        s[i] = max;
        need -= max;
        act[i] = false;
        limited = true;
      }
    }
    if (!limited) {
      for (let i = 0; i < r; i++) if (act[i]) s[i] = (need * weight[i]) / sum;
      need = 0;
    }
  }
  for (let i = 0; i < r; i++) {
    let v = Math.round(s[i]);
    if (v < cfg.regulation.reverseStopPower) v = 0;
    s[i] = v > 0 ? -v : 0;
  }
  return s;
}

function distributeDischarge(
  cfg: AppConfig,
  params: DerivedParams,
  st: RegulatorState,
  target: number,
  exclude: boolean[] | undefined,
  log: (m: string) => void,
): number[] {
  const w = computeDischargeWeights(cfg, st, exclude);
  const active = st.discharge.active;
  const overMax =
    active !== null &&
    active !== -1 &&
    !!cfg.devices[active] &&
    target > cfg.devices[active].maxOutput;
  st.discharge.mode = updateMode(st.discharge, target, cfg.regulation.discharge, overMax, params);

  if (st.discharge.mode === "single") {
    const idx = pickStickyDevice(
      w.weight,
      w.active,
      st.discharge,
      cfg.regulation.rebalance.socMargin,
      cfg.devices.map((d) => d.label),
      log,
    );
    if (idx === -1) return zeroOutputs(cfg.devices.length);
    const dc = cfg.devices[idx];
    const out = zeroOutputs(cfg.devices.length);
    let a = Math.round(target);
    if (a > dc.maxOutput) a = dc.maxOutput;
    if (a < cfg.regulation.dischargeStopPower) a = 0;
    out[idx] = a;
    return out;
  }
  return waterFillDischarge(target, w.weight, w.active, cfg);
}

function distributeCharge(cfg: AppConfig, params: DerivedParams, st: RegulatorState, target: number, log: (m: string) => void): number[] {
  const w = evaluateChargeCapacity(cfg, st, log);
  const need = -target;
  const active = st.charge.active;
  const overMax =
    active !== null &&
    active !== -1 &&
    !!cfg.devices[active] &&
    need > cfg.devices[active].maxInputPower;
  st.charge.mode = updateMode(st.charge, need, cfg.regulation.charge, overMax, params);

  if (st.charge.mode === "single") {
    const idx = pickStickyDevice(
      w.weight,
      w.active,
      st.charge,
      cfg.regulation.rebalance.socMargin,
      cfg.devices.map((d) => d.label),
      log,
    );
    if (idx === -1) return zeroOutputs(cfg.devices.length);
    const dc = cfg.devices[idx];
    const out = zeroOutputs(cfg.devices.length);
    let a = Math.round(need);
    if (a > dc.maxInputPower) a = dc.maxInputPower;
    if (a < cfg.regulation.reverseStopPower) a = 0;
    out[idx] = a > 0 ? -a : 0;
    return out;
  }
  return waterFillCharge(target, w.weight, w.active, cfg);
}

function applyBypassExcessCorrection(
  cfg: AppConfig,
  st: RegulatorState,
  h: number[],
  log: (m: string) => void,
): number[] {
  const t = cfg.devices.length;
  let excess = 0;
  for (let r = 0; r < t; r++) {
    const ds = st.devices[r];
    if (cfg.devices[r].participates === false) continue;
    if (ds.available && ds.socLimit === 1) {
      const n = ds.zenPower - h[r];
      if (n > 0) excess += n;
    }
  }
  if (excess <= 0) return h;
  const out = h.slice();
  let sumPos = 0;
  for (let e = 0; e < t; e++) {
    const ds = st.devices[e];
    if (ds.available && ds.socLimit !== 1 && out[e] > 0) sumPos += out[e];
  }
  if (sumPos <= 0) return h;
  for (let e = 0; e < t; e++) {
    const ds = st.devices[e];
    if (!ds.available || ds.socLimit === 1 || out[e] <= 0) continue;
    const share = out[e] / sumPos;
    const a = Math.round(excess * share);
    out[e] -= a;
    if (out[e] < cfg.regulation.dischargeStopPower) out[e] = 0;
  }
  log(`Bypass-Korrektur: ${Math.round(excess)} W umverteilt`);
  return out;
}

// --------------------------------------------------------------------------
// Hysterese, Pläne, Cooldown
// --------------------------------------------------------------------------

export function isOutputWithinHysteresis(cfg: AppConfig, st: RegulatorState, targets: number[]): boolean {
  for (let t = 0; t < targets.length; t++) {
    const ds = st.devices[t];
    if (!ds.available) continue;
    if (ds.outputLimit === null || ds.acMode === null) return false;
    const want = targets[t] > 0 ? 2 : 1;
    if (want !== ds.acMode) return false;
    if (Math.abs(targets[t] - ds.outputLimit) >= cfg.regulation.hysteresis) return false;
  }
  return true;
}

export function planWrite(signed: number): Plan {
  if (signed === 0) return { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 };
  if (signed > 0) return { acMode: 2, outputLimit: signed, inputLimit: 0, smartMode: 1 };
  return { acMode: 1, outputLimit: 0, inputLimit: Math.abs(signed), smartMode: 1 };
}

export function acModeLabel(acMode: number): string {
  return acMode === 2 ? "Export" : "Import/Idle";
}

export function planSignedPower(p: Plan): number {
  return p.acMode === 2 ? p.outputLimit : p.inputLimit > 0 ? -p.inputLimit : 0;
}

function updateRealDirection(ds: DeviceState, acMode: number, outputLimit: number, inputLimit: number): void {
  if (outputLimit === 0 && inputLimit === 0) return;
  ds.realDirection = acMode;
}

function enforceDirectionCooldown(plan: Plan, ds: DeviceState, cfg: AppConfig, log: (m: string) => void): Plan {
  if (cfg.regulation.directionChangeHoldCycles <= 0) return plan;
  if (plan.outputLimit === 0 && plan.inputLimit === 0) {
    ds.reversalHoldCount = 0;
    return plan;
  }
  if (ds.realDirection === null || ds.realDirection === plan.acMode) {
    ds.reversalHoldCount = 0;
    return plan;
  }
  ds.reversalHoldCount += 1;
  if (ds.reversalHoldCount > cfg.regulation.directionChangeHoldCycles) return plan;
  log(`Richtungswechsel blockiert (${ds.reversalHoldCount}/${cfg.regulation.directionChangeHoldCycles}), halte Standby`);
  return { acMode: 1, outputLimit: 0, inputLimit: 0, smartMode: 1 };
}

function resolveStandbySmartMode(plan: Plan, ds: DeviceState, params: DerivedParams, cfg: AppConfig, log: (m: string) => void): Plan {
  const standby = plan.outputLimit === 0 && plan.inputLimit === 0;
  if (!standby || !cfg.regulation.standbySmartModeZero) {
    ds.standbyHoldCount = 0;
    return plan;
  }
  ds.standbyHoldCount += 1;
  if (ds.standbyHoldCount >= params.standbyHoldCycles) {
    if (ds.standbyHoldCount === params.standbyHoldCycles) {
      log(`smartMode 0 freigegeben nach ${ds.standbyHoldCount} Standby-Zyklen`);
    }
    plan.smartMode = 0;
  }
  return plan;
}

// --------------------------------------------------------------------------
// Zyklus-Berechnung
// --------------------------------------------------------------------------

/**
 * Berechnet die Sollwerte (W je Gerät; + Entladen, − Laden) aus Netzsaldo und
 * Gerätezustand. Mutiert Glättung/Mode-State — wie im Original.
 * Rückgabe null = kein Gerät erreichbar (Zyklus überspringen).
 */
export function calculateTargets(
  cfg: AppConfig,
  params: DerivedParams,
  st: RegulatorState,
  log: (m: string) => void,
): number[] | null {
  const t = cfg.devices.length;
  let i = 0; // Ist-Summe (Leistung aller Geräte)
  let r = 0; // Ist-Summe nur reverse-Geräte (für Ladekorrektur)
  let n = 0; // erreichbare Geräte
  let s = false; // mindestens ein Gerät liefert nennenswert
  const seen = new Set<string>();

  for (let e = 0; e < t; e++) {
    const ds = st.devices[e];
    if (!ds.available) continue;
    const ip = cfg.devices[e].ip;
    // „Nur Anzeige" (participates:false): wird nicht geregelt, ihre Leistung gehört nicht in die Ist-Summe. Sonst zählt z. B. ein
    // Insel-Hub, der in einen anderen SF800 einspeist, doppelt (einmal am Hub, einmal im Ausgang des SF800) und das Regelsignal liegt zu hoch.
    if (cfg.devices[e].participates === false) {
      n++;
      continue;
    }
    if (!seen.has(ip)) {
      i += ds.zenPower;
      if (cfg.devices[e].reverse && ds.socLimit !== 1) r += ds.zenPower;
      if (ds.socLimit !== 1 && ds.zenPower > cfg.regulation.dischargeStopPower) s = true;
      seen.add(ip);
    }
    n++;
  }
  if (n === 0) {
    log("Kein Geraet erreichbar - Zyklus uebersprungen");
    return null;
  }

  // Entlade-Regelsignal (Export-Ziel)
  const l = Math.round(st.gridPower - cfg.regulation.setpoint + i);
  if (st.smoothedOutput === null) {
    st.smoothedOutput = l;
  } else {
    const dO = l - st.smoothedOutput;
    const fastO = cfg.regulation.jumpBothWays ? Math.abs(dO) > params.jumpThreshold : dO < -params.jumpThreshold;
    const f = fastO ? params.jumpFactor : cfg.regulation.dampingFactor;
    st.smoothedOutput = st.smoothedOutput + f * dO;
  }
  if (st.smoothedOutput < 0) st.smoothedOutput = 0;
  let o = Math.round(st.smoothedOutput);
  const fixed = cfg.regulation.dischargeFixed > 0;
  if (fixed) o = cfg.regulation.dischargeFixed;

  // Lade-Regelsignal (negativ = Laden)
  const u = Math.round(st.gridPower - cfg.regulation.setpoint + r);
  if (st.smoothedCharge === null) {
    st.smoothedCharge = u;
  } else {
    const dU = u - st.smoothedCharge;
    const fastU = cfg.regulation.jumpBothWays ? Math.abs(dU) > params.jumpThreshold : dU < -params.jumpThreshold;
    const f = fastU ? params.jumpFactor : cfg.regulation.dampingFactor;
    st.smoothedCharge = st.smoothedCharge + f * dU;
  }
  const d = Math.round(st.smoothedCharge);

  const anyReverse = cfg.devices.some((dc) => dc.reverse);
  let g = zeroOutputs(t);
  const p = new Array<boolean>(t).fill(false);

  if (anyReverse) {
    const chargeSurplus = r < 0;
    if (d < 0 && (chargeSurplus || ((!s || fixed) && d <= -cfg.regulation.reverseStartupPower))) {
      g = distributeCharge(cfg, params, st, d, log);
      for (let e = 0; e < t; e++) if (g[e] !== 0) p[e] = true;
    }
  }

  const m = i > 0;
  let h: number[];
  if (o >= 0 && (m || o >= cfg.regulation.dischargeStartupPower)) {
    h = distributeDischarge(cfg, params, st, o, p, log);
  } else {
    h = zeroOutputs(t);
  }
  h = applyBypassExcessCorrection(cfg, st, h, log);

  const C = zeroOutputs(t);
  for (let e = 0; e < t; e++) C[e] = g[e] !== 0 ? g[e] : h[e];

  log(
    `Netzsaldo: ${Math.round(st.gridPower)} W | Ist-Summe: ${i} W | Regelsignal: ${o}${fixed ? " W [FIX]" : " W"} | Ladekorrektur: ${d - o} W`,
  );

  // Sparmodus (adaptive Polling)
  if (cfg.regulation.idleSkip.enabled) {
    const within = isOutputWithinHysteresis(cfg, st, C);
    if (st.idleSkipActiveThisCycle) {
      if (!within) {
        log("Sparmodus aus (Hysterese/Richtung)");
        st.idleSkipRemaining = 0;
        st.idleUnchangedCount = 0;
      }
    } else if (within) {
      st.idleUnchangedCount += 1;
      if (st.idleUnchangedCount >= cfg.regulation.idleSkip.cyclesUnchanged) {
        st.idleSkipRemaining = params.idleSkipCycles;
        st.idleUnchangedCount = 0;
        log(`Sparmodus an: ${params.idleSkipCycles} Zyklen ohne Geraete-Poll`);
      }
    } else {
      st.idleUnchangedCount = 0;
    }
  }

  return C;
}

/**
 * Plant die Schreibvorgänge für einen Zyklus (Targets → Pläne).
 * Im dryRun wird nur geloggt und der Zustand wie bei einem Erfolg fortgeschrieben.
 * Rückgabe: wirklich zu schreibende Geräte (leer im dryRun).
 */
export function applyOutputs(
  cfg: AppConfig,
  params: DerivedParams,
  st: RegulatorState,
  targets: number[],
  log: (m: string) => void,
): DeviceWrite[] {
  const t = cfg.devices.length;
  const writes: DeviceWrite[] = [];
  for (let e = 0; e < t; e++) {
    const ds = st.devices[e];
    const dc = cfg.devices[e];
    if (dc.participates === false) {
      // Gerät nimmt nicht an der Steuerung teil: rein anzeigen, nichts schreiben
      // (auch keinen Standby) – Insel-Anlage in der Cloud bleibt unbehelligt.
      continue;
    }
    if (st.manualDischargeW?.[e]) {
      // Manuelles Entladen aktiv: Regelung pausiert für dieses Gerät.
      continue;
    }
    if (dc.dischargeAllowed === false && dc.reverse === false && dc.inputLimit > 0) {
      log(`  ${dc.label}: manuelles Laden aktiv (${dc.inputLimit} W) - Regelung fuer dieses Geraet pausiert`);
      continue;
    }
    const a = planWrite(targets[e]);
    let l = enforceDirectionCooldown(a, ds, cfg, log);
    l = resolveStandbySmartMode(l, ds, params, cfg, log);
    const o = planSignedPower(l);
    log(
      `  ${dc.label}: SOC ${ds.available ? ds.soc + "%" : "n/a"} | socL ${ds.socLimit} | gridR ${ds.gridReverse === null ? "n/a" : ds.gridReverse} | Ist ${ds.zenPower} W | Soll ${targets[e]} W | acMode ${l.acMode} (${acModeLabel(l.acMode)})${l !== a ? " [Cooldown haelt Standby]" : ""}${cfg.dryRun ? " [DRYRUN - wird nicht geschrieben]" : ""}`,
    );
    if (!ds.available) continue;
    if (
      ds.outputLimit !== null &&
      Math.abs(o - ds.outputLimit) < cfg.regulation.hysteresis &&
      ds.acMode === l.acMode &&
      ds.smartMode === l.smartMode
    ) {
      continue;
    }
    if (cfg.dryRun) {
      updateRealDirection(ds, l.acMode, ds.outputLimit ?? 0, l.inputLimit);
      ds.acMode = l.acMode;
      ds.outputLimit = o;
      ds.smartMode = l.smartMode;
      log(`  ${dc.label}: [DRYRUN] wuerde schreiben: ${o} W ${o >= 0 ? "(Export)" : "(Laden vom Netz)"}`);
      continue;
    }
    writes.push({ index: e, plan: l, signed: o });
  }
  return writes;
}

/** Nach erfolgreichem Write: Zustand nachziehen (wie im Original). */
export function markWriteSuccess(st: RegulatorState, index: number, plan: Plan): void {
  const ds = st.devices[index];
  const signed = planSignedPower(plan);
  updateRealDirection(ds, plan.acMode, plan.outputLimit, plan.inputLimit);
  ds.acMode = plan.acMode;
  ds.outputLimit = signed;
  ds.smartMode = plan.smartMode;
  // Der Richtungs-Cooldown-Zaehler wird bewusst NICHT hier zurueckgesetzt: im Original (Surfer v5.4.0)
  // setzt ihn nur enforceDirectionCooldown zurueck (Standby-Plan oder gleiche Richtung). Ein Reset nach dem
  // Standby-Write verlaengerte jeden Richtungswechsel um einen Zyklus.
}

// --------------------------------------------------------------------------
// gridReverse-Lock (dynamic): alle Geräte am Ladelimit → 2, wieder Platz → 1
// --------------------------------------------------------------------------

export function allDevicesAtChargeLimit(cfg: AppConfig, st: RegulatorState): boolean {
  let any = false;
  for (let t = 0; t < cfg.devices.length; t++) {
    const ds = st.devices[t];
    if (!ds.available) return false;
    any = true;
    if (ds.socLimit !== 1) return false;
  }
  return any;
}

export function anyDeviceClearlyBelowMax(cfg: AppConfig, st: RegulatorState): boolean {
  for (let e = 0; e < cfg.devices.length; e++) {
    const ds = st.devices[e];
    const dc = cfg.devices[e];
    if (ds.available && ds.soc < dc.maxSoc - cfg.regulation.chargeResetMargin) return true;
  }
  return false;
}

/**
 * Bestimmt, ob gridReverse geschrieben werden muss (nur Modus "dynamic").
 * Rückgabe: Wert (1|2) oder null.
 */
export function gridReverseUpdateTarget(cfg: AppConfig, st: RegulatorState, log: (m: string) => void): number | null {
  if (cfg.regulation.gridReverseMode !== "dynamic") return null;
  if (!st.allMaxedLogged) {
    if (allDevicesAtChargeLimit(cfg, st)) {
      st.allMaxedLogged = true;
      log("Alle Geraete am Ladelimit -> gridReverse 2");
      return 2;
    }
    return null;
  }
  if (anyDeviceClearlyBelowMax(cfg, st)) {
    st.allMaxedLogged = false;
    log("Wieder Platz unter maxSoc -> gridReverse 1");
    return 1;
  }
  return null;
}

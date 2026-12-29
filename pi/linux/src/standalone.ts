// Eigenständige Programme (Node SEA): Windows-EXE und macOS-Programm. Reine Erkennung ohne Abhängigkeiten
// (läuft auch gebündelt als CJS und in nodejs-mobile; kein `node:sea`, das es dort nicht gibt).
import { basename } from "node:path";

/** Windows: `zen-one-win-x64.exe` (nicht `node.exe`). */
export function isWinExe(): boolean {
  return process.platform === "win32" && process.execPath.toLowerCase().endsWith(".exe") && !/node\.exe$/i.test(process.execPath);
}

/** macOS: das Programm `zen-one` aus `zen-one-macos-<arch>.zip` (nicht der Node-Interpreter `node`). */
export function isMacApp(): boolean {
  return process.platform === "darwin" && !/^node(\d.*)?$/i.test(basename(process.execPath));
}

export function isStandalone(): boolean {
  return isWinExe() || isMacApp();
}

/** Name des Release-Assets für die laufende Plattform (Update-Knopf). */
export function releaseAssetName(): string {
  if (process.platform === "darwin") return `zen-one-macos-${process.arch === "arm64" ? "arm64" : "x64"}.zip`;
  return "zen-one-win-x64.exe";
}

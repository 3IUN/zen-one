// Eigenständige Programme: Windows-EXE (Node SEA) und macOS-Programm (Paket mit offiziellem node, zen-one.cjs und
// Startskript `zen-one`, das ZEN_ONE_MACAPP=1 setzt). Reine Erkennung ohne Abhängigkeiten
// (läuft auch gebündelt als CJS und in nodejs-mobile).

/** Windows: `zen-one-win-x64.exe` (nicht `node.exe`). */
export function isWinExe(): boolean {
  return process.platform === "win32" && process.execPath.toLowerCase().endsWith(".exe") && !/node\.exe$/i.test(process.execPath);
}

/** macOS: gestartet über das Startskript `zen-one` aus `zen-one-macos-<arch>.zip` (setzt ZEN_ONE_MACAPP=1). */
export function isMacApp(): boolean {
  return process.platform === "darwin" && process.env.ZEN_ONE_MACAPP === "1";
}

export function isStandalone(): boolean {
  return isWinExe() || isMacApp();
}

/** Name des Release-Assets für die laufende Plattform (Update-Knopf). */
export function releaseAssetName(): string {
  if (process.platform === "darwin") return `zen-one-macos-${process.arch === "arm64" ? "arm64" : "x64"}.zip`;
  return "zen-one-win-x64.exe";
}

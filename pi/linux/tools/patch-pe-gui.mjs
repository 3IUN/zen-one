#!/usr/bin/env node
// Setzt das PE-Subsystem einer Windows-exe auf GUI (2) -> beim Start erscheint kein Konsolenfenster.
// (Node-SEA-exe ist standardmaessig CONSOLE (3); Logs gehen in data/zen-one.log.)
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Aufruf: node tools/patch-pe-gui.mjs <exe>");
  process.exit(2);
}
const b = readFileSync(file);
if (b.length < 0x100 || b.toString("ascii", 0, 2) !== "MZ") throw new Error("keine MZ/PE-Datei");
const pe = b.readUInt32LE(0x3c);
if (b.toString("ascii", pe, pe + 4) !== "PE\0\0") throw new Error("PE-Signatur fehlt");
const opt = pe + 24;
const magic = b.readUInt16LE(opt);
if (magic !== 0x20b && magic !== 0x10b) throw new Error(`unbekanntes Optional-Header-Magic 0x${magic.toString(16)}`);
const subsysOff = opt + 68;
const before = b.readUInt16LE(subsysOff);
b.writeUInt16LE(2, subsysOff); // IMAGE_SUBSYSTEM_WINDOWS_GUI
writeFileSync(file, b);
console.log(`PE-Subsystem: ${before} -> 2 (GUI), Datei: ${file}`);

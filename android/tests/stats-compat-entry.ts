// Vergleichstest: gleiche Daten durch Stats (node:sqlite vs. sql.js-Adapter) -> JSON auf stdout
import { Stats } from "../../pi/linux/src/store/stats.ts";
import { rmSync } from "node:fs";
const f = process.argv[2];
try { rmSync(f); } catch {}
const s = new Stats(f);
const t0 = 1_798_300_000;
for (let i = 0; i < 400; i++) {
  s.add({ ts: t0 + i * 60, grid: (i * 7) % 90 - 20, pv: (i * 13) % 600, dis: (i * 5) % 300, chg: (i * 3) % 200, home: 150 + (i % 50), soc: 20 + (i % 70),
          setpoint: (i % 9) * 10, cycleMs: 100 + (i % 40), devDis: [i % 100, (i * 2) % 100], devChg: [i % 50, 0], devSoc: [30 + (i % 40), 50 + (i % 20)] } as never);
}
for (let i = 0; i < 20; i++) { s.addWrite(t0 + i * 600, "dev" + (i % 2)); }
s.addEvent(t0 + 100, "nicht_erreichbar", "dev0"); s.addEvent(t0 + 900, "watchdog");
const from = t0 - 100, to = t0 + 400 * 60 + 100;
const out = {
  query: s.query(from, to, 900), dev: s.queryDevice(from, to, 900, 1), devSoc: s.queryDevSoc(from, to, 900, 0),
  energy: s.energy(from, to), daily: s.daily(from, to), regel: s.regelguete(from, to), hourly: s.hourly(from, to),
  archive: s.archiveInfo(),
};
s.close();
console.log(JSON.stringify(out));

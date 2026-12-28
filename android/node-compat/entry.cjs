// Starter fuer nodejs-mobile: sql.js (asm.js, synchron nutzbar nach dem Init) laden, dann zen-one starten.
const initSqlJs = require("./sql-asm.js");
initSqlJs().then((SQL) => {
  globalThis.__SQLJS = SQL;
  require("./zen-one.cjs");
}).catch((e) => { console.error("sql.js init fehlgeschlagen:", e && e.message); process.exit(1); });

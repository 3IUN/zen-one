// Ersatz fuer "node:sqlite" (DatabaseSync) auf Basis von sql.js, nur fuer den Android-Build
// (nodejs-mobile = Node 18, dort gibt es node:sqlite nicht). Pi/Windows/ESP bleiben unveraendert.
// sql.js haelt die DB im Speicher; wir schreiben sie regelmaessig in die Datei zurueck.
// Voraussetzung: der Starter (entry.cjs) hat sql.js initialisiert und global.__SQLJS gesetzt.
import { readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";

const FLUSH_MS = 60_000;

function bindArgs(args) {
  if (args.length === 1 && args[0] !== null && typeof args[0] === "object" && !Array.isArray(args[0]) && !ArrayBuffer.isView(args[0])) {
    const o = {};
    for (const [k, v] of Object.entries(args[0])) o[(k[0] === "$" || k[0] === ":" || k[0] === "@") ? k : "$" + k] = v === undefined ? null : v;
    return o;
  }
  return args.map((v) => (v === undefined ? null : v));
}

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; }
  _run(args, fn) {
    const st = this.db._db.prepare(this.sql);
    try {
      const b = bindArgs(args);
      if (Array.isArray(b) ? b.length : Object.keys(b).length) st.bind(b);
      return fn(st);
    } finally { st.free(); }
  }
  run(...args) {
    this._run(args, (st) => { st.step(); });
    this.db._dirty = true;
    return { changes: this.db._db.getRowsModified(), lastInsertRowid: 0 };
  }
  get(...args) {
    return this._run(args, (st) => (st.step() ? st.getAsObject() : undefined));
  }
  all(...args) {
    return this._run(args, (st) => { const out = []; while (st.step()) out.push(st.getAsObject()); return out; });
  }
}

export class DatabaseSync {
  constructor(file) {
    const SQL = globalThis.__SQLJS;
    if (!SQL) throw new Error("sql.js nicht initialisiert (global.__SQLJS fehlt)");
    this._file = file;
    this._db = existsSync(file) ? new SQL.Database(new Uint8Array(readFileSync(file))) : new SQL.Database();
    this._dirty = true;
    this._timer = setInterval(() => this._flush(), FLUSH_MS);
    if (this._timer.unref) this._timer.unref();
    process.on("exit", () => this._flush());
  }
  exec(sql) {
    if (/^\s*PRAGMA\s+(journal_mode|synchronous|wal_checkpoint)/i.test(sql)) return; // im Speicher sinnlos
    this._db.exec(sql);
    this._dirty = true;
  }
  prepare(sql) { return new Statement(this, sql); }
  _flush() {
    if (!this._dirty || !this._db) return;
    try {
      const tmp = this._file + ".tmp";
      writeFileSync(tmp, Buffer.from(this._db.export()));
      renameSync(tmp, this._file);
      this._dirty = false;
    } catch { /* naechster Versuch beim naechsten Intervall */ }
  }
  close() {
    this._flush();
    clearInterval(this._timer);
    this._db.close();
    this._db = null;
  }
}

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import type { State } from "./types.js";
import { git, ensure } from "./project.js";

export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code !== "ESRCH";
  }
}
export class Store {
  db: DatabaseSync;
  constructor() {
    const dir = resolve(git("rev-parse", "--git-common-dir"), "rcore");
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(join(dir, "state.sqlite"));
    this.db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP,
        epic TEXT, phase TEXT, head TEXT, info TEXT);`);
  }
  get(k: string) {
    return this.db.prepare("SELECT v FROM meta WHERE k=?").get(k)?.v as
      | string
      | undefined;
  }
  put(k: string, v: string) {
    this.db.prepare("INSERT OR REPLACE INTO meta VALUES (?,?)").run(k, v);
  }
  acquire() {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const owner = Number(this.get("lock"));
      ensure(
        !owner || !alive(owner),
        "rcore уже работает. Используйте status или pause.",
      );
      this.put("lock", String(process.pid));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  state(): State | undefined {
    const row = this.get("state");
    if (!row) return;
    const s: State = JSON.parse(row);
    ensure(
      s.project === process.cwd(),
      "Состояние принадлежит рабочему дереву " + s.project,
    );
    return s;
  }
  save(s: State, info = "") {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.put("state", JSON.stringify(s));
      this.put("inflight", info.startsWith("start ") ? info : "");
      this.db
        .prepare("INSERT INTO events(epic,phase,head,info) VALUES(?,?,?,?)")
        .run(s.epic.id, s.phase, s.head, info);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  usage(s: State) {
    this.put("usage:" + s.epic.id, JSON.stringify(s.usage));
  }
  reports() {
    return this.db
      .prepare("SELECT k,v FROM meta WHERE k LIKE 'usage:%'")
      .all()
      .map((r) => ({ epic: String(r.k).slice(6), ...JSON.parse(String(r.v)) }));
  }
}

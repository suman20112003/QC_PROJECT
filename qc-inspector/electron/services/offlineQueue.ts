// Offline queue: results that could not reach the ERP are stored in SQLite and
// replayed in order when the ERP is back. Only the latest value per test is kept.
import Database from 'better-sqlite3';
import { join } from 'node:path';
import type { Method } from 'axios';
import type { QueueState } from '../../shared/types';
import type { QcApi } from './api';
import { logger } from './logger';

interface Row { id: number; dedupe_key: string; method: string; path: string; body: string | null; attempts: number }

export class OfflineQueue {
  private db: Database.Database;
  private online = true;
  private lastError: string | null = null;
  private flushing: Promise<QueueState> | null = null;
  private timer: NodeJS.Timeout | null = null;
  onChange: (s: QueueState) => void = () => {};

  constructor(dir: string, private api: QcApi) {
    this.db = new Database(join(dir, 'qc-queue.db'));
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS queue (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        dedupe_key  TEXT NOT NULL UNIQUE,      -- e.g. "result:<session_uuid>:CPU"
        method      TEXT NOT NULL,
        path        TEXT NOT NULL,
        body        TEXT,
        state       TEXT NOT NULL DEFAULT 'pending',   -- pending | failed (server refused it)
        attempts    INTEGER NOT NULL DEFAULT 0,
        last_error  TEXT,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );`);
    // v0.5: who queued it, so it syncs under that technician's login only.
    const cols = this.db.prepare(`PRAGMA table_info(queue)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === 'owner')) this.db.exec(`ALTER TABLE queue ADD COLUMN owner TEXT`);
  }

  state(): QueueState {
    const c = this.db.prepare(`SELECT
        SUM(CASE WHEN state='pending' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN state='failed'  THEN 1 ELSE 0 END) AS failed FROM queue`).get() as { pending: number | null; failed: number | null };
    return { pending: c.pending ?? 0, failed: c.failed ?? 0, online: this.online, lastError: this.lastError };
  }

  hasPendingFor(prefix: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM queue WHERE state='pending' AND dedupe_key LIKE ? LIMIT 1`).get(`${prefix}%`);
  }

  /** Add or replace (newest value wins, but it moves to the back to keep order). */
  enqueue(dedupeKey: string, method: Method, path: string, body: unknown) {
    const owner = this.api.currentUser?.username.toLowerCase() ?? null;
    this.db.prepare(`DELETE FROM queue WHERE dedupe_key = ?`).run(dedupeKey);
    this.db.prepare(`INSERT INTO queue (dedupe_key, method, path, body, owner) VALUES (?, ?, ?, ?, ?)`)
      .run(dedupeKey, method, path, body === undefined ? null : JSON.stringify(body), owner);
    logger.info(`[queue] queued ${dedupeKey}`);
    this.emit();
  }

  setOnline(online: boolean, error: string | null = null) {
    this.online = online;
    this.lastError = error;
    this.emit();
  }

  private emit() { this.onChange(this.state()); }

  /** Send queued items oldest first. Stops at the first network problem. */
  flush(): Promise<QueueState> {
    if (!this.flushing) {
      this.flushing = this.doFlush().finally(() => { this.flushing = null; });
    }
    return this.flushing;
  }

  private async doFlush(): Promise<QueueState> {
    if (!this.api.loggedIn) return this.state();
    const me = this.api.currentUser?.username.toLowerCase() ?? '';
    const rows = this.db.prepare(`SELECT id, dedupe_key, method, path, body, attempts FROM queue
      WHERE state='pending' AND (owner IS NULL OR owner = ?) ORDER BY id`).all(me) as Row[];
    for (const r of rows) {
      const res = await this.api.request(r.method as Method, r.path, r.body === null ? undefined : JSON.parse(r.body));
      if (res.ok) {
        this.db.prepare(`DELETE FROM queue WHERE id = ?`).run(r.id);
        logger.info(`[queue] synced ${r.dedupe_key}`);
        this.setOnline(true);
        continue;
      }
      if (res.offline || res.status === 401 || (res.status ?? 0) >= 500) {
        // Try again later; keep order.
        this.db.prepare(`UPDATE queue SET attempts = attempts + 1, last_error = ? WHERE id = ?`).run(res.error, r.id);
        this.setOnline(!res.offline, res.error);
        break;
      }
      // 4xx: the server will never accept this as-is. Park it so it doesn't block the rest.
      this.db.prepare(`UPDATE queue SET state='failed', attempts = attempts + 1, last_error = ? WHERE id = ?`).run(res.error, r.id);
      logger.error(`[queue] server refused ${r.dedupe_key}: ${res.error}`);
    }
    this.emit();
    return this.state();
  }

  /** Called before each auto-sync; main uses it to log in again after working offline. */
  beforeSync: () => Promise<void> = async () => {};

  startAutoSync(everyMs = 30000) {
    this.timer ??= setInterval(() => {
      if (this.state().pending === 0) return;
      void this.beforeSync().then(() => this.flush());
    }, everyMs);
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.db.close();
  }
}

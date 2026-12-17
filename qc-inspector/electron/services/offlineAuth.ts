// Offline login + cached test plans.
// After a successful ONLINE login we keep: a scrypt hash of the password (never the password),
// the user's role, the master lists and every category/type test plan. With no network the
// same username + password then works for OFFLINE_DAYS days.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Master, PlanItem, User } from '../../shared/types';
import { logger } from './logger';

export const OFFLINE_DAYS = 7;

interface CachedUser { user: User; salt: string; hash: string; savedAt: string; serverUrl: string }
interface CacheFile {
  version: 1;
  users: Record<string, CachedUser>;
  master: Master | null;
  plans: Record<string, PlanItem[]>;   // "LAPTOP|PURCHASE" → plan
}

const empty = (): CacheFile => ({ version: 1, users: {}, master: null, plans: {} });
const hashPw = (pw: string, salt: string) => scryptSync(pw, Buffer.from(salt, 'hex'), 32).toString('hex');
export const planKey = (category: string, qcType: string) => `${category}|${qcType}`;

export class OfflineAuth {
  private file: string;
  private data: CacheFile;

  constructor(dir: string) {
    this.file = join(dir, 'offline-cache.json');
    this.data = this.read();
  }

  private read(): CacheFile {
    if (!existsSync(this.file)) return empty();
    try {
      const d = JSON.parse(readFileSync(this.file, 'utf8')) as CacheFile;
      return d && d.version === 1 ? d : empty();
    } catch (e) {
      logger.warn('[offline] cache unreadable, starting fresh', (e as Error).message);
      return empty();
    }
  }

  private write() {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
    renameSync(tmp, this.file);
  }

  rememberLogin(username: string, password: string, user: User, serverUrl: string) {
    const salt = randomBytes(16).toString('hex');
    this.data.users[username.toLowerCase()] = { user, salt, hash: hashPw(password, salt), savedAt: new Date().toISOString(), serverUrl };
    this.write();
  }

  saveMaster(master: Master, plans: Record<string, PlanItem[]>) {
    this.data.master = master;
    this.data.plans = plans;
    this.write();
  }

  /** Check an offline login. Returns the user, or a message saying why not. */
  check(username: string, password: string, serverUrl: string): { ok: true; user: User } | { ok: false; error: string } {
    const c = this.data.users[username.toLowerCase()];
    const noInternet = 'No internet connection.';
    if (!c || c.serverUrl !== serverUrl) {
      return { ok: false, error: `${noInternet} Offline login works only after this user has logged in once with internet on this copy of the app.` };
    }
    const age = Date.now() - Date.parse(c.savedAt);
    if (!(age >= 0 && age < OFFLINE_DAYS * 864e5)) {
      return { ok: false, error: `${noInternet} Offline login has expired (${OFFLINE_DAYS} days). Log in once with internet to renew it.` };
    }
    const a = Buffer.from(hashPw(password, c.salt), 'hex');
    const b = Buffer.from(c.hash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, error: 'Wrong username or password' };
    if (!this.data.master) return { ok: false, error: `${noInternet} The test list has not been downloaded yet. Log in once with internet.` };
    return { ok: true, user: c.user };
  }

  forget(username: string) {
    if (this.data.users[username.toLowerCase()]) { delete this.data.users[username.toLowerCase()]; this.write(); }
  }

  get master(): Master | null { return this.data.master; }
  plan(category: string, qcType: string): PlanItem[] | null { return this.data.plans[planKey(category, qcType)] ?? null; }
}

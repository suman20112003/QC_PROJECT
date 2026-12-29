// HTTPS client for the ERP's QC API. The token lives only here, in the main process.
import axios, { AxiosError, type AxiosInstance, type Method } from 'axios';
import { z } from 'zod';
import type { Res, User } from '../../shared/types';
import { logger } from './logger';

const UserSchema = z.object({
  uid: z.coerce.number(),
  username: z.string(),
  name: z.string(),
  role: z.enum(['TECHNICIAN', 'SUPERVISOR', 'ADMIN', 'VENDOR']),
});
const LoginSchema = z.object({ ok: z.literal(true), token: z.string().min(20), expires_at: z.string(), user: UserSchema });

class QcApi {
  private http: AxiosInstance;
  private token: string | null = null;
  private user: User | null = null;
  onSessionExpired: () => void = () => {};

  constructor(baseURL: string, private appVersion: string) {
    this.http = this.makeClient(baseURL);
  }

  private makeClient(baseURL: string): AxiosInstance {
    return axios.create({
      baseURL,
      timeout: 20000,
      headers: { 'Content-Type': 'application/json', 'X-QC-App-Version': this.appVersion },
      validateStatus: () => true, // we map every status ourselves
    });
  }

  setBaseUrl(url: string) {
    this.http = this.makeClient(url);
    this.clearAuth();
  }

  get currentUser(): User | null { return this.user; }
  get loggedIn(): boolean { return this.token !== null; }
  /** Logged in from the offline cache: we know who it is, but have no server token yet. */
  get offlineMode(): boolean { return this.token === null && this.user !== null; }

  setOfflineUser(user: User) {
    this.token = null;
    this.user = { ...user, offline: true };
  }

  clearAuth() {
    this.token = null;
    this.user = null;
  }

  /** One request. Never throws: network problems come back as { ok:false, offline:true }. */
  async request<T = any>(method: Method, path: string, body?: unknown, auth = true): Promise<Res<T>> {
    if (auth && !this.token) {
      return this.offlineMode
        ? { ok: false, error: 'Working offline', offline: true }
        : { ok: false, error: 'Not logged in', status: 401 };
    }
    try {
      const res = await this.http.request({
        method,
        url: path,
        data: body === undefined ? undefined : JSON.stringify(body),
        // X-QC-Token too: Plesk/PHP-FPM strips Authorization on erp.getitrent.com.
        headers: auth ? { Authorization: `Bearer ${this.token}`, 'X-QC-Token': this.token! } : undefined,
      });
      const data = res.data;
      if (res.status >= 200 && res.status < 300 && data && typeof data === 'object' && data.ok === true) {
        return { ok: true, data: data as T };
      }
      if (res.status === 401 && auth) {
        this.clearAuth();
        this.onSessionExpired();
      }
      const error = data && typeof data === 'object' && typeof data.error === 'string'
        ? data.error
        : `Server answered ${res.status}`;
      // 502/503/504 = ERP temporarily down → treat like offline so results get queued.
      const offline = res.status === 502 || res.status === 503 || res.status === 504;
      return { ok: false, error, status: res.status, offline, details: data };
    } catch (e) {
      const err = e as AxiosError;
      logger.warn(`[api] ${method} ${path} failed: ${err.code ?? ''} ${err.message}`);
      return { ok: false, error: 'Cannot reach the ERP server', offline: true };
    }
  }

  async login(username: string, password: string, deviceName: string): Promise<Res<User>> {
    const res = await this.request('POST', '/auth/login', { username, password, device_name: deviceName, app_version: this.appVersion }, false);
    if (!res.ok) return res;
    const parsed = LoginSchema.safeParse(res.data);
    if (!parsed.success) {
      logger.error('[api] unexpected login response', parsed.error.message);
      return { ok: false, error: 'Unexpected answer from server' };
    }
    this.token = parsed.data.token;
    this.user = parsed.data.user;
    logger.info(`[api] logged in as ${this.user.username} (${this.user.role})`);
    return { ok: true, data: this.user };
  }

  /** QR login, step 1: a one-time code for the GIR One app to scan. */
  async qrNew(deviceName: string): Promise<Res<{ code: string; secret: string; ttl: number; qr_text: string }>> {
    const res = await this.request<{ code: string; secret: string; ttl: number; qr_text: string }>('POST', '/auth/qr/new', { device_name: deviceName, app_version: this.appVersion }, false);
    return res;
  }

  /** QR login, step 2 (polled): once approved on the phone, this logs the app in. */
  async qrStatus(code: string, secret: string, deviceName: string): Promise<Res<{ status: string; user?: User }>> {
    const res = await this.request<{ status: string }>('POST', '/auth/qr/status', { code, secret, device_name: deviceName, app_version: this.appVersion }, false);
    if (!res.ok) return res;
    if (res.data.status !== 'approved') return { ok: true, data: { status: res.data.status } };
    const parsed = LoginSchema.safeParse(res.data);
    if (!parsed.success) return { ok: false, error: 'Unexpected answer from server' };
    this.token = parsed.data.token;
    this.user = parsed.data.user;
    logger.info(`[api] logged in by QR as ${this.user.username} (${this.user.role})`);
    return { ok: true, data: { status: 'approved', user: this.user } };
  }

  /** First start of a VeriSquire-<key>.exe downloaded by QR: the key in the file name logs in once. */
  async claimDownload(key: string, deviceName: string): Promise<Res<User>> {
    const res = await this.request<unknown>('POST', '/auth/qr/claim', { key, device_name: deviceName, app_version: this.appVersion }, false);
    if (!res.ok) return res;
    const parsed = LoginSchema.safeParse(res.data);
    if (!parsed.success) return { ok: false, error: 'Unexpected answer from server' };
    this.token = parsed.data.token;
    this.user = parsed.data.user;
    logger.info(`[api] logged in by download key as ${this.user.username} (${this.user.role})`);
    return { ok: true, data: this.user };
  }

  async logout() {
    if (this.token) await this.request('POST', '/auth/logout');
    this.clearAuth();
  }
}

export type { QcApi };
export function createApi(baseURL: string, appVersion: string) {
  return new QcApi(baseURL, appVersion);
}

// The ONLY bridge between the UI and the system. Each function maps to one
// fixed IPC channel; the UI cannot send arbitrary channels or commands.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DiagProgress, DisplayInfo, QcBridge, PowerEvent, QueueState, UsbEvent, User } from '../shared/types';

const api: QcBridge = {
  appInfo: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setServerUrl: (url) => ipcRenderer.invoke('settings:setServerUrl', String(url)),

  login: (username, password) => ipcRenderer.invoke('auth:login', String(username), String(password)),
  qrLoginStart: () => ipcRenderer.invoke('auth:qrStart'),
  qrLoginPoll: () => ipcRenderer.invoke('auth:qrPoll'),
  autoLogin: () => ipcRenderer.invoke('auth:autoLogin'),
  logout: () => ipcRenderer.invoke('auth:logout'),
  removeInfo: () => ipcRenderer.invoke('app:removeInfo'),
  finishAndRemove: () => ipcRenderer.invoke('app:finishRemove'),
  currentUser: () => ipcRenderer.invoke('auth:current'),

  getMaster: () => ipcRenderer.invoke('master:get'),
  detectIdentity: () => ipcRenderer.invoke('machine:identity'),
  lookupAsset: (q) => ipcRenderer.invoke('asset:lookup', q),

  createSession: (input) => ipcRenderer.invoke('session:create', input),
  getSession: (ref) => ipcRenderer.invoke('session:get', String(ref)),
  saveResult: (uuid, parameter, input) => ipcRenderer.invoke('result:save', String(uuid), String(parameter), input),

  runHardwareScan: (uuid) => ipcRenderer.invoke('hardware:scan', String(uuid)),

  runDiagnostics: (uuid, codes) => ipcRenderer.invoke('diag:run', String(uuid), Array.isArray(codes) ? codes.map(String) : undefined),
  stopDiagnostics: () => ipcRenderer.invoke('diag:stop'),
  onDiagProgress: (cb) => {
    const h = (_e: IpcRendererEvent, p: DiagProgress) => cb(p);
    ipcRenderer.on('diag:progress', h);
    return () => { ipcRenderer.removeListener('diag:progress', h); };
  },

  watchUsb: (on) => ipcRenderer.invoke('usb:watch', on === true),
  onUsbEvent: (cb) => {
    const h = (_e: IpcRendererEvent, p: UsbEvent) => cb(p);
    ipcRenderer.on('usb:event', h);
    return () => { ipcRenderer.removeListener('usb:event', h); };
  },
  listDisplays: () => ipcRenderer.invoke('displays:list'),
  onDisplaysChanged: (cb) => {
    const h = (_e: IpcRendererEvent, p: DisplayInfo[]) => cb(p);
    ipcRenderer.on('displays:changed', h);
    return () => { ipcRenderer.removeListener('displays:changed', h); };
  },

  submitSession: (uuid, input) => ipcRenderer.invoke('session:submit', String(uuid), input),
  approveSession: (uuid, decision, remarks) => ipcRenderer.invoke('session:approve', String(uuid), String(decision), remarks === undefined ? undefined : String(remarks)),
  listSessions: (f) => ipcRenderer.invoke('sessions:list', f),

  openFingerprintSettings: () => ipcRenderer.invoke('open:fingerprintSettings'),
  brightnessTest: () => ipcRenderer.invoke('brightness:test'),
  fingerprintCheck: () => ipcRenderer.invoke('fingerprint:check'),
  brightnessWatch: () => ipcRenderer.invoke('brightness:watch'),
  onPowerEvent: (cb) => {
    const h = (_e: unknown, ev: PowerEvent) => cb(ev);
    ipcRenderer.on('power:event', h);
    return () => { ipcRenderer.removeListener('power:event', h); };
  },
  attachPhoto: (uuid, dataUrl, meta) => ipcRenderer.invoke('attach:photo', String(uuid), dataUrl, meta),
  attachFile: (uuid, meta) => ipcRenderer.invoke('attach:file', String(uuid), meta),
  reportPrint: (uuid) => ipcRenderer.invoke('report:print', String(uuid)),
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  setPrinters: (p) => ipcRenderer.invoke('settings:setPrinters', p),
  testPrint: (which) => ipcRenderer.invoke('printer:test', which),
  reportPdf: (uuid) => ipcRenderer.invoke('report:pdf', String(uuid)),
  printLabel: (uuid) => ipcRenderer.invoke('report:label', String(uuid)),
  exportExcel: (f) => ipcRenderer.invoke('export:excel', f),
  exportHistoryPdf: (f, title) => ipcRenderer.invoke('export:historyPdf', f, String(title)),
  openReportsFolder: () => ipcRenderer.invoke('reports:open'),
  exportLogs: () => ipcRenderer.invoke('logs:export'),

  testConnection: () => ipcRenderer.invoke('conn:test'),
  setSsdTestMb: (mb) => ipcRenderer.invoke('settings:setSsdTestMb', Number(mb)),

  queueState: () => ipcRenderer.invoke('queue:state'),
  syncNow: () => ipcRenderer.invoke('queue:sync'),
  onQueueChange: (cb) => {
    const h = (_e: IpcRendererEvent, s: QueueState) => cb(s);
    ipcRenderer.on('queue:changed', h);
    return () => { ipcRenderer.removeListener('queue:changed', h); };
  },
  onUserChange: (cb) => {
    const h = (_e: IpcRendererEvent, u: User) => cb(u);
    ipcRenderer.on('auth:changed', h);
    return () => { ipcRenderer.removeListener('auth:changed', h); };
  },
  onSessionExpired: (cb) => {
    const h = () => cb();
    ipcRenderer.on('auth:expired', h);
    return () => { ipcRenderer.removeListener('auth:expired', h); };
  },
};

contextBridge.exposeInMainWorld('qc', api);

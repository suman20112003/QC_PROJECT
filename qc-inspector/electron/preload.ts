// The ONLY bridge between the UI and the system. Each function maps to one
// fixed IPC channel; the UI cannot send arbitrary channels or commands.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DiagProgress, QcBridge, QueueState, User } from '../shared/types';

const api: QcBridge = {
  appInfo: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setServerUrl: (url) => ipcRenderer.invoke('settings:setServerUrl', String(url)),

  login: (username, password) => ipcRenderer.invoke('auth:login', String(username), String(password)),
  logout: () => ipcRenderer.invoke('auth:logout'),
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

  submitSession: (uuid, input) => ipcRenderer.invoke('session:submit', String(uuid), input),
  approveSession: (uuid, decision, remarks) => ipcRenderer.invoke('session:approve', String(uuid), String(decision), remarks === undefined ? undefined : String(remarks)),
  listSessions: (f) => ipcRenderer.invoke('sessions:list', f),

  openFingerprintSettings: () => ipcRenderer.invoke('open:fingerprintSettings'),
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

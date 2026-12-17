import type { QcBridge } from '../shared/types';

declare global {
  interface Window { qc: QcBridge }
}

/** The preload bridge. The UI has no other way to reach the system or network. */
export const qc: QcBridge = window.qc;

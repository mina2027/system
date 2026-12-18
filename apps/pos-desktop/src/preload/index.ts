import { contextBridge, ipcRenderer } from 'electron';
import type { PosBridge, PosIpcResult, PosMethod } from '../shared/types';

const bridge: PosBridge = {
  call: (method: PosMethod, payload?: unknown): Promise<PosIpcResult> =>
    ipcRenderer.invoke('pos:call', method, payload) as Promise<PosIpcResult>,
  onSyncEvent: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { type: string; data?: unknown }) => {
      callback(data);
    };
    ipcRenderer.on('pos:sync-event', listener);
    return () => {
      ipcRenderer.removeListener('pos:sync-event', listener);
    };
  },
};

contextBridge.exposeInMainWorld('pos', bridge);

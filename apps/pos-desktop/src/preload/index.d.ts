import type { PosBridge } from '../shared/types';

declare global {
  interface Window {
    pos: PosBridge;
  }
}

export {};

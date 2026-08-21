/// <reference types="vite/client" />

import type { LayersBridge } from '@shared/bridge'

declare global {
  interface Window {
    readonly layers: LayersBridge
  }
}

/** Wire vocabulary shared by the Host RPC and browser sidebar page. */

export const RPC_CHANNEL = '/dsh-playwright'
/** Loopback-only binary CDP screencast WebSocket endpoint. */
export const STREAM_PATH = '/dsh-playwright/stream'

/** Last successful click and the marker style selected by the model. */
export interface BrowserClickMarker {
  x: number
  y: number
  r: number
  g: number
  b: number
  size: number
}

export interface BrowserUseState {
  url: string
  title: string
  image: string
  width: number
  height: number
  revision: number
  pollIntervalMs: number
  lastClick?: BrowserClickMarker
}

/** Lightweight JSON message sent beside binary screencast frames. */
export interface BrowserStreamState {
  type: 'state'
  url: string
  title: string
  width: number
  height: number
  revision: number
  lastClick?: BrowserClickMarker
}

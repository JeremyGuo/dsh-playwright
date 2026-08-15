/** Loopback-only WebSocket bridge for binary Chrome CDP screencast frames. */

import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { WebSocket, WebSocketServer } from 'ws'
import type { BrowserUseService } from './browser-service.ts'
import { STREAM_PATH } from './shared.ts'

const MAX_BUFFERED_BYTES = 1024 * 1024

function loopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1'
}

/** Whether an upgrade request belongs to the loopback DSH page itself. */
export function trustedStreamRequest(req: IncomingMessage): boolean {
  const host = req.headers.host
  if (host === undefined) return false
  let hostUrl: URL
  try { hostUrl = new URL(`http://${host}`) } catch { return false }
  if (!loopbackHostname(hostUrl.hostname)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try { return new URL(origin).host === hostUrl.host } catch { return false }
}

function refuse(socket: Duplex, status: 400 | 403): void {
  socket.write(`HTTP/1.1 ${String(status)} ${status === 403 ? 'Forbidden' : 'Bad Request'}\r\nConnection: close\r\n\r\n`)
  socket.destroy()
}

/** Register the binary screencast upgrade endpoint. */
export function registerStreamRoute(ctx: Context, browser: BrowserUseService): void {
  const wss = new WebSocketServer({ noServer: true })
  wss.on('connection', (socket, req) => {
    const url = new URL(req.url ?? STREAM_PATH, 'http://dsh.internal')
    const sessionId = url.searchParams.get('sessionId')
    if (sessionId === null || sessionId === '') {
      socket.close(1008, 'sessionId is required')
      return
    }
    let dispose: (() => Promise<void>) | undefined
    let closed = false
    void browser.subscribeStream(sessionId, {
      state: (state) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(state))
      },
      frame: (jpeg) => {
        if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX_BUFFERED_BYTES) return
        socket.send(jpeg, { binary: true })
      },
      close: () => { if (socket.readyState === WebSocket.OPEN) socket.close(1012, 'browser restarted') },
    }).then(async (remove) => {
      if (closed) await remove()
      else dispose = remove
    }).catch((error: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.close(1011, error instanceof Error ? error.message.slice(0, 120) : 'stream failed')
    })
    socket.on('close', () => {
      closed = true
      void dispose?.()
    })
  })

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.registerUpgrade({
      path: STREAM_PATH,
      handler: (req, socket, head) => {
        if (!trustedStreamRequest(req)) {
          refuse(socket, 403)
          return
        }
        let url: URL
        try { url = new URL(req.url ?? '/', 'http://dsh.internal') } catch {
          refuse(socket, 400)
          return
        }
        if (url.pathname !== STREAM_PATH || url.searchParams.get('sessionId') === null) {
          refuse(socket, 400)
          return
        }
        wss.handleUpgrade(req, socket, head, client => wss.emit('connection', client, req))
      },
    })
    return async () => {
      disposeRoute()
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(resolve => wss.close(() => { resolve() }))
    }
  }, 'dsh-playwright: binary screencast WebSocket')
}

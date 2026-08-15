/** Host plugin: shared Playwright pages, model tools, and loopback browser RPC. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { RpcResult } from '@deepseek-ai/dsh-client-connection/client'
import z from '@deepseek-ai/schemastery'
import { BrowserUseService, type BrowserUseConfig } from './browser-service.ts'
import { RPC_CHANNEL } from './shared.ts'
import { registerBrowserTools } from './tools.ts'
import { registerStreamRoute } from './stream-route.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Session-scoped Playwright pages shared by model tools and the Web client. */
    browserUse: BrowserUseService
  }
}

export { RPC_CHANNEL } from './shared.ts'
export type { BrowserUseState } from './shared.ts'
export { BrowserUseService } from './browser-service.ts'

/** Cordis plugin name. */
export const name = 'dsh-playwright'
/** Host services required by tools and the private browser RPC channel. */
export const inject = ['tools', 'connection', 'attachments', 'llm', 'systemPrompt', 'webServer']

export interface Config {
  browserExecutablePath?: string
  viewportWidth?: number
  viewportHeight?: number
  navigationTimeoutMs?: number
  actionSettleMs?: number
  screencastQuality?: number
  maxSnapshotChars?: number
  maxSnapshotElements?: number
  allowPrivateHosts?: boolean
}

export const Config: z<Config> = z.object({
  browserExecutablePath: z.string(),
  viewportWidth: z.number().step(1).min(320).max(3840).default(1280),
  viewportHeight: z.number().step(1).min(240).max(2160).default(800),
  navigationTimeoutMs: z.number().step(1).min(1000).max(120_000).default(30_000),
  actionSettleMs: z.number().step(1).min(0).max(10_000).default(500),
  screencastQuality: z.number().step(1).min(30).max(90).default(60),
  maxSnapshotChars: z.number().step(1).min(1000).max(100_000).default(24_000),
  maxSnapshotElements: z.number().step(1).min(1).max(500).default(120),
  allowPrivateHosts: z.boolean().default(false),
})

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function badRequest(message: string): RpcResult<never> {
  return { ok: false, error: { code: 'bad-request', message, details: { issues: [] } } }
}

function internalError(error: unknown): RpcResult<never> {
  return { ok: false, error: { code: 'internal', message: error instanceof Error ? error.message : String(error), details: {} } }
}

function resolved(config: Config): BrowserUseConfig {
  return {
    ...config.browserExecutablePath === undefined ? {} : { browserExecutablePath: config.browserExecutablePath },
    viewportWidth: config.viewportWidth ?? 1280,
    viewportHeight: config.viewportHeight ?? 800,
    navigationTimeoutMs: config.navigationTimeoutMs ?? 30_000,
    actionSettleMs: config.actionSettleMs ?? 500,
    screencastQuality: config.screencastQuality ?? 60,
    maxSnapshotChars: config.maxSnapshotChars ?? 24_000,
    maxSnapshotElements: config.maxSnapshotElements ?? 120,
    allowPrivateHosts: config.allowPrivateHosts ?? false,
  }
}

/** Mount the browser service, model tools, and client RPC. */
export function apply(ctx: Context, config: Config): void {
  const options = resolved(config)
  const browser = new BrowserUseService(options)
  ctx.provide('browserUse', browser)
  ctx.effect(() => async () => browser.dispose(), 'dsh-playwright: close Playwright')
  registerBrowserTools(ctx, browser)
  registerStreamRoute(ctx, browser)
  ctx.systemPrompt.section({
    name: 'tool:browser-use',
    order: 108,
    text: `When operating the shared browser:
- Use browser_snapshot for ordinary DOM pages. Element ids are valid only for that snapshot; take a new snapshot after navigation or dynamic UI changes.
- Use browser_screenshot for visual layout, canvas, and games, then browser_click with x/y coordinates.
- browser_click defaults to a left click. Use button=right or middle when required. Drag with action=down, one or more action=move calls, then action=up using the same button.
- Use browser_keyboard for arbitrary keys and chords. For games, hold a key with action=down and always release it with action=up; use action=press for one-shot keys and action=type for text.
- After a click, call browser_screenshot with show_last_click=true when confirming the action location. Choose marker_r, marker_g, marker_b (0-255) and marker_size when contrast requires it.
- The sidebar and tools share one page; describe consequential actions before performing them.`,
  })

  ctx.connection.rpc.handle(RPC_CHANNEL, async (endpoint, payload, signal) => {
    const input = record(payload)
    if (input === undefined || typeof input.sessionId !== 'string' || input.sessionId === '') {
      return badRequest('sessionId must be a non-empty string')
    }
    const sessionId = input.sessionId
    try {
      if (endpoint === 'state') return { ok: true, value: await browser.state(sessionId) }
      if (endpoint === 'navigate') {
        if (typeof input.url !== 'string') return badRequest('url must be a string')
        await browser.navigate(sessionId, input.url, signal)
        return { ok: true, value: await browser.state(sessionId) }
      }
      if (endpoint === 'click') {
        if (typeof input.x !== 'number' || typeof input.y !== 'number') return badRequest('x and y must be numbers')
        await browser.clickPoint(sessionId, input.x, input.y, 'click', 'left', 1, signal)
        return { ok: true, value: await browser.state(sessionId) }
      }
      if (endpoint === 'reload') {
        await browser.reload(sessionId, signal)
        return { ok: true, value: await browser.state(sessionId) }
      }
      return badRequest(`unknown endpoint ${JSON.stringify(endpoint)}`)
    } catch (error) {
      return internalError(error)
    }
  }, { authority: 'loopback' })
}

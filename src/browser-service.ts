/** Playwright-backed per-session browser pages shared by tools and the Web client. */

import { existsSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import {
  chromium, type Browser, type BrowserContext, type CDPSession, type Locator, type Page,
} from 'playwright-core'
import { PNG } from 'pngjs'
import type { BrowserClickMarker, BrowserStreamState, BrowserUseState } from './shared.ts'

/** Pointer actions exposed by browser_click. */
export type BrowserPointerAction = 'click' | 'down' | 'move' | 'up'
/** Pointer buttons accepted by Playwright. */
export type BrowserPointerButton = 'left' | 'right' | 'middle'
/** Keyboard actions exposed by browser_keyboard. */
export type BrowserKeyboardAction = 'type' | 'press' | 'down' | 'up'

/** Resolved runtime configuration for the browser service. */
export interface BrowserUseConfig {
  browserExecutablePath?: string
  viewportWidth: number
  viewportHeight: number
  navigationTimeoutMs: number
  actionSettleMs: number
  screencastQuality: number
  maxSnapshotChars: number
  maxSnapshotElements: number
  allowPrivateHosts: boolean
}

interface SessionPage {
  context: BrowserContext
  page: Page
  revision: number
}

/** One browser-client subscription to the session's CDP screencast. */
export interface BrowserStreamSubscriber {
  state(state: BrowserStreamState): void
  frame(jpeg: Uint8Array): void
  close(): void
}

interface BrowserStream {
  cdp: CDPSession
  page: Page
  subscribers: Set<BrowserStreamSubscriber>
  stop(): Promise<void>
}

/** Visual marker options selected by one screenshot call. */
export interface ScreenshotMarkerOptions {
  show: boolean
  r: number
  g: number
  b: number
  size: number
}

const DEFAULT_MARKER = { r: 255, g: 48, b: 48, size: 28 } as const

/** Composite a click marker onto PNG bytes without touching the browsed document. */
export async function composeClickMarker(
  png: Uint8Array,
  marker: BrowserClickMarker,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const image = PNG.sync.read(Buffer.from(png))
  if (image.width !== width || image.height !== height) {
    throw new Error(`screenshot dimensions ${String(image.width)}x${String(image.height)} do not match viewport ${String(width)}x${String(height)}`)
  }
  const left = Math.max(0, Math.floor(marker.x - marker.size / 2))
  const top = Math.max(0, Math.floor(marker.y - marker.size / 2))
  const right = Math.min(width - 1, Math.ceil(marker.x + marker.size / 2))
  const bottom = Math.min(height - 1, Math.ceil(marker.y + marker.size / 2))
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const at = (y * width + x) * 4
      const border = x < left + 3 || x > right - 3 || y < top + 3 || y > bottom - 3
      const alpha = border ? 1 : 0.18
      image.data[at] = Math.round(image.data[at]! * (1 - alpha) + marker.r * alpha)
      image.data[at + 1] = Math.round(image.data[at + 1]! * (1 - alpha) + marker.g * alpha)
      image.data[at + 2] = Math.round(image.data[at + 2]! * (1 - alpha) + marker.b * alpha)
      image.data[at + 3] = 255
    }
  }
  return new Uint8Array(PNG.sync.write(image))
}

const EXECUTABLE_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

/** Normalize a user/model URL into one browser-navigation target. */
export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') throw new Error('url must be a non-empty string')
  const withScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`browser navigation only accepts http(s), got ${parsed.protocol}`)
  }
  return parsed.href
}

/** Whether one resolved IP belongs to a loopback, link-local, or private range. */
export function isPrivateAddress(address: string): boolean {
  if (address === '::1' || address === '::') return true
  const lower = address.toLowerCase()
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8')
    || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)?.[1]
  const ipv4 = mapped ?? (isIP(address) === 4 ? address : undefined)
  if (ipv4 === undefined) return false
  const parts = ipv4.split('.').map(Number)
  const [a, b] = parts
  if (a === undefined || b === undefined) return true
  return a === 10 || a === 127 || a === 0
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
}

/** Whether Playwright reports that the underlying page/context/browser disappeared. */
export function isTargetClosedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return /target page, context or browser has been closed|browser has been closed|target closed/i.test(error.message)
}

/** Browser-page projection used by semantic snapshots and unit tests. */
export function collectPageSnapshot(options: { maxChars: number; maxElements: number }): {
  url: string
  title: string
  text: string
  elements: string[]
} {
  for (const element of document.querySelectorAll<HTMLElement>('[data-dsh-browser-use-id]')) {
    delete element.dataset.dshBrowserUseId
  }
  const interactive = Array.from(document.querySelectorAll<HTMLElement>(
    'a[href],button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"]',
  )).filter((element) => {
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
  }).slice(0, options.maxElements)
  const elements = interactive.map((element, index) => {
    const id = `e${String(index + 1)}`
    element.dataset.dshBrowserUseId = id
    const input = element as HTMLInputElement
    const visibleText = (element.innerText ?? element.textContent ?? '').trim()
    const name = element.getAttribute('aria-label')
      ?? element.getAttribute('title')
      ?? (visibleText !== '' ? visibleText : input.placeholder || input.value || element.getAttribute('name') || '')
    return `${id} <${element.tagName.toLowerCase()}> ${name.trim().replace(/\s+/g, ' ').slice(0, 160)}`
  })
  return {
    url: location.href,
    title: document.title,
    text: (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, options.maxChars),
    elements,
  }
}

function resolveExecutable(configured: string | undefined): string {
  if (configured !== undefined) {
    if (!existsSync(configured)) throw new Error(`browser executable does not exist: ${configured}`)
    return configured
  }
  const found = EXECUTABLE_CANDIDATES.find(existsSync)
  if (found === undefined) {
    throw new Error('no Chrome/Chromium executable found; set browserExecutablePath in cordis.patch.yml')
  }
  return found
}

/** Owns one isolated Playwright page per DSH session and serializes operations per page. */
export class BrowserUseService {
  private browser: Browser | undefined
  private readonly pages = new Map<string, SessionPage>()
  private readonly lastUrls = new Map<string, string>()
  private readonly lastClicks = new Map<string, BrowserClickMarker>()
  private readonly streams = new Map<string, BrowserStream>()
  private readonly tails = new Map<string, Promise<void>>()
  private disposed = false

  /** @param config - validated browser runtime configuration. */
  constructor(private readonly config: BrowserUseConfig) {}

  /** Navigate the session page and return its semantic snapshot. */
  navigate(sessionId: string, rawUrl: string, signal?: AbortSignal): Promise<string> {
    return this.run(sessionId, async (entry) => {
      const url = normalizeUrl(rawUrl)
      await this.assertAllowedUrl(url)
      await entry.page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: this.config.navigationTimeoutMs,
      })
      await this.settle(entry.page, signal)
      return this.snapshotPage(entry.page)
    })
  }

  /** Return current URL, readable body text, and stable ids for interactive elements. */
  snapshot(sessionId: string): Promise<string> {
    return this.run(sessionId, entry => this.snapshotPage(entry.page))
  }

  /** Click an element id from the latest semantic snapshot. */
  clickElement(
    sessionId: string,
    elementId: string,
    action: BrowserPointerAction = 'click',
    button: BrowserPointerButton = 'left',
    steps = 1,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!/^e\d+$/.test(elementId)) throw new Error('element_id must come from browser_snapshot (for example e3)')
    return this.run(sessionId, async (entry) => {
      const locator = await this.visibleElement(entry.page, elementId)
      await locator.scrollIntoViewIfNeeded({ timeout: Math.min(this.config.navigationTimeoutMs, 5000) })
      const box = await locator.boundingBox()
      if (box === null) throw new Error(`element ${elementId} is no longer visible; call browser_snapshot and use a current element id`)
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      if (action === 'click') {
        await locator.click({ button, timeout: Math.min(this.config.navigationTimeoutMs, 5000) })
        this.recordClick(sessionId, x, y)
      } else {
        await this.performPointer(entry.page, action, x, y, button, steps)
        if (action === 'up') this.recordClick(sessionId, x, y)
      }
      await this.settle(entry.page, signal)
      return this.snapshotPage(entry.page)
    })
  }

  /** Perform one pointer action at viewport coordinates. */
  clickPoint(
    sessionId: string,
    x: number,
    y: number,
    action: BrowserPointerAction = 'click',
    button: BrowserPointerButton = 'left',
    steps = 1,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!Number.isFinite(x) || !Number.isFinite(y)
      || x < 0 || y < 0 || x > this.config.viewportWidth || y > this.config.viewportHeight) {
      return Promise.reject(new Error('click coordinates must be inside the configured browser viewport'))
    }
    return this.run(sessionId, async (entry) => {
      await this.performPointer(entry.page, action, x, y, button, steps)
      if (action === 'click' || action === 'up') this.recordClick(sessionId, x, y)
      await this.settle(entry.page, signal)
    })
  }

  /** Fill an input-like element and optionally submit with Enter. */
  type(sessionId: string, elementId: string, text: string, submit: boolean, signal?: AbortSignal): Promise<string> {
    if (!/^e\d+$/.test(elementId)) throw new Error('element_id must come from browser_snapshot (for example e3)')
    return this.run(sessionId, async (entry) => {
      const locator = await this.visibleElement(entry.page, elementId)
      const timeout = Math.min(this.config.navigationTimeoutMs, 5000)
      await locator.fill(text, { timeout })
      if (submit) await locator.press('Enter', { timeout })
      await this.settle(entry.page, signal)
      return this.snapshotPage(entry.page)
    })
  }

  /** Simulate keyboard input against the current focus or one visible snapshot element. */
  keyboard(
    sessionId: string,
    action: BrowserKeyboardAction,
    value: string,
    elementId: string | undefined,
    delayMs: number,
    signal?: AbortSignal,
  ): Promise<string> {
    if (value === '') return Promise.reject(new Error('keyboard value must be non-empty'))
    if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 1000) {
      return Promise.reject(new Error('delay_ms must be an integer from 0 to 1000'))
    }
    return this.run(sessionId, async (entry) => {
      if (elementId !== undefined) {
        if (!/^e\d+$/.test(elementId)) throw new Error('element_id must come from browser_snapshot (for example e3)')
        const locator = await this.visibleElement(entry.page, elementId)
        await locator.focus({ timeout: Math.min(this.config.navigationTimeoutMs, 5000) })
      }
      if (action === 'type') await entry.page.keyboard.type(value, { delay: delayMs })
      else if (action === 'press') await entry.page.keyboard.press(value, { delay: delayMs })
      else if (action === 'down') await entry.page.keyboard.down(value)
      else await entry.page.keyboard.up(value)
      await this.settle(entry.page, signal)
      return this.snapshotPage(entry.page)
    })
  }

  /** Reload the current page. */
  reload(sessionId: string, signal?: AbortSignal): Promise<void> {
    return this.run(sessionId, async (entry) => {
      await entry.page.reload({ waitUntil: 'domcontentloaded', timeout: this.config.navigationTimeoutMs })
      await this.settle(entry.page, signal)
    })
  }

  /** Capture a lossless PNG for a vision-model tool result. */
  screenshot(sessionId: string, marker: ScreenshotMarkerOptions): Promise<Uint8Array> {
    return this.run(sessionId, async (entry) => {
      const png = new Uint8Array(await entry.page.screenshot({ type: 'png' }))
      const click = this.lastClicks.get(sessionId)
      if (!marker.show || click === undefined) return png
      const selected = { ...click, r: marker.r, g: marker.g, b: marker.b, size: marker.size }
      this.lastClicks.set(sessionId, selected)
      void this.publishStreamState(sessionId)
      return composeClickMarker(png, selected, this.config.viewportWidth, this.config.viewportHeight)
    })
  }

  /** Capture the JPEG state displayed by the sidebar. */
  state(sessionId: string): Promise<BrowserUseState> {
    return this.run(sessionId, async (entry) => ({
      url: entry.page.url() === 'about:blank' ? '' : entry.page.url(),
      title: await entry.page.title(),
      image: `data:image/jpeg;base64,${(await entry.page.screenshot({ type: 'jpeg', quality: this.config.screencastQuality })).toString('base64')}`,
      width: this.config.viewportWidth,
      height: this.config.viewportHeight,
      revision: entry.revision,
      pollIntervalMs: 0,
      ...this.lastClicks.get(sessionId) === undefined ? {} : { lastClick: this.lastClicks.get(sessionId) },
    }))
  }

  /** Subscribe to Chrome's repaint-driven binary screencast for one DSH session. */
  async subscribeStream(sessionId: string, subscriber: BrowserStreamSubscriber): Promise<() => Promise<void>> {
    const stream = await this.run(sessionId, async (entry) => {
      let active = this.streams.get(sessionId)
      if (active === undefined || active.page !== entry.page) {
        await active?.stop()
        active = await this.startStream(sessionId, entry)
        this.streams.set(sessionId, active)
      }
      active.subscribers.add(subscriber)
      subscriber.state(await this.streamState(sessionId, entry))
      subscriber.frame(new Uint8Array(await entry.page.screenshot({
        type: 'jpeg', quality: this.config.screencastQuality,
      })))
      return active
    })
    return async () => {
      stream.subscribers.delete(subscriber)
      if (stream.subscribers.size > 0 || this.streams.get(sessionId) !== stream) return
      this.streams.delete(sessionId)
      await stream.stop()
    }
  }

  /** Close every page and the shared browser process after queued work drains. */
  async dispose(): Promise<void> {
    this.disposed = true
    await Promise.allSettled(this.tails.values())
    this.pages.clear()
    this.lastUrls.clear()
    this.lastClicks.clear()
    const streams = [...this.streams.values()]
    this.streams.clear()
    await Promise.allSettled(streams.map(stream => stream.stop()))
    const browser = this.browser
    this.browser = undefined
    await browser?.close()
  }

  private async launch(): Promise<Browser> {
    if (this.disposed) throw new Error('browser service is disposed')
    if (this.browser?.isConnected()) return this.browser
    this.invalidateBrowser(this.browser)
    const browser = await chromium.launch({
      headless: true,
      executablePath: resolveExecutable(this.config.browserExecutablePath),
    })
    browser.on('disconnected', () => { this.invalidateBrowser(browser) })
    this.browser = browser
    return browser
  }

  private async page(sessionId: string, mayRetry = true): Promise<SessionPage> {
    const existing = this.pages.get(sessionId)
    if (existing !== undefined && this.browser?.isConnected() && !existing.page.isClosed()) return existing
    if (existing !== undefined) {
      this.pages.delete(sessionId)
      await existing.context.close().catch(() => {})
    }
    try {
      return await this.createPage(sessionId)
    } catch (error) {
      if (!mayRetry || !isTargetClosedError(error)) throw error
      this.invalidateBrowser(this.browser)
      return this.page(sessionId, false)
    }
  }

  private async createPage(sessionId: string): Promise<SessionPage> {
    const browser = await this.launch()
    const context = await this.newContext(browser)
    const page = await context.newPage()
    page.setDefaultTimeout(this.config.navigationTimeoutMs)
    const entry: SessionPage = { context, page, revision: 0 }
    const changed = (): void => { entry.revision += 1 }
    page.on('domcontentloaded', changed)
    page.on('load', changed)
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return
      changed()
      const url = page.url()
      if (url !== 'about:blank') this.lastUrls.set(sessionId, url)
    })
    this.pages.set(sessionId, entry)
    const restore = this.lastUrls.get(sessionId)
    if (restore !== undefined) {
      try {
        await page.goto(restore, {
          waitUntil: 'domcontentloaded',
          timeout: this.config.navigationTimeoutMs,
        })
      } catch (error) {
        if (!isTargetClosedError(error)) throw error
        this.pages.delete(sessionId)
        await context.close().catch(() => {})
        throw error
      }
    }
    return entry
  }

  private newContext(browser: Browser): Promise<BrowserContext> {
    return browser.newContext({
      viewport: { width: this.config.viewportWidth, height: this.config.viewportHeight },
      acceptDownloads: false,
    }).then(async (context) => {
      await context.route('**/*', async (route) => {
        try {
          await this.assertAllowedUrl(route.request().url())
          await route.continue()
        } catch {
          await route.abort('blockedbyclient')
        }
      })
      return context
    })
  }

  private invalidateBrowser(browser: Browser | undefined): void {
    if (browser === undefined || this.browser !== browser) return
    this.browser = undefined
    this.pages.clear()
    for (const stream of this.streams.values()) {
      for (const subscriber of stream.subscribers) subscriber.close()
    }
    this.streams.clear()
  }

  private run<T>(sessionId: string, operation: (entry: SessionPage) => Promise<T>): Promise<T> {
    if (sessionId.trim() === '') return Promise.reject(new Error('sessionId must be a non-empty string'))
    const prior = this.tails.get(sessionId) ?? Promise.resolve()
    const task = prior.then(async () => {
      if (this.disposed) throw new Error('browser service is disposed')
      const entry = await this.page(sessionId)
      const value = await operation(entry)
      entry.revision += 1
      return value
    })
    this.tails.set(sessionId, task.then(() => undefined, () => undefined))
    return task
  }

  private async settle(page: Page, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason
    await page.waitForTimeout(this.config.actionSettleMs)
    if (signal?.aborted) throw signal.reason
  }

  private assertAllowedUrl(rawUrl: string): Promise<void> {
    if (this.config.allowPrivateHosts) return Promise.resolve()
    let url: URL
    try {
      url = new URL(rawUrl)
    } catch {
      return Promise.resolve()
    }
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return Promise.resolve()
    const host = url.hostname.toLowerCase()
    return (async () => {
      if (host === 'localhost' || host.endsWith('.localhost')) {
        throw new Error(`private browser target is blocked: ${host}`)
      }
      const addresses = isIP(host) === 0
        ? (await lookup(host, { all: true })).map(entry => entry.address)
        : [host]
      if (addresses.some(isPrivateAddress)) throw new Error(`private browser target is blocked: ${host}`)
    })()
  }

  private async snapshotPage(page: Page): Promise<string> {
    const snapshot = await page.evaluate(collectPageSnapshot, {
      maxChars: this.config.maxSnapshotChars,
      maxElements: this.config.maxSnapshotElements,
    })
    return `URL: ${snapshot.url}\nTitle: ${snapshot.title}\n\nInteractive elements:\n${snapshot.elements.join('\n') || '(none)'}\n\nPage text:\n${snapshot.text}`
  }

  private async visibleElement(page: Page, elementId: string): Promise<Locator> {
    const matches = await page.locator(`[data-dsh-browser-use-id="${elementId}"]`).all()
    for (const match of matches) {
      if (await match.isVisible()) return match
    }
    throw new Error(`element ${elementId} is no longer visible; call browser_snapshot and use a current element id`)
  }

  private recordClick(sessionId: string, x: number, y: number): void {
    const previous = this.lastClicks.get(sessionId)
    this.lastClicks.set(sessionId, {
      x,
      y,
      r: previous?.r ?? DEFAULT_MARKER.r,
      g: previous?.g ?? DEFAULT_MARKER.g,
      b: previous?.b ?? DEFAULT_MARKER.b,
      size: previous?.size ?? DEFAULT_MARKER.size,
    })
    void this.publishStreamState(sessionId)
  }

  private async performPointer(
    page: Page,
    action: BrowserPointerAction,
    x: number,
    y: number,
    button: BrowserPointerButton,
    steps: number,
  ): Promise<void> {
    if (!Number.isInteger(steps) || steps < 1 || steps > 100) {
      throw new Error('steps must be an integer from 1 to 100')
    }
    if (action === 'move') {
      await page.mouse.move(x, y, { steps })
      return
    }
    if (action === 'click') {
      await page.mouse.click(x, y, { button })
      return
    }
    await page.mouse.move(x, y, { steps })
    if (action === 'down') await page.mouse.down({ button })
    else await page.mouse.up({ button })
  }

  private async startStream(sessionId: string, entry: SessionPage): Promise<BrowserStream> {
    const cdp = await entry.context.newCDPSession(entry.page)
    const subscribers = new Set<BrowserStreamSubscriber>()
    let stopped = false
    const stop = async (): Promise<void> => {
      if (stopped) return
      stopped = true
      await cdp.send('Page.stopScreencast').catch(() => {})
      await cdp.detach().catch(() => {})
    }
    cdp.on('Page.screencastFrame', (event: { data: string; sessionId: number }) => {
      const jpeg = new Uint8Array(Buffer.from(event.data, 'base64'))
      for (const subscriber of subscribers) subscriber.frame(jpeg)
      void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => {})
    })
    const publish = (): void => { void this.publishStreamState(sessionId) }
    entry.page.on('framenavigated', publish)
    entry.page.on('load', publish)
    entry.page.on('close', () => {
      for (const subscriber of subscribers) subscriber.close()
      subscribers.clear()
    })
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: this.config.screencastQuality,
      maxWidth: this.config.viewportWidth,
      maxHeight: this.config.viewportHeight,
      everyNthFrame: 1,
    })
    return { cdp, page: entry.page, subscribers, stop }
  }

  private async publishStreamState(sessionId: string): Promise<void> {
    const stream = this.streams.get(sessionId)
    const entry = this.pages.get(sessionId)
    if (stream === undefined || entry === undefined) return
    const state = await this.streamState(sessionId, entry)
    for (const subscriber of stream.subscribers) subscriber.state(state)
  }

  private async streamState(sessionId: string, entry: SessionPage): Promise<BrowserStreamState> {
    return {
      type: 'state',
      url: entry.page.url() === 'about:blank' ? '' : entry.page.url(),
      title: await entry.page.title(),
      width: this.config.viewportWidth,
      height: this.config.viewportHeight,
      revision: entry.revision,
      ...this.lastClicks.get(sessionId) === undefined ? {} : { lastClick: this.lastClicks.get(sessionId) },
    }
  }
}

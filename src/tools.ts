/** Model-facing browser tools over the session's shared Playwright page. */

import type { Context } from '@deepseek-ai/cordis'
import { AttachmentId, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {
  BrowserKeyboardAction, BrowserPointerAction, BrowserPointerButton, BrowserUseService,
} from './browser-service.ts'

function sessionId(exec: ToolExecution): string {
  const agent = exec.agent
  if (agent === undefined) throw new Error('browser tools require an initiating agent')
  return String(agent.session.id)
}

async function assertImageCapableRoute(ctx: Context, exec: ToolExecution): Promise<void> {
  const agent = exec.agent
  const routed = agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? agent?.options.provider
  const model = routed?.model ?? agent?.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new Error('the current model route could not be resolved for a browser screenshot')
  }
  const active = await llm.resolveModelInfo(provider, model, exec.signal)
  if (active.inputModalities === undefined || !active.inputModalities.includes('image')) {
    throw new Error(`model "${model}" does not declare image input; switch to an image-capable model`)
  }
}

interface ScreenshotValue {
  url: string
  image: {
    attachmentId: string
    mediaType: 'image/png'
    bytes: number
    width: number
    height: number
    name: string
  }
}

function imageRef(value: ScreenshotValue): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId(value.image.attachmentId),
    mediaType: value.image.mediaType,
    bytes: value.image.bytes,
    width: value.image.width,
    height: value.image.height,
    name: value.image.name,
  }
}

function screenshotContent(value: ScreenshotValue): ContentBlock[] {
  return [
    { type: 'text', text: `Browser screenshot of ${value.url || 'about:blank'} (${String(value.image.width)}x${String(value.image.height)})` },
    { type: 'image', attachment: imageRef(value) },
  ]
}

function boundedInteger(name: string, value: number | undefined, fallback: number, min: number, max: number): number {
  const resolved = value ?? fallback
  if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
    throw new Error(`${name} must be an integer from ${String(min)} to ${String(max)}`)
  }
  return resolved
}

/** Register the browser automation tool family. */
export function registerBrowserTools(ctx: Context, browser: BrowserUseService): void {
  ctx.tools.register(defineTool({
    name: 'browser_navigate',
    description: 'Open an http(s) URL in the browser page shared with the user-facing Browser Use sidebar, then return readable text and interactive element ids.',
    parameters: {
      url: { type: 'string', required: true, description: 'Absolute URL, or a hostname that should use https.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: (args, exec) => browser.navigate(sessionId(exec), args.url, exec.signal),
    presentCall: args => ({ card: 'generic', title: `Navigate browser to ${args.url}`, kind: 'read' }),
  }))

  ctx.tools.register(defineTool({
    name: 'browser_snapshot',
    description: 'Read the current shared browser page as text plus stable interactive element ids. Call this before browser_click or browser_type and refresh it after navigation.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: (_args, exec) => browser.snapshot(sessionId(exec)),
    presentCall: () => ({ card: 'generic', title: 'Read browser page', kind: 'read' }),
  }))

  ctx.tools.register(defineTool({
    name: 'browser_click',
    description: 'Control the shared page pointer by visible element_id or viewport x/y coordinates. action supports click, down, move, and up; button supports left, right, and middle. Defaults to a left click. Drag with down, one or more move calls, then up using the same button. If an element id becomes stale, take a new snapshot.',
    parameters: {
      element_id: { type: 'string', description: 'Visible element id from browser_snapshot, such as e4.' },
      x: { type: 'number', description: 'Viewport x coordinate from browser_screenshot.' },
      y: { type: 'number', description: 'Viewport y coordinate from browser_screenshot.' },
      action: { type: 'string', enum: ['click', 'down', 'move', 'up'], description: 'Pointer action. Default click.' },
      button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button for click/down/up. Default left.' },
      steps: { type: 'integer', description: 'Movement interpolation steps from 1 to 100. Default 1.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const hasElement = args.element_id !== undefined
      const hasPoint = args.x !== undefined || args.y !== undefined
      if (hasElement === hasPoint) {
        throw new Error('browser_click requires exactly one mode: element_id, or both x and y')
      }
      const id = sessionId(exec)
      const action = (args.action ?? 'click') as BrowserPointerAction
      const button = (args.button ?? 'left') as BrowserPointerButton
      const steps = args.steps ?? 1
      if (!Number.isInteger(steps) || steps < 1 || steps > 100) throw new Error('steps must be an integer from 1 to 100')
      if (action === 'move' && args.button !== undefined) {
        throw new Error('browser_click action=move does not take button; hold state comes from a previous down action')
      }
      if (args.element_id !== undefined) {
        return browser.clickElement(id, args.element_id, action, button, steps, exec.signal)
      }
      if (args.x === undefined || args.y === undefined) throw new Error('coordinate mode requires both x and y')
      await browser.clickPoint(id, args.x, args.y, action, button, steps, exec.signal)
      return browser.snapshot(id)
    },
    presentCall: args => ({
      card: 'generic',
      title: `${args.action ?? 'click'} browser ${args.element_id === undefined
        ? `at ${String(args.x)}, ${String(args.y)}`
        : `element ${args.element_id}`}`,
    }),
  }))

  ctx.tools.register(defineTool({
    name: 'browser_type',
    description: 'Replace the value of an input, textarea, or editable element selected from browser_snapshot; optionally press Enter.',
    parameters: {
      element_id: { type: 'string', required: true, description: 'Element id from browser_snapshot.' },
      text: { type: 'string', required: true, description: 'Text to enter.' },
      submit: { type: 'boolean', description: 'Press Enter after filling the value.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: (args, exec) => browser.type(sessionId(exec), args.element_id, args.text, args.submit ?? false, exec.signal),
    presentCall: args => ({ card: 'generic', title: `Type into browser element ${args.element_id}` }),
  }))

  ctx.tools.register(defineTool({
    name: 'browser_keyboard',
    description: 'Simulate keyboard input on the shared page. action=type types text as key events; press sends one key or chord such as Enter, ArrowUp, Control+A, or Meta+K; down/up hold and release one key for games. Optionally focus a visible element_id first; otherwise use the current focus.',
    parameters: {
      action: { type: 'string', enum: ['type', 'press', 'down', 'up'], required: true, description: 'Keyboard action.' },
      value: { type: 'string', required: true, description: 'Text for type, a key/chord for press, or one key for down/up.' },
      element_id: { type: 'string', description: 'Optional visible element id from browser_snapshot to focus first.' },
      delay_ms: { type: 'integer', description: 'Delay in milliseconds between typed characters or before key release, integer 0-1000. Default 0.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: (args, exec) => browser.keyboard(
      sessionId(exec),
      args.action as BrowserKeyboardAction,
      args.value,
      args.element_id,
      args.delay_ms ?? 0,
      exec.signal,
    ),
    presentCall: args => ({ card: 'generic', title: `${args.action} keyboard ${args.value}` }),
  }))

  ctx.tools.register(defineTool({
    name: 'browser_screenshot',
    description: 'Capture the browser page shared with the sidebar and return the image itself. Set show_last_click to draw a square centered on the last successful click; choose its RGB color and size with marker_r/g/b/size. Requires an image-capable current model.',
    parameters: {
      show_last_click: { type: 'boolean', description: 'Draw a square at the last successful click position.' },
      marker_r: { type: 'integer', description: 'Marker red channel, integer 0-255. Default 255.' },
      marker_g: { type: 'integer', description: 'Marker green channel, integer 0-255. Default 48.' },
      marker_b: { type: 'integer', description: 'Marker blue channel, integer 0-255. Default 48.' },
      marker_size: { type: 'integer', description: 'Square side length in CSS pixels, integer 8-160. Default 28.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string', required: true },
          image: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              attachmentId: { type: 'string', required: true },
              mediaType: { type: 'string', enum: ['image/png'], required: true },
              bytes: { type: 'integer', required: true },
              width: { type: 'integer', required: true },
              height: { type: 'integer', required: true },
              name: { type: 'string', required: true },
            },
          },
        },
      },
      render: (_args, value) => screenshotContent(value as ScreenshotValue),
    },
    async execute(args, exec) {
      await assertImageCapableRoute(ctx, exec)
      const attachments = ctx.get('attachments')
      if (attachments === undefined) throw new Error('no attachment service is mounted')
      const id = sessionId(exec)
      const data = await browser.screenshot(id, {
        show: args.show_last_click ?? false,
        r: boundedInteger('marker_r', args.marker_r, 255, 0, 255),
        g: boundedInteger('marker_g', args.marker_g, 48, 0, 255),
        b: boundedInteger('marker_b', args.marker_b, 48, 0, 255),
        size: boundedInteger('marker_size', args.marker_size, 28, 8, 160),
      })
      const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: 'browser-screenshot.png' })
      const state = await browser.state(id)
      return {
        url: state.url,
        image: {
          attachmentId: String(ref.attachmentId),
          mediaType: 'image/png' as const,
          bytes: ref.bytes,
          width: ref.width,
          height: ref.height,
          name: 'browser-screenshot.png',
        },
      }
    },
    presentCall: () => ({ card: 'generic', title: 'Capture browser screenshot', kind: 'read' }),
  }))
}

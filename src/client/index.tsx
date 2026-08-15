/** Browser plugin: an independent right-side drawer over the DSH layout. */

import {
  useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type CSSProperties, type FormEvent, type MouseEvent, type PointerEvent,
} from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { ObservableSnapshot, SessionListState } from '@deepseek-ai/dsh-client-runtime/client'
import type { BrowserStreamState, BrowserUseState } from '../shared.ts'
import { RPC_CHANNEL, STREAM_PATH } from '../shared.ts'
import {
  PANEL_RATIO_DEFAULT, PANEL_RATIO_MIN, resolvePanelRatio,
  WORKSPACE_SIDEBAR_COLLAPSE_THRESHOLD, WORKSPACE_SIDEBAR_RESTORE_THRESHOLD,
} from './panel-ratio.ts'

/** Services required before the independent drawer registers. */
export const inject = ['slots', 'sessions', 'connection', 'layout']

const RATIO_KEY = 'dsh-browser-use:ratio'
const OPEN_KEY = 'dsh-browser-use:open'

const STYLE = `
.dbu-shell { position:absolute; inset:0; pointer-events:none !important; }
.dbu-share-host { box-sizing:border-box; padding-right:var(--dbu-shared-width, 0px); }
.dbu-panel { position:absolute; top:0; right:0; bottom:0; z-index:40; display:flex; flex-direction:column; width:var(--dbu-panel-width, 35%); overflow:visible; border-left:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-base); pointer-events:auto; transition:transform 180ms var(--ds-ease-in-out); }
.dbu-panel[data-open='false'] { transform:translateX(100%); }
.dbu-panel[data-resizing='true'] { transition:none; user-select:none; }
.dbu-resize { position:absolute; top:0; bottom:0; left:0; z-index:3; width:12px; transform:translateX(-50%); cursor:col-resize; touch-action:none; }
.dbu-resize::after { content:''; position:absolute; top:0; bottom:0; left:50%; width:2px; transform:translateX(-50%); background:var(--dsw-alias-border-l2); transition:background 120ms ease, width 120ms ease; }
.dbu-resize:hover::after, .dbu-panel[data-resizing='true'] .dbu-resize::after { width:4px; background:var(--dsw-alias-state-business-primary); }
.dbu-header { display:flex; align-items:center; gap:8px; min-height:38px; padding:0 8px; border-bottom:1px solid var(--dsw-alias-border-l2); }
.dbu-title { flex:1; color:var(--dsw-alias-label-primary); font:600 13px/20px var(--dsw-font-family); }
.dbu-ratio { color:var(--dsw-alias-label-tertiary); font:11px/16px var(--dsw-font-family); }
.dbu-edge-button { position:absolute; top:50%; right:0; z-index:39; transform:translateY(-50%); padding:12px 6px; border:1px solid var(--dsw-alias-border-l2); border-right:none; border-radius:8px 0 0 8px; background:var(--dsw-alias-bg-overlay); color:var(--dsw-alias-label-primary); box-shadow:-4px 0 16px rgb(0 0 0 / 15%); cursor:pointer; pointer-events:auto; writing-mode:vertical-rl; font:12px/18px var(--dsw-font-family); }
.dbu-root { display:flex; flex:1; flex-direction:column; min-height:0; overflow:hidden; background:var(--dsw-alias-bg-base); }
.dbu-bar { display:flex; align-items:center; gap:6px; padding:7px 8px; border-bottom:1px solid var(--dsw-alias-border-l2); }
.dbu-input { flex:1; min-width:0; padding:5px 8px; border:1px solid var(--dsw-alias-border-l3); border-radius:6px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:12px/18px var(--dsw-font-family); }
.dbu-button { padding:5px 9px; border:1px solid var(--dsw-alias-border-l3); border-radius:6px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); cursor:pointer; font:12px/18px var(--dsw-font-family); }
.dbu-button:disabled { opacity:.5; cursor:default; }
.dbu-status { min-width:0; overflow:hidden; color:var(--dsw-alias-label-secondary); text-overflow:ellipsis; white-space:nowrap; }
.dbu-meta { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:4px 8px; color:var(--dsw-alias-label-secondary); font:11px/16px var(--dsw-font-family); }
.dbu-marker-toggle { display:flex; align-items:center; gap:5px; white-space:nowrap; }
.dbu-viewport { position:relative; flex:1; min-height:0; overflow:auto; background:#fff; }
.dbu-page { position:relative; width:100%; aspect-ratio:var(--dbu-page-ratio); background:#fff; }
.dbu-canvas { display:block; width:100%; height:100%; cursor:crosshair; user-select:none; }
.dbu-click-marker { position:absolute; box-sizing:border-box; transform:translate(-50%,-50%); border:3px solid var(--dbu-marker-color); background:var(--dbu-marker-fill); pointer-events:none; }
.dbu-empty { display:flex; align-items:center; justify-content:center; height:100%; box-sizing:border-box; padding:20px; color:var(--dsw-alias-label-tertiary); text-align:center; }
.dbu-error { padding:8px; color:#c33; font:12px/18px var(--dsw-font-family); }
@media (prefers-reduced-motion: reduce) { .dbu-panel { transition:none; } }
`

interface RpcClient {
  call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<{
    ok: boolean
    value?: unknown
    error?: { message?: string }
  }>
}

interface ClientServices {
  connection: ConnectionHandle
  sessions: { list: ObservableSnapshot<SessionListState> }
  slots: {
    inject(name: string, callback: () => () => void): () => void
    register(options: { name: string; id: string; order: number }, component: unknown): () => void
  }
  layout: { toggleSidebar(): void }
}

function decodedState(value: unknown): BrowserUseState | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const state = value as Partial<BrowserUseState>
  if (typeof state.url !== 'string' || typeof state.title !== 'string' || typeof state.image !== 'string'
    || typeof state.width !== 'number' || typeof state.height !== 'number'
    || typeof state.revision !== 'number' || typeof state.pollIntervalMs !== 'number') return undefined
  if (state.lastClick !== undefined && (typeof state.lastClick !== 'object' || state.lastClick === null
    || typeof state.lastClick.x !== 'number' || typeof state.lastClick.y !== 'number'
    || typeof state.lastClick.r !== 'number' || typeof state.lastClick.g !== 'number'
    || typeof state.lastClick.b !== 'number' || typeof state.lastClick.size !== 'number')) return undefined
  return state as BrowserUseState
}

function decodedStreamState(value: unknown): BrowserUseState | undefined {
  if (typeof value !== 'object' || value === null || (value as { type?: unknown }).type !== 'state') return undefined
  const state = value as Partial<BrowserStreamState>
  if (typeof state.url !== 'string' || typeof state.title !== 'string'
    || typeof state.width !== 'number' || typeof state.height !== 'number'
    || typeof state.revision !== 'number') return undefined
  if (state.lastClick !== undefined && (typeof state.lastClick !== 'object' || state.lastClick === null
    || typeof state.lastClick.x !== 'number' || typeof state.lastClick.y !== 'number'
    || typeof state.lastClick.r !== 'number' || typeof state.lastClick.g !== 'number'
    || typeof state.lastClick.b !== 'number' || typeof state.lastClick.size !== 'number')) return undefined
  return { ...state, image: '', pollIntervalMs: 0 } as BrowserUseState
}

function sameClick(left: BrowserUseState['lastClick'], right: BrowserUseState['lastClick']): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.x === right.x && left.y === right.y && left.r === right.r
    && left.g === right.g && left.b === right.b && left.size === right.size
}

function publishMetadata(previous: BrowserUseState | undefined, next: BrowserUseState): BrowserUseState {
  if (previous !== undefined && previous.url === next.url && previous.title === next.title
    && previous.width === next.width && previous.height === next.height
    && previous.pollIntervalMs === next.pollIntervalMs && sameClick(previous.lastClick, next.lastClick)) return previous
  return { ...next, image: '' }
}

async function call(rpc: RpcClient, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<BrowserUseState> {
  const result = await rpc.call(RPC_CHANNEL, endpoint, payload, signal)
  if (!result.ok) throw new Error(result.error?.message ?? `${endpoint} failed`)
  const state = decodedState(result.value)
  if (state === undefined) throw new Error(`${endpoint} returned an invalid browser state`)
  return state
}

function storedRatio(): number {
  const value = Number(localStorage.getItem(RATIO_KEY))
  return Number.isFinite(value) ? Math.min(1, Math.max(PANEL_RATIO_MIN, value)) : PANEL_RATIO_DEFAULT
}

function BrowserUseSurface({ ctx, sessionId, visible }: { ctx: ClientServices; sessionId: string | undefined; visible: boolean }): JSX.Element {
  const rpc = ctx.connection.rpc as RpcClient
  const [state, setState] = useState<BrowserUseState>()
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [showLastClick, setShowLastClick] = useState(false)
  const inputTouched = useRef(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const frameGeneration = useRef(0)

  const drawFrame = async (next: BrowserUseState, generation: number): Promise<void> => {
    if (next.image === '') return
    const image = new Image()
    image.src = next.image
    await image.decode()
    if (generation !== frameGeneration.current) return
    const canvas = canvasRef.current
    if (canvas === null) return
    if (canvas.width !== next.width) canvas.width = next.width
    if (canvas.height !== next.height) canvas.height = next.height
    canvas.getContext('2d', { alpha: false })?.drawImage(image, 0, 0, next.width, next.height)
  }

  useEffect(() => {
    frameGeneration.current += 1
    setState(undefined)
    setInput('')
    setError(undefined)
    inputTouched.current = false
  }, [sessionId])

  useEffect(() => {
    if (!visible || sessionId === undefined) return
    let disposed = false
    let socket: WebSocket | undefined
    let reconnectTimer: number | undefined
    const connect = (): void => {
      if (disposed) return
      const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(`${scheme}//${location.host}${STREAM_PATH}?sessionId=${encodeURIComponent(sessionId)}`)
      socket.binaryType = 'arraybuffer'
      socket.onopen = () => { setError(undefined) }
      socket.onmessage = (event) => {
        if (typeof event.data === 'string') {
          try {
            const next = decodedStreamState(JSON.parse(event.data))
            if (next === undefined) return
            setState(previous => publishMetadata(previous, next))
            if (!inputTouched.current) setInput(next.url)
          } catch { /* malformed state does not poison the binary stream */ }
          return
        }
        const generation = ++frameGeneration.current
        const objectUrl = URL.createObjectURL(new Blob([event.data as ArrayBuffer], { type: 'image/jpeg' }))
        const image = new Image()
        image.src = objectUrl
        void image.decode().then(() => {
          if (disposed || generation !== frameGeneration.current) return
          const canvas = canvasRef.current
          if (canvas === null) return
          if (canvas.width !== image.naturalWidth) canvas.width = image.naturalWidth
          if (canvas.height !== image.naturalHeight) canvas.height = image.naturalHeight
          canvas.getContext('2d', { alpha: false })?.drawImage(image, 0, 0)
        }).finally(() => { URL.revokeObjectURL(objectUrl) })
      }
      socket.onerror = () => { setError('Browser stream disconnected; reconnecting…') }
      socket.onclose = () => {
        if (!disposed) reconnectTimer = window.setTimeout(connect, 500)
      }
    }
    connect()
    return () => {
      disposed = true
      frameGeneration.current += 1
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer)
      socket?.close()
    }
  }, [sessionId, visible])

  const act = async (endpoint: string, payload: object): Promise<void> => {
    if (sessionId === undefined) return
    setBusy(true)
    try {
      const next = await call(rpc, endpoint, { sessionId, ...payload })
      const generation = ++frameGeneration.current
      await drawFrame(next, generation)
      setState(previous => publishMetadata(previous, next))
      setInput(next.url)
      inputTouched.current = false
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const navigate = (event: FormEvent): void => {
    event.preventDefault()
    void act('navigate', { url: input })
  }

  const clickCanvas = (event: MouseEvent<HTMLCanvasElement>): void => {
    if (state === undefined || busy) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) * state.width / rect.width
    const y = (event.clientY - rect.top) * state.height / rect.height
    void act('click', { x, y })
  }

  if (sessionId === undefined) return <div className="dbu-empty">Select or create a session to use Browser Use.</div>
  return (
    <div className="dbu-root">
      <form className="dbu-bar" onSubmit={navigate}>
        <input className="dbu-input" aria-label="Browser Use address" value={input} placeholder="https://example.com" onChange={(event) => { inputTouched.current = true; setInput(event.target.value) }} />
        <button className="dbu-button" type="submit" disabled={busy || input.trim() === ''}>Go</button>
        <button className="dbu-button" type="button" disabled={busy} onClick={() => { void act('reload', {}) }}>↻</button>
      </form>
      <div className="dbu-meta">
        <span className="dbu-status">{state?.title || state?.url || 'Shared Playwright page'}</span>
        <label className="dbu-marker-toggle">
          <input type="checkbox" checked={showLastClick} disabled={state?.lastClick === undefined} onChange={event => { setShowLastClick(event.target.checked) }} />
          <span>显示上次点击</span>
        </label>
      </div>
      {error !== undefined && <div className="dbu-error">{error}</div>}
      <div className="dbu-viewport">
        {state === undefined || state.url === '' ? <div className="dbu-empty">Enter a URL here, or ask the model to use browser_navigate.</div> : (
          <div className="dbu-page" style={{ '--dbu-page-ratio': `${String(state.width)} / ${String(state.height)}` } as CSSProperties}>
            <canvas ref={canvasRef} className="dbu-canvas" width={state.width} height={state.height} aria-label={`Live screenshot of ${state.url}`} onClick={clickCanvas} />
            {showLastClick && state.lastClick !== undefined && <span className="dbu-click-marker" aria-label="上次点击位置" style={{
              left: `${String(state.lastClick.x / state.width * 100)}%`, top: `${String(state.lastClick.y / state.height * 100)}%`,
              width: `${String(state.lastClick.size / state.width * 100)}%`, aspectRatio: '1',
              '--dbu-marker-color': `rgb(${String(state.lastClick.r)} ${String(state.lastClick.g)} ${String(state.lastClick.b)})`,
              '--dbu-marker-fill': `rgb(${String(state.lastClick.r)} ${String(state.lastClick.g)} ${String(state.lastClick.b)} / 18%)`,
            } as CSSProperties} />}
          </div>
        )}
      </div>
    </div>
  )
}

function BrowserUseDrawer({ ctx }: { ctx: ClientServices }): JSX.Element {
  const sessions = useSyncExternalStore(
    listener => ctx.sessions.list.subscribe(listener),
    () => ctx.sessions.list.getSnapshot(),
  )
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_KEY) !== 'false')
  const [ratio, setRatio] = useState(storedRatio)
  const ratioRef = useRef(ratio)
  ratioRef.current = ratio
  const shellRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLElement>()
  const autoCollapsedWorkspaceSidebar = useRef(false)
  const drag = useRef<{ pointerId: number; startX: number; startRatio: number; frameWidth: number }>()
  const [resizing, setResizing] = useState(false)

  useLayoutEffect(() => {
    const frame = shellRef.current?.closest('[data-shell-overlay]')?.parentElement
    if (!(frame instanceof HTMLElement)) return
    frameRef.current = frame
    frame.classList.add('dbu-share-host')
    return () => {
      frame.classList.remove('dbu-share-host')
      frame.style.removeProperty('--dbu-shared-width')
      frameRef.current = undefined
    }
  }, [])

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (frame === undefined) return
    frame.style.setProperty('--dbu-shared-width', open ? `${String(ratio * 100)}%` : '0px')
  }, [open, ratio])

  const syncWorkspaceSidebar = (nextRatio: number): void => {
    const frame = frameRef.current
    if (frame === undefined) return
    const collapsed = frame.hasAttribute('data-sidebar-collapsed')
    if (nextRatio >= WORKSPACE_SIDEBAR_COLLAPSE_THRESHOLD && !collapsed) {
      ctx.layout.toggleSidebar()
      autoCollapsedWorkspaceSidebar.current = true
      return
    }
    if (nextRatio <= WORKSPACE_SIDEBAR_RESTORE_THRESHOLD
      && collapsed && autoCollapsedWorkspaceSidebar.current) {
      ctx.layout.toggleSidebar()
      autoCollapsedWorkspaceSidebar.current = false
    }
  }

  const toggle = (): void => {
    setOpen(previous => {
      localStorage.setItem(OPEN_KEY, String(!previous))
      return !previous
    })
  }
  const resizeStart = (event: PointerEvent<HTMLDivElement>): void => {
    const frameWidth = frameRef.current?.getBoundingClientRect().width ?? window.innerWidth
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startRatio: ratio, frameWidth }
    setResizing(true)
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }
  const resizeMove = (event: PointerEvent<HTMLDivElement>): void => {
    const active = drag.current
    if (active === undefined || active.pointerId !== event.pointerId) return
    const delta = (active.startX - event.clientX) / active.frameWidth
    const next = resolvePanelRatio(active.startRatio + delta)
    ratioRef.current = next
    setRatio(next)
    syncWorkspaceSidebar(next)
    event.preventDefault()
  }
  const resizeEnd = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current = undefined
    setResizing(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    localStorage.setItem(RATIO_KEY, String(ratioRef.current))
  }

  return (
    <div ref={shellRef} className="dbu-shell">
      {!open && <button type="button" className="dbu-edge-button" aria-label="打开 Browser Use" onClick={toggle}>Browser Use</button>}
      <aside
        className="dbu-panel"
        data-open={String(open)}
        data-resizing={String(resizing)}
        style={{ '--dbu-panel-width': `${String(ratio * 100)}%` } as CSSProperties}
        aria-label="Browser Use sidebar"
      >
        <div className="dbu-resize" onPointerDown={resizeStart} onPointerMove={resizeMove} onPointerUp={resizeEnd} onPointerCancel={resizeEnd} />
        <header className="dbu-header">
          <span className="dbu-title">Browser Use</span>
          <span className="dbu-ratio">{Math.round(ratio * 100)}%</span>
          <button type="button" className="dbu-button" aria-label="关闭 Browser Use" onClick={toggle}>×</button>
        </header>
        <BrowserUseSurface ctx={ctx} sessionId={sessions.current === undefined ? undefined : String(sessions.current)} visible={open} />
      </aside>
    </div>
  )
}

/** Register the independent Browser Use drawer in the additive layout overlay slot. */
export function apply(rawCtx: Context): void {
  const ctx = rawCtx as unknown as Context & ClientServices
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.plugin = 'dsh-playwright'
    style.textContent = STYLE
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'dsh-playwright: drawer styles')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'dsh-playwright', order: 50,
  }, () => <BrowserUseDrawer ctx={ctx} />))
}

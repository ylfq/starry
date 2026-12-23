/**
 * 繁星（Starry）MCP 本地 WebSocket 桥接层（双角色 Hub + Relay）。
 *
 * 设计要点：
 * 1. 仅监听 `127.0.0.1:<port>` 回环地址并校验浏览器 Origin，避免被外部网页访问；
 * 2. 首个启动的 MCP Server 进程自动成为 Primary Hub，同时承接浏览器 Studio 会话与其他 MCP 进程的中继请求；
 * 3. 当端口已被另一台 Starry MCP Server 占用（`EADDRINUSE`）时，自动降级为 Secondary Relay 客户端接入已有 Hub，
 *    允许 Cursor / Antigravity / Claude Desktop 等多个 MCP 客户端同时操控同一个 Studio 浏览器会话；
 * 4. 若 Primary Hub 退出，Secondary Relay 自动重新竞选接管 Hub 角色，Studio 端自动重连零中断。
 */

import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import {
  DEFAULT_BRIDGE_TIMEOUT_MS,
  DEFAULT_MCP_BRIDGE_PORT,
  MCP_BRIDGE_PROTOCOL_VERSION,
  type BridgeMethod,
  type BridgeMethodMap,
  type BridgeWireMessage,
  type StudioSessionInfo,
} from './protocol.js'

const MAX_WS_PAYLOAD_BYTES = 32 * 1024 * 1024
const HEARTBEAT_INTERVAL_MS = 25_000
const RELAY_RECONNECT_BASE_MS = 800
const RELAY_RECONNECT_MAX_MS = 5_000

const DEFAULT_ALLOWED_ORIGINS = new Set<string>(['https://ylfq.github.io'])

function logErr(message: string): void {
  process.stderr.write(`[starry-mcp] ${message}\n`)
}

function isAllowedOrigin(origin: string | undefined, extraAllowed: ReadonlySet<string>): boolean {
  if (!origin) return true
  if (extraAllowed.has(origin) || DEFAULT_ALLOWED_ORIGINS.has(origin)) return true
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
  } catch {
    return false
  }
}

interface StudioSocketEntry {
  readonly ws: WebSocket
  info: StudioSessionInfo
  alive: boolean
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: Error) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly relaySource?: WebSocket | undefined
  readonly relayRequestId?: string | undefined
}

export interface StudioBridgeOptions {
  readonly port?: number | undefined
  readonly allowOrigins?: readonly string[] | undefined
}

export interface BridgeCallOptions {
  readonly sessionId?: string | undefined
  readonly timeoutMs?: number | undefined
}

export class StudioBridge {
  readonly port: number
  private readonly allowOrigins: Set<string>
  private readonly clientId = `mcp-${randomUUID().slice(0, 8)}`

  private role: 'idle' | 'hub' | 'relay' = 'idle'
  private wss: WebSocketServer | null = null
  private relayWs: WebSocket | null = null
  private relayReady = false
  private relayReconnectTimer: ReturnType<typeof setTimeout> | null = null
  private relayRetryAttempt = 0
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private closed = false

  private readonly studios = new Map<string, StudioSocketEntry>()
  private readonly relayClients = new Set<WebSocket>()
  private activeSessionId: string | null = null
  private readonly pending = new Map<string, PendingRequest>()

  constructor(options: StudioBridgeOptions = {}) {
    this.port = options.port ?? DEFAULT_MCP_BRIDGE_PORT
    this.allowOrigins = new Set(options.allowOrigins ?? [])
  }

  /** 启动本地桥接（优先担任 Hub，端口被占时自动切为 Relay）。 */
  async start(): Promise<void> {
    if (this.closed) return
    await this.bootstrap()
  }

  /** 列出当前所有在线的 Studio 浏览器会话。 */
  async listSessions(timeoutMs = 5_000): Promise<readonly StudioSessionInfo[]> {
    if (this.role === 'hub') {
      return this.snapshotSessions()
    }
    if (this.role === 'relay' && this.relayWs && this.relayReady && this.relayWs.readyState === WebSocket.OPEN) {
      const requestId = `ls-${randomUUID()}`
      return new Promise<readonly StudioSessionInfo[]>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(requestId)
          reject(new Error('查询 Studio 会话列表超时'))
        }, timeoutMs)
        this.pending.set(requestId, {
          resolve: val => resolve(val as readonly StudioSessionInfo[]),
          reject,
          timer,
        })
        this.sendWire(this.relayWs!, { type: 'list_sessions', requestId })
      })
    }
    return []
  }

  /** 向在线 Studio 浏览器会话发起强类型 RPC 调用。 */
  async call<M extends BridgeMethod>(
    method: M,
    params: BridgeMethodMap[M]['params'],
    options?: BridgeCallOptions,
  ): Promise<BridgeMethodMap[M]['result']> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_BRIDGE_TIMEOUT_MS
    const sessionId = options?.sessionId

    if (this.role === 'hub') {
      return this.dispatchFromHub(method, params, sessionId, timeoutMs) as Promise<BridgeMethodMap[M]['result']>
    }

    if (this.role === 'relay' && this.relayWs && this.relayReady && this.relayWs.readyState === WebSocket.OPEN) {
      const requestId = `rpc-${randomUUID()}`
      return new Promise<BridgeMethodMap[M]['result']>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(requestId)
          reject(new Error(`调用 Studio 方法「${method}」超时（${Math.round(timeoutMs / 1000)}s）`))
        }, timeoutMs)
        this.pending.set(requestId, {
          resolve: val => resolve(val as BridgeMethodMap[M]['result']),
          reject,
          timer,
        })
        this.sendWire(this.relayWs!, {
          type: 'request',
          requestId,
          ...(sessionId ? { sessionId } : {}),
          method,
          params,
        })
      })
    }

    throw new Error(this.noStudioErrorMessage())
  }

  /** 优雅关闭所有连接与监听端口。 */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.relayReconnectTimer) {
      clearTimeout(this.relayReconnectTimer)
      this.relayReconnectTimer = null
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('MCP 桥接已关闭'))
      this.pending.delete(id)
    }
    if (this.relayWs) {
      try {
        this.relayWs.close()
      } catch {
        /* 忽略关闭异常 */
      }
      this.relayWs = null
      this.relayReady = false
    }
    for (const studio of this.studios.values()) {
      try {
        studio.ws.close()
      } catch {
        /* 忽略关闭异常 */
      }
    }
    this.studios.clear()
    for (const relay of this.relayClients) {
      try {
        relay.close()
      } catch {
        /* 忽略关闭异常 */
      }
    }
    this.relayClients.clear()
    if (this.wss) {
      const server = this.wss
      this.wss = null
      await new Promise<void>(resolve => {
        server.close(() => resolve())
      })
    }
    this.role = 'idle'
  }

  private noStudioErrorMessage(requestedSessionId?: string): string {
    if (requestedSessionId) {
      return `找不到指定 Studio 会话「${requestedSessionId}」。请先调用 list_sessions 查看当前在线的浏览器标签页。`
    }
    return `未检测到已连接的繁星（Starry）Studio 浏览器会话。请在浏览器中打开 Starry Studio（例如 http://localhost:5173），并在右上角「MCP」状态面板确认已启用本地桥接（ws://127.0.0.1:${this.port}）。`
  }

  private async bootstrap(): Promise<void> {
    if (this.closed) return
    const bound = await this.tryStartHub()
    if (bound) {
      this.role = 'hub'
      this.relayRetryAttempt = 0
      this.startHeartbeat()
      logErr(`Bridge Hub listening on ws://127.0.0.1:${this.port}`)
      return
    }
    if (!this.closed) {
      this.connectAsRelay()
    }
  }

  private tryStartHub(): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      let settled = false
      const server = new WebSocketServer({
        host: '127.0.0.1',
        port: this.port,
        maxPayload: MAX_WS_PAYLOAD_BYTES,
        verifyClient: (info: { origin?: string; req: IncomingMessage }) =>
          isAllowedOrigin(info.origin ?? info.req.headers.origin, this.allowOrigins),
      })

      server.once('listening', () => {
        if (settled) return
        settled = true
        this.wss = server
        server.on('connection', ws => this.handleHubConnection(ws))
        server.on('error', err => {
          logErr(`Bridge Hub error: ${err.message}`)
        })
        resolve(true)
      })

      server.once('error', (err: NodeJS.ErrnoException) => {
        if (settled) return
        settled = true
        try {
          server.close()
        } catch {
          /* 忽略清理异常 */
        }
        if (err.code === 'EADDRINUSE') {
          logErr(`Port ${this.port} already hosted by another Starry MCP instance; joining as relay client.`)
          resolve(false)
          return
        }
        logErr(`Failed to start Bridge Hub on 127.0.0.1:${this.port}: ${err.message}`)
        resolve(false)
      })
    })
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = setInterval(() => {
      if (this.role !== 'hub') return
      const now = Date.now()
      for (const [sessionId, entry] of this.studios) {
        if (!entry.alive) {
          logErr(`Studio session timed out: ${sessionId}`)
          entry.ws.terminate()
          this.removeStudio(sessionId)
          continue
        }
        entry.alive = false
        this.sendWire(entry.ws, { type: 'ping', ts: now })
      }
    }, HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref?.()
  }

  private handleHubConnection(ws: WebSocket): void {
    let boundRole: 'studio' | 'mcp' | null = null
    let boundSessionId: string | null = null

    ws.on('message', raw => {
      const msg = this.parseWire(raw)
      if (!msg) return

      if (msg.type === 'pong') {
        if (boundSessionId) {
          const entry = this.studios.get(boundSessionId)
          if (entry) entry.alive = true
        }
        return
      }

      if (msg.type === 'ping') {
        this.sendWire(ws, { type: 'pong', ts: msg.ts })
        return
      }

      if (msg.type === 'hello') {
        if (msg.role === 'studio') {
          boundRole = 'studio'
          boundSessionId = msg.sessionId
          const now = Date.now()
          const existing = this.studios.get(msg.sessionId)
          if (existing && existing.ws !== ws) {
            try {
              existing.ws.close()
            } catch {
              /* 替换同 ID 旧连接 */
            }
          }
          const info: StudioSessionInfo = {
            sessionId: msg.sessionId,
            docName: msg.docName,
            mode: msg.mode,
            ...(msg.activeAggregateName ? { activeAggregateName: msg.activeAggregateName } : {}),
            gpuStatus: msg.gpuStatus,
            url: msg.url,
            connectedAt: now,
            lastActiveAt: now,
            isActive: true,
          }
          this.studios.set(msg.sessionId, { ws, info, alive: true })
          this.setActiveSession(msg.sessionId)
          this.sendWire(ws, {
            type: 'bridge_status',
            mcpClients: 1 + this.relayClients.size,
            port: this.port,
          })
          logErr(`Studio connected: ${msg.sessionId} (${msg.docName})`)
        } else if (msg.role === 'mcp') {
          boundRole = 'mcp'
          this.relayClients.add(ws)
          this.broadcastBridgeStatus()
          logErr(`Secondary MCP relay connected: ${msg.clientId}`)
        }
        return
      }

      if (boundRole === 'studio' && boundSessionId) {
        const entry = this.studios.get(boundSessionId)
        if (!entry) return
        entry.alive = true

        if (msg.type === 'state') {
          const now = Date.now()
          entry.info = {
            ...entry.info,
            docName: msg.docName,
            mode: msg.mode,
            activeAggregateName: msg.activeAggregateName,
            gpuStatus: msg.gpuStatus,
            lastActiveAt: now,
          }
          if (msg.focused) {
            this.setActiveSession(boundSessionId)
          }
          return
        }

        if (msg.type === 'response') {
          const pending = this.pending.get(msg.requestId)
          if (!pending) return
          clearTimeout(pending.timer)
          this.pending.delete(msg.requestId)
          if (pending.relaySource && pending.relayRequestId) {
            if (pending.relaySource.readyState === WebSocket.OPEN) {
              if (msg.ok) {
                this.sendWire(pending.relaySource, {
                  type: 'response',
                  requestId: pending.relayRequestId,
                  ok: true,
                  result: msg.result,
                })
              } else {
                this.sendWire(pending.relaySource, {
                  type: 'response',
                  requestId: pending.relayRequestId,
                  ok: false,
                  error: msg.error,
                })
              }
            }
          } else if (msg.ok) {
            pending.resolve(msg.result)
          } else {
            pending.reject(new Error(msg.error))
          }
        }
        return
      }

      if (boundRole === 'mcp') {
        if (msg.type === 'list_sessions') {
          this.sendWire(ws, {
            type: 'sessions_result',
            requestId: msg.requestId,
            sessions: this.snapshotSessions(),
          })
          return
        }
        if (msg.type === 'request') {
          this.forwardRelayRequest(ws, msg.requestId, msg.method, msg.params, msg.sessionId)
        }
      }
    })

    ws.on('close', () => {
      if (boundRole === 'studio' && boundSessionId) {
        const current = this.studios.get(boundSessionId)
        if (current && current.ws === ws) {
          this.removeStudio(boundSessionId)
          logErr(`Studio disconnected: ${boundSessionId}`)
        }
      } else if (boundRole === 'mcp') {
        this.relayClients.delete(ws)
        this.broadcastBridgeStatus()
      }
    })
  }

  private removeStudio(sessionId: string): void {
    this.studios.delete(sessionId)
    if (this.activeSessionId === sessionId) {
      let latest: StudioSocketEntry | null = null
      for (const entry of this.studios.values()) {
        if (!latest || entry.info.lastActiveAt > latest.info.lastActiveAt) {
          latest = entry
        }
      }
      this.activeSessionId = latest ? latest.info.sessionId : null
      this.syncActiveFlags()
    }
  }

  private setActiveSession(sessionId: string): void {
    this.activeSessionId = sessionId
    this.syncActiveFlags()
  }

  private syncActiveFlags(): void {
    for (const [id, entry] of this.studios) {
      entry.info = { ...entry.info, isActive: id === this.activeSessionId }
    }
  }

  private snapshotSessions(): StudioSessionInfo[] {
    return [...this.studios.values()]
      .map(entry => ({ ...entry.info, isActive: entry.info.sessionId === this.activeSessionId }))
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.lastActiveAt - a.lastActiveAt)
  }

  private broadcastBridgeStatus(): void {
    const payload: BridgeWireMessage = {
      type: 'bridge_status',
      mcpClients: 1 + this.relayClients.size,
      port: this.port,
    }
    for (const entry of this.studios.values()) {
      this.sendWire(entry.ws, payload)
    }
  }

  private pickTargetStudio(sessionId?: string): StudioSocketEntry | null {
    if (sessionId) {
      return this.studios.get(sessionId) ?? null
    }
    if (this.activeSessionId) {
      const active = this.studios.get(this.activeSessionId)
      if (active) return active
    }
    for (const entry of this.studios.values()) {
      return entry
    }
    return null
  }

  private dispatchFromHub(
    method: BridgeMethod,
    params: unknown,
    sessionId: string | undefined,
    timeoutMs: number,
  ): Promise<unknown> {
    const target = this.pickTargetStudio(sessionId)
    if (!target || target.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(this.noStudioErrorMessage(sessionId)))
    }
    const requestId = `hub-${randomUUID()}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error(`调用 Studio 方法「${method}」超时（${Math.round(timeoutMs / 1000)}s）`))
      }, timeoutMs)
      this.pending.set(requestId, { resolve, reject, timer })
      this.sendWire(target.ws, {
        type: 'request',
        requestId,
        method,
        params,
      })
    })
  }

  private forwardRelayRequest(
    relayWs: WebSocket,
    relayRequestId: string,
    method: BridgeMethod,
    params: unknown,
    sessionId?: string,
  ): void {
    const target = this.pickTargetStudio(sessionId)
    if (!target || target.ws.readyState !== WebSocket.OPEN) {
      this.sendWire(relayWs, {
        type: 'response',
        requestId: relayRequestId,
        ok: false,
        error: this.noStudioErrorMessage(sessionId),
      })
      return
    }
    const hubRequestId = `fwd-${randomUUID()}`
    const timer = setTimeout(() => {
      this.pending.delete(hubRequestId)
      if (relayWs.readyState === WebSocket.OPEN) {
        this.sendWire(relayWs, {
          type: 'response',
          requestId: relayRequestId,
          ok: false,
          error: `中继调用 Studio 方法「${method}」超时`,
        })
      }
    }, 50_000)

    this.pending.set(hubRequestId, {
      resolve: () => {},
      reject: () => {},
      timer,
      relaySource: relayWs,
      relayRequestId,
    })

    this.sendWire(target.ws, {
      type: 'request',
      requestId: hubRequestId,
      method,
      params,
    })
  }

  private connectAsRelay(): void {
    if (this.closed) return
    this.role = 'relay'
    this.relayReady = false
    const ws = new WebSocket(`ws://127.0.0.1:${this.port}`, {
      maxPayload: MAX_WS_PAYLOAD_BYTES,
    })
    this.relayWs = ws

    ws.on('open', () => {
      this.relayReady = true
      this.relayRetryAttempt = 0
      this.sendWire(ws, {
        type: 'hello',
        protocolVersion: MCP_BRIDGE_PROTOCOL_VERSION,
        role: 'mcp',
        clientId: this.clientId,
      })
    })

    ws.on('message', raw => {
      const msg = this.parseWire(raw)
      if (!msg) return
      if (msg.type === 'ping') {
        this.sendWire(ws, { type: 'pong', ts: msg.ts })
        return
      }
      if (msg.type === 'sessions_result') {
        const entry = this.pending.get(msg.requestId)
        if (!entry) return
        clearTimeout(entry.timer)
        this.pending.delete(msg.requestId)
        entry.resolve(msg.sessions)
        return
      }
      if (msg.type === 'response') {
        const entry = this.pending.get(msg.requestId)
        if (!entry) return
        clearTimeout(entry.timer)
        this.pending.delete(msg.requestId)
        if (msg.ok) entry.resolve(msg.result)
        else entry.reject(new Error(msg.error))
      }
    })

    const handleDrop = () => {
      if (this.relayWs === ws) {
        this.relayWs = null
        this.relayReady = false
      }
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer)
        entry.reject(new Error('与本地桥接 Hub 的连接已断开，正在尝试重新接管或重连'))
        this.pending.delete(id)
      }
      if (!this.closed) {
        this.scheduleRelayOrPromote()
      }
    }

    ws.on('close', handleDrop)
    ws.on('error', () => {
      /* 错误事件后随之触发 close 统一调度重连 */
    })
  }

  private scheduleRelayOrPromote(): void {
    if (this.closed || this.relayReconnectTimer) return
    const delay = Math.min(
      RELAY_RECONNECT_MAX_MS,
      RELAY_RECONNECT_BASE_MS * 2 ** Math.min(this.relayRetryAttempt, 3) + Math.floor(Math.random() * 250),
    )
    this.relayRetryAttempt++
    this.relayReconnectTimer = setTimeout(() => {
      this.relayReconnectTimer = null
      void this.bootstrap()
    }, delay)
    this.relayReconnectTimer.unref?.()
  }

  private sendWire(ws: WebSocket, message: BridgeWireMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify(message))
    } catch (err) {
      logErr(`Failed to send wire message: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private parseWire(raw: unknown): BridgeWireMessage | null {
    try {
      const text =
        typeof raw === 'string'
          ? raw
          : raw instanceof Buffer
            ? raw.toString('utf8')
            : Array.isArray(raw)
              ? Buffer.concat(raw).toString('utf8')
              : raw instanceof ArrayBuffer
                ? Buffer.from(raw).toString('utf8')
                : ''
      if (!text) return null
      const parsed = JSON.parse(text) as { type?: unknown }
      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') return null
      return parsed as BridgeWireMessage
    } catch {
      return null
    }
  }
}

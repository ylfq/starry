/**
 * 浏览器端 Starry Studio MCP 本地 WebSocket 桥接组合式函数。
 *
 * 职责：
 * - 管理本地桥接开关、端口号偏好持久化（本地 `localhost`/`127.0.0.1` 默认开启，公网部署默认关闭避免控制台噪音）；
 * - 维护到 `ws://127.0.0.1:<port>` 的指数退避自动重连、标签页可见性暂停/恢复与多标签焦点同步；
 * - 接收 `@starry/mcp-server` 下发的 RPC 请求并委托 `McpCommandHandler` 执行，记录最近 20 条调用日志；
 * - 生成开箱即用的标准 `mcpServers` 客户端配置 JSON 供一键复制。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  DEFAULT_MCP_BRIDGE_PORT,
  MCP_BRIDGE_PROTOCOL_VERSION,
  type BridgeMethod,
  type BridgeWireMessage,
} from '@starry/mcp-server/protocol'
import type { GPUStatus } from '../../gpu/types'
import { makeShortUid } from '../state/helpers'
import { createMcpCommandHandler, type McpCommandHandlerDeps } from './McpCommandHandler'

const MCP_PREF_KEY = 'starry:mcp-bridge:v1'
const MAX_ACTIVITY_ENTRIES = 20
const RECONNECT_MIN_MS = 1_500
const RECONNECT_MAX_MS = 8_000

/** 浏览器端 MCP 桥接实时状态。 */
export type McpBridgeStatus = 'disabled' | 'connecting' | 'waiting' | 'connected'

/** 单条 MCP 工具调用活动日志。 */
export interface McpActivityEntry {
  readonly id: string
  readonly timestamp: number
  readonly method: BridgeMethod
  readonly ok: boolean
  readonly durationMs: number
  readonly error?: string | undefined
}

/** 注入至 UI 层的只读与控制接口。 */
export interface McpBridgeState {
  readonly sessionId: string
  readonly enabled: Ref<boolean>
  readonly port: Ref<number>
  readonly status: Ref<McpBridgeStatus>
  readonly mcpClients: Ref<number>
  readonly busyCount: Ref<number>
  readonly recentActivity: Ref<readonly McpActivityEntry[]>
  readonly configJson: ComputedRef<string>
  readonly hasLocalEntryPath: boolean
  readonly setEnabled: (next: boolean) => void
  readonly setPort: (next: number) => void
  readonly reconnectNow: () => void
  readonly clearActivity: () => void
}

function isLocalhostOrigin(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}

function sanitizePort(raw: unknown): number {
  const num = Number(raw)
  if (!Number.isInteger(num) || num < 1024 || num > 65535) return DEFAULT_MCP_BRIDGE_PORT
  return num
}

function loadMcpPrefs(): { enabled: boolean; port: number } {
  const fallback = { enabled: isLocalhostOrigin(), port: DEFAULT_MCP_BRIDGE_PORT }
  try {
    const raw = window.localStorage.getItem(MCP_PREF_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as { enabled?: unknown; port?: unknown }
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : fallback.enabled,
      port: sanitizePort(parsed.port),
    }
  } catch {
    return fallback
  }
}

function saveMcpPrefs(enabled: boolean, port: number): void {
  try {
    window.localStorage.setItem(MCP_PREF_KEY, JSON.stringify({ enabled, port }))
  } catch {
    /* 忽略隐私模式配额限制 */
  }
}

/** 挂载 Starry Studio 浏览器端 MCP 桥接客户端并返回响应式状态与控制接口。 */
export function useMcpBridge(
  handlerDeps: Omit<McpCommandHandlerDeps, 'sessionId'> & {
    readonly gpuStatus: ComputedRef<GPUStatus>
  },
): McpBridgeState {
  const sessionId = makeShortUid('studio')
  const initialPrefs = loadMcpPrefs()

  const enabled = ref<boolean>(initialPrefs.enabled)
  const port = ref<number>(initialPrefs.port)
  const status = ref<McpBridgeStatus>(initialPrefs.enabled ? 'waiting' : 'disabled')
  const mcpClients = ref<number>(0)
  const busyCount = ref<number>(0)
  const recentActivity = ref<McpActivityEntry[]>([])

  const localEntryPath = typeof __STARRY_MCP_ENTRY__ === 'string' ? __STARRY_MCP_ENTRY__ : ''
  const hasLocalEntryPath = localEntryPath.length > 0

  const configJson = computed(() => {
    const entry = localEntryPath || '<path-to-starry>/packages/mcp-server/dist/index.js'
    const args =
      port.value === DEFAULT_MCP_BRIDGE_PORT ? [entry] : [entry, '--port', String(port.value)]
    return JSON.stringify(
      {
        mcpServers: {
          starry: {
            command: 'node',
            args,
          },
        },
      },
      null,
      2,
    )
  })

  const handler = createMcpCommandHandler({
    ...handlerDeps,
    sessionId,
  })

  let ws: WebSocket | null = null
  let reconnectTimer = 0
  let retryAttempt = 0
  let disposed = false

  function clearReconnectTimer(): void {
    if (reconnectTimer) {
      window.clearTimeout(reconnectTimer)
      reconnectTimer = 0
    }
  }

  function sendWire(msg: BridgeWireMessage): void {
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify(msg))
    } catch {
      /* 忽略发送竞态异常 */
    }
  }

  function sendStateUpdate(focused?: boolean): void {
    const activeAgg = handlerDeps.editor.activeAggregate.value
    sendWire({
      type: 'state',
      sessionId,
      docName: handlerDeps.editor.doc.value.name,
      mode: handlerDeps.editor.activeMode.value,
      ...(activeAgg ? { activeAggregateName: activeAgg.name } : {}),
      gpuStatus: handlerDeps.gpuStatus.value,
      ...(focused !== undefined ? { focused } : {}),
    })
  }

  function pushActivity(entry: McpActivityEntry): void {
    const next = [entry, ...recentActivity.value]
    if (next.length > MAX_ACTIVITY_ENTRIES) next.length = MAX_ACTIVITY_ENTRIES
    recentActivity.value = next
  }

  function disconnectSocket(): void {
    clearReconnectTimer()
    mcpClients.value = 0
    if (ws) {
      const target = ws
      ws = null
      target.onopen = null
      target.onmessage = null
      target.onclose = null
      target.onerror = null
      try {
        target.close()
      } catch {
        /* 忽略关闭异常 */
      }
    }
  }

  function scheduleReconnect(): void {
    if (disposed || !enabled.value || reconnectTimer) return
    const hidden = typeof document !== 'undefined' && document.hidden
    const delay = hidden
      ? 4_000
      : Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 1.6 ** Math.min(retryAttempt, 4))
    retryAttempt++
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = 0
      connect()
    }, Math.round(delay))
  }

  function connect(): void {
    if (disposed || !enabled.value) return
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return
    clearReconnectTimer()
    status.value = retryAttempt === 0 ? 'connecting' : 'waiting'

    let socket: WebSocket
    try {
      socket = new WebSocket(`ws://127.0.0.1:${port.value}`)
    } catch {
      status.value = 'waiting'
      scheduleReconnect()
      return
    }
    ws = socket

    socket.onopen = () => {
      if (ws !== socket || disposed) {
        socket.close()
        return
      }
      retryAttempt = 0
      status.value = 'connected'
      mcpClients.value = Math.max(1, mcpClients.value)
      const activeAgg = handlerDeps.editor.activeAggregate.value
      sendWire({
        type: 'hello',
        protocolVersion: MCP_BRIDGE_PROTOCOL_VERSION,
        role: 'studio',
        sessionId,
        docName: handlerDeps.editor.doc.value.name,
        mode: handlerDeps.editor.activeMode.value,
        ...(activeAgg ? { activeAggregateName: activeAgg.name } : {}),
        gpuStatus: handlerDeps.gpuStatus.value,
        url: window.location.href,
      })
    }

    socket.onmessage = event => {
      if (ws !== socket || typeof event.data !== 'string') return
      let msg: BridgeWireMessage
      try {
        msg = JSON.parse(event.data) as BridgeWireMessage
      } catch {
        return
      }
      if (msg.type === 'ping') {
        sendWire({ type: 'pong', ts: msg.ts })
        return
      }
      if (msg.type === 'bridge_status') {
        mcpClients.value = msg.mcpClients
        status.value = msg.mcpClients > 0 ? 'connected' : 'waiting'
        return
      }
      if (msg.type === 'request') {
        void handleIncomingRequest(msg.requestId, msg.method, msg.params)
      }
    }

    socket.onclose = () => {
      if (ws !== socket) return
      ws = null
      mcpClients.value = 0
      if (!disposed && enabled.value) {
        status.value = 'waiting'
        scheduleReconnect()
      } else {
        status.value = 'disabled'
      }
    }

    socket.onerror = () => {
      /* 随后会触发 onclose，统一在 onclose 中进入等待并按指数退避重连 */
    }
  }

  async function handleIncomingRequest(
    requestId: string,
    method: BridgeMethod,
    params: unknown,
  ): Promise<void> {
    const start = performance.now()
    busyCount.value++
    try {
      const result = await handler.execute(method, params)
      sendWire({
        type: 'response',
        requestId,
        ok: true,
        result,
      })
      pushActivity({
        id: requestId,
        timestamp: Date.now(),
        method,
        ok: true,
        durationMs: Math.round(performance.now() - start),
      })
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err)
      sendWire({
        type: 'response',
        requestId,
        ok: false,
        error: errorMessage,
      })
      pushActivity({
        id: requestId,
        timestamp: Date.now(),
        method,
        ok: false,
        durationMs: Math.round(performance.now() - start),
        error: errorMessage,
      })
    } finally {
      busyCount.value = Math.max(0, busyCount.value - 1)
    }
  }

  function setEnabled(next: boolean): void {
    if (enabled.value === next) return
    enabled.value = next
    saveMcpPrefs(enabled.value, port.value)
    if (next) {
      retryAttempt = 0
      connect()
    } else {
      disconnectSocket()
      status.value = 'disabled'
    }
  }

  function setPort(next: number): void {
    const valid = sanitizePort(next)
    if (port.value === valid) return
    port.value = valid
    saveMcpPrefs(enabled.value, port.value)
    if (enabled.value) {
      disconnectSocket()
      retryAttempt = 0
      connect()
    }
  }

  function reconnectNow(): void {
    if (!enabled.value) {
      setEnabled(true)
      return
    }
    disconnectSocket()
    retryAttempt = 0
    connect()
  }

  function clearActivity(): void {
    recentActivity.value = []
  }

  // 文档名称、编辑模式或 GPU 状态变化时向 Hub 同步会话摘要
  watch(
    [
      () => handlerDeps.editor.doc.value.name,
      () => handlerDeps.editor.activeMode.value,
      () => handlerDeps.editor.activeAggregate.value?.name,
      () => handlerDeps.gpuStatus.value,
    ],
    () => sendStateUpdate(),
  )

  const onWindowFocus = () => {
    sendStateUpdate(true)
    if (enabled.value && !ws) {
      retryAttempt = 0
      connect()
    }
  }
  const onVisibilityChange = () => {
    if (!document.hidden && enabled.value && !ws) {
      clearReconnectTimer()
      retryAttempt = 0
      connect()
    }
  }

  onMounted(() => {
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibilityChange)
    if (enabled.value) connect()
  })

  onBeforeUnmount(() => {
    disposed = true
    window.removeEventListener('focus', onWindowFocus)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    disconnectSocket()
  })

  return {
    sessionId,
    enabled,
    port,
    status,
    mcpClients,
    busyCount,
    recentActivity,
    configJson,
    hasLocalEntryPath,
    setEnabled,
    setPort,
    reconnectNow,
    clearActivity,
  }
}

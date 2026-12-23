<script setup lang="ts">
/**
 * MCP 连接状态监控、端口配置与客户端 JSON 配置一键复制弹窗内容面板。
 * 供 `StudioDialogs.vue` 在 `modal === 'mcp'` 时挂载呈现。
 */

import { computed, ref, watch } from 'vue'
import { useEditorContext } from '../../editor/state/editorContext'
import Icon from '../common/Icon.vue'

const { shell, mcp } = useEditorContext()

const portInput = ref(String(mcp.port.value))
const copied = ref(false)
let copiedTimer = 0

watch(
  () => mcp.port.value,
  next => {
    portInput.value = String(next)
  },
)

const statusMeta = computed(() => {
  switch (mcp.status.value) {
    case 'connected':
      return {
        label: mcp.mcpClients.value > 1 ? `已连接（${mcp.mcpClients.value} 个客户端）` : '已连接',
        tone: 'ok',
        detail: `已通过 ws://127.0.0.1:${mcp.port.value} 与本地 MCP Server 建立双向联动`,
      }
    case 'connecting':
      return {
        label: '正在连接…',
        tone: 'warn',
        detail: `正在尝试连接 ws://127.0.0.1:${mcp.port.value}`,
      }
    case 'waiting':
      return {
        label: '等待 MCP 服务',
        tone: 'warn',
        detail: `桥接已开启，等待本地 AI 客户端拉起 MCP Server（ws://127.0.0.1:${mcp.port.value}）`,
      }
    default:
      return {
        label: '已关闭',
        tone: 'muted',
        detail: '本地 MCP 桥接未启用；打开下方开关后即可允许 AI 客户端操控当前画布',
      }
  }
})

function toggleEnabled(): void {
  mcp.setEnabled(!mcp.enabled.value)
}

function applyPort(): void {
  const parsed = Number(portInput.value.trim())
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
    portInput.value = String(mcp.port.value)
    shell.notify('端口号需为 1024 ~ 65535 之间的整数')
    return
  }
  if (parsed !== mcp.port.value) {
    mcp.setPort(parsed)
    shell.notify(`已切换本地 MCP 桥接端口至 ${parsed}`)
  }
}

async function copyConfig(): Promise<void> {
  try {
    await navigator.clipboard.writeText(mcp.configJson.value)
    copied.value = true
    if (copiedTimer) window.clearTimeout(copiedTimer)
    copiedTimer = window.setTimeout(() => {
      copied.value = false
      copiedTimer = 0
    }, 1800)
    shell.notify('已复制 MCP 客户端配置 JSON')
  } catch {
    shell.notify('剪贴板写入失败，请手动选中下方 JSON 复制')
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}
</script>

<template>
  <div class="mcp-dialog-body">
    <section class="mcp-status-card" :class="`is-${statusMeta.tone}`">
      <div class="mcp-status-row">
        <div class="mcp-status-title">
          <span class="mcp-dot" :class="{ pulsing: mcp.busyCount.value > 0 }" />
          <strong>{{ statusMeta.label }}</strong>
          <code class="session-chip">{{ mcp.sessionId }}</code>
        </div>
        <button
          type="button"
          class="mcp-switch"
          role="switch"
          :aria-checked="mcp.enabled.value"
          :class="{ active: mcp.enabled.value }"
          @click="toggleEnabled"
        >
          <span class="mcp-switch-thumb" />
          <span class="mcp-switch-label">{{ mcp.enabled.value ? '已启用' : '已关闭' }}</span>
        </button>
      </div>
      <p class="mcp-status-detail">{{ statusMeta.detail }}</p>

      <div class="mcp-port-bar">
        <label class="mcp-port-field">
          <span>本地桥接端口</span>
          <input
            v-model="portInput"
            type="text"
            inputmode="numeric"
            maxlength="5"
            aria-label="MCP 本地桥接端口"
            @keydown.enter="applyPort"
            @blur="applyPort"
          />
        </label>
        <button type="button" class="mcp-secondary-btn" @click="mcp.reconnectNow()">
          <Icon name="reset" :size="13" />
          <span>立即重连</span>
        </button>
      </div>
    </section>

    <section class="mcp-config-section">
      <div class="mcp-section-head">
        <div>
          <h3>客户端配置（stdio）</h3>
          <small>
            {{
              mcp.hasLocalEntryPath
                ? '已自动填充当前仓库 MCP 入口路径，适用于 Antigravity / Cursor / Claude Desktop'
                : '请先将占位路径替换为本机 Starry 仓库路径，适用于 Antigravity / Cursor / Claude Desktop'
            }}
          </small>
        </div>
        <button type="button" class="mcp-copy-btn" :class="{ copied }" @click="copyConfig">
          <Icon :name="copied ? 'check' : 'copy'" :size="13" />
          <span>{{ copied ? '已复制' : '一键复制 JSON' }}</span>
        </button>
      </div>

      <pre class="mcp-code-block"><code>{{ mcp.configJson.value }}</code></pre>
      <p class="mcp-build-tip">
        首次使用前请在仓库根目录执行 <code>pnpm mcp:build</code> 编译服务端产物；配置完成后由 AI 客户端按 stdio 自动拉起。
      </p>
    </section>

    <section class="mcp-activity-section">
      <div class="mcp-section-head">
        <h3>最近调用记录</h3>
        <button
          v-if="mcp.recentActivity.value.length > 0"
          type="button"
          class="mcp-clear-btn"
          @click="mcp.clearActivity()"
        >
          清空
        </button>
      </div>

      <div v-if="mcp.recentActivity.value.length === 0" class="mcp-activity-empty">
        暂无 MCP 工具调用记录；AI 接入后将实时显示每次构图、校验与 WebGPU 截图操作。
      </div>
      <ul v-else class="mcp-activity-list">
        <li
          v-for="item in mcp.recentActivity.value.slice(0, 8)"
          :key="item.id"
          class="mcp-activity-item"
          :class="{ failed: !item.ok }"
        >
          <span class="act-dot" />
          <code class="act-method">{{ item.method }}</code>
          <span v-if="item.error" class="act-error" :title="item.error">{{ item.error }}</span>
          <span class="act-meta">{{ item.durationMs }}ms · {{ formatTime(item.timestamp) }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.mcp-dialog-body {
  display: grid;
  gap: 14px;
  margin-top: 12px;
}

.mcp-status-card {
  display: grid;
  gap: 8px;
  padding: 12px 13px;
  border-radius: var(--radius-md);
  background: var(--surface);
  border: 1px solid var(--border);
}
.mcp-status-card.is-ok {
  border-color: rgba(46, 229, 157, 0.34);
  background: linear-gradient(180deg, rgba(16, 32, 34, 0.72) 0%, rgba(15, 22, 34, 0.9) 100%);
}
.mcp-status-card.is-warn {
  border-color: rgba(246, 189, 75, 0.3);
}

.mcp-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.mcp-status-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 13px;
  color: var(--text-1);
}

.mcp-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}
.is-ok .mcp-dot {
  background: var(--ok);
  box-shadow: 0 0 9px rgba(46, 229, 157, 0.75);
}
.is-warn .mcp-dot {
  background: var(--warn);
  box-shadow: 0 0 8px rgba(246, 189, 75, 0.55);
}
.mcp-dot.pulsing {
  animation: mcp-pulse 1s ease-in-out infinite;
}
@keyframes mcp-pulse {
  0%,
  100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.35);
    opacity: 0.65;
  }
}

.session-chip {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(7, 10, 16, 0.85);
  border: 1px solid var(--border);
  color: var(--text-2);
  font: 10px/16px var(--mono);
}

.mcp-status-detail {
  margin: 0 !important;
  font-size: 11.5px !important;
  line-height: 1.5 !important;
  color: var(--text-2);
}

.mcp-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 2px 9px 2px 4px;
  border-radius: 999px;
  background: #070a10;
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 560;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease,
    color 0.14s ease;
}
.mcp-switch.active {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ebfcff;
}
.mcp-switch-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--text-3);
  transition: background-color 0.14s ease;
}
.mcp-switch.active .mcp-switch-thumb {
  background: var(--accent);
  box-shadow: 0 0 8px rgba(56, 232, 255, 0.6);
}

.mcp-port-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-subtle);
}

.mcp-port-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
  color: var(--text-2);
}
.mcp-port-field input {
  width: 78px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border-strong);
  background: #070a10;
  color: var(--text-1);
  font: 11.5px var(--mono);
}

.mcp-secondary-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--border);
  background: var(--raised);
  color: var(--text-1);
  font-size: 11px;
}
.mcp-secondary-btn:hover {
  border-color: var(--accent-border);
  color: #ffffff;
}

.mcp-config-section,
.mcp-activity-section {
  display: grid;
  gap: 8px;
}

.mcp-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.mcp-section-head h3 {
  font-size: 12.5px;
  font-weight: 620;
  color: var(--text-1);
}
.mcp-section-head small {
  display: block;
  margin-top: 2px;
  font-size: 10.5px;
  color: var(--text-3);
  line-height: 1.4;
}

.mcp-copy-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  background: linear-gradient(135deg, #4df0ff 0%, #1ec8e8 100%);
  color: #04131c;
  font-size: 11.5px;
  font-weight: 660;
}
.mcp-copy-btn.copied {
  background: linear-gradient(135deg, #47f0ad 0%, #24c989 100%);
}

.mcp-code-block {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: #060910;
  border: 1px solid var(--border);
  color: #d6ecff;
  font: 11px/1.55 var(--mono);
  overflow-x: auto;
  max-height: 180px;
  user-select: all;
}

.mcp-build-tip {
  margin: 0 !important;
  font-size: 11px !important;
  line-height: 1.5 !important;
  color: var(--text-3) !important;
}
.mcp-build-tip code {
  padding: 1px 5px;
  border-radius: 3px;
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--accent-strong);
  font: 10.5px var(--mono);
}

.mcp-clear-btn {
  font-size: 11px;
  color: var(--text-3);
  padding: 2px 6px;
  border-radius: var(--radius-xs);
}
.mcp-clear-btn:hover {
  color: var(--text-1);
  background: var(--surface);
}

.mcp-activity-empty {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px dashed var(--border);
  color: var(--text-3);
  font-size: 11px;
  line-height: 1.5;
}

.mcp-activity-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
  max-height: 148px;
  overflow-y: auto;
}

.mcp-activity-item {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: var(--radius-xs);
  background: rgba(10, 15, 24, 0.85);
  border: 1px solid var(--border-subtle);
  font-size: 11px;
  min-width: 0;
}
.mcp-activity-item.failed {
  border-color: rgba(248, 113, 113, 0.35);
  background: rgba(69, 17, 23, 0.32);
}

.act-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--ok);
}
.mcp-activity-item.failed .act-dot {
  background: #f87171;
}

.act-method {
  color: #e6f4ff;
  font: 10.5px var(--mono);
  flex-shrink: 0;
}

.act-error {
  color: #fca5a5;
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.act-meta {
  margin-left: auto;
  flex-shrink: 0;
  color: var(--text-3);
  font: 10px var(--mono);
}
</style>

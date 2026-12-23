/**
 * 全局注册 Vue 自定义指令的类型声明扩展。
 * 供 `vue-tsc` 在所有单文件组件模板中对全局 `v-tip` 指令执行严格类型检查。
 */

import type { UiTipValue } from '@starry/node-canvas'
import type { ObjectDirective } from 'vue'

declare module 'vue' {
  export interface GlobalDirectives {
    vTip: ObjectDirective<HTMLElement, UiTipValue>
  }
}

declare global {
  /** 由 Vite 在本地 dev 模式注入的 `@starry/mcp-server` 入口脚本路径（生产构建为空字符串）。 */
  const __STARRY_MCP_ENTRY__: string
}

export {}

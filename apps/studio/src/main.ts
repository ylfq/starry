/**
 * 应用启动入口。
 * 检测当前浏览器环境是否支持原生 WebGPU 适配器：支持时初始化全局唯一 `GPUService` 并挂载工作室应用，
 * 否则展示环境引导页面 `UnsupportedPage`。
 */

import { configureTooltipClipSelectors, vTip } from '@starry/node-canvas'
import { createApp } from 'vue'
import './style.css'
import App from './App.vue'
import UnsupportedPage from './components/shell/UnsupportedPage.vue'
import { GPUService, gpuServiceKey } from './gpu'

configureTooltipClipSelectors(['.graph-surface', '.properties', '.node-list', '.showcase-page'])

/** 检测当前安全上下文是否可成功申请 WebGPU 图形适配器。 */
async function detectAdapter(): Promise<GPUAdapter | null> {
  if (!window.isSecureContext || !navigator.gpu) return null
  try {
    return await navigator.gpu.requestAdapter()
  } catch {
    return null
  }
}

const adapter = await detectAdapter()
if (adapter) {
  const gpu = new GPUService()
  void gpu.init().catch(() => {
    void gpu.ctx.recover()
  })
  const app = createApp(App)
  app.directive('tip', vTip)
  app.provide(gpuServiceKey, gpu)
  app.mount('#app')
} else {
  createApp(UnsupportedPage).mount('#app')
}

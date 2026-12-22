<script setup lang="ts">
/**
 * WebGPU 设备丢失、自动恢复中与恢复失败提示遮罩层。
 * 发生显卡重置时提示用户文档与参数安全保留，并在自动重试耗尽后提供手动重连入口。
 */

import type { GPUStatus } from '../../gpu/types'

defineProps<{
  status: GPUStatus
  statusLabel: string
}>()

const emit = defineEmits<{
  retry: []
}>()
</script>

<template>
  <div class="gpu-overlay" role="alertdialog" aria-modal="true" :aria-label="statusLabel">
    <div class="gpu-overlay-card">
      <h2>{{ status === 'failed' ? '图形设备恢复失败' : '显卡已重置，正在恢复…' }}</h2>
      <p>
        {{
          status === 'failed'
            ? '连续多次重建 WebGPU 设备未成功。文档与参数均已安全保留，可尝试手动重新连接显卡。'
            : '正在重新初始化渲染器并恢复所有画布与着色器管线，节点图数据不会丢失。'
        }}
      </p>
      <button v-if="status === 'failed'" class="primary retry-btn" @click="emit('retry')">重试连接显卡</button>
    </div>
  </div>
</template>

<style scoped>
.gpu-overlay {
  position: fixed;
  inset: 0;
  z-index: 35;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(4, 7, 13, 0.88);
}
.gpu-overlay-card {
  width: min(420px, 100%);
  padding: 24px 26px;
  border-radius: var(--radius-lg);
  background: #0d1320;
  border: 1px solid var(--border-strong);
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.78);
}
.gpu-overlay-card h2 {
  font-size: 18px;
}
.gpu-overlay-card p {
  margin-top: 10px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-2);
}
.retry-btn {
  margin-top: 16px;
  padding: 8px 16px;
  font-size: 12.5px;
}
</style>

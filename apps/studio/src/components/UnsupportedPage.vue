<script setup lang="ts">
/**
 * WebGPU 环境不满足时的引导页面。
 * 区分「非安全上下文（非 localhost / HTTPS）」与「浏览器或显卡驱动不支持 WebGPU」两种场景给出排障指引。
 */

const baseUrl = import.meta.env.BASE_URL
const insecure = !window.isSecureContext
const currentOrigin = window.location.origin
const localhostUrl = (() => {
  const port = window.location.port ? `:${window.location.port}` : ''
  return `http://localhost${port}${window.location.pathname}${window.location.search}`
})()

const browsers: readonly [string, string][] = [
  ['Chrome / Edge', '113 及以上（桌面端与 Android）'],
  ['Safari', '18 及以上（macOS / iOS / iPadOS）'],
  ['Firefox', '141 及以上（Windows，其他平台按版本逐步开放）'],
]
</script>

<template>
  <main class="unsupported-shell">
    <section class="unsupported-card" role="alert">
      <header class="unsupported-brand">
        <img :src="baseUrl + 'favicon.svg'" width="36" height="36" alt="" />
        <div class="wordmark">
          <strong>繁星</strong>
          <small>STARRY</small>
        </div>
      </header>

      <template v-if="insecure">
        <h1>需要安全上下文才能启用 WebGPU</h1>
        <p class="lead">
          浏览器仅在 <code>localhost</code> 或 <code>HTTPS</code> 连接下开放 <code>navigator.gpu</code>。当前页面通过非安全连接（<code>{{
            currentOrigin
          }}</code>）访问，无法创建图形设备。
        </p>
        <div class="hint-box">
          <strong>解决方法</strong>
          <ul>
            <li>
              在同一台电脑上改用本地回环地址访问：<a :href="localhostUrl">{{ localhostUrl }}</a>
            </li>
            <li>若通过局域网或远程地址访问，请为开发服务器或反向代理配置 HTTPS 证书。</li>
          </ul>
        </div>
      </template>

      <template v-else>
        <h1>当前浏览器或显卡环境不支持 WebGPU</h1>
        <p class="lead">
          繁星（Starry）使用全 GPU 渲染管线（WGSL 着色器与计算着色器）统一驱动主预览、节点缩略图、实时读数与纹理导出，不再提供
          WebGL 2 或 CPU 软件回退。
        </p>
        <div class="hint-box">
          <strong>支持的浏览器环境</strong>
          <dl class="browser-list">
            <div v-for="[name, version] in browsers" :key="name" class="browser-row">
              <dt>{{ name }}</dt>
              <dd>{{ version }}</dd>
            </div>
          </dl>
          <p class="sub-note">若浏览器版本已满足要求，请检查系统设置与浏览器「使用图形加速」选项是否开启，并更新显卡驱动。</p>
        </div>
      </template>
    </section>
  </main>
</template>

<style scoped>
.unsupported-shell {
  min-height: 100vh;
  min-height: 100dvh;
  display: grid;
  place-items: center;
  padding: 24px;
  background:
    radial-gradient(circle at 50% 0%, rgba(56, 232, 255, 0.14) 0%, transparent 55%),
    var(--canvas);
}
.unsupported-card {
  width: min(560px, 100%);
  padding: 30px 32px;
  border-radius: var(--radius-lg);
  background: #0d1320;
  border: 1px solid var(--border-strong);
  box-shadow: 0 26px 76px rgba(0, 0, 0, 0.75);
}
.unsupported-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  padding-bottom: 20px;
  margin-bottom: 22px;
  border-bottom: 1px solid var(--border);
}
.unsupported-brand img {
  border-radius: 9px;
}
h1 {
  font-size: 21px;
  line-height: 1.35;
  font-weight: 660;
  color: var(--text-1);
}
.lead {
  margin-top: 12px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
}
code {
  font: 12px var(--mono);
  padding: 1px 5px;
  border-radius: 4px;
  background: #070a10;
  border: 1px solid var(--border);
  color: var(--accent-strong);
}
.hint-box {
  margin-top: 20px;
  padding: 16px 18px;
  border-radius: var(--radius-md);
  background: var(--surface);
  border: 1px solid var(--border);
}
.hint-box > strong {
  display: block;
  font-size: 12px;
  color: var(--text-1);
  margin-bottom: 10px;
}
ul {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 8px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-2);
}
a {
  color: var(--accent);
  font-family: var(--mono);
  font-size: 12px;
  text-decoration: none;
  border-bottom: 1px dashed var(--accent-border);
}
a:hover {
  border-bottom-style: solid;
}
.browser-list {
  margin: 0;
  display: grid;
  gap: 7px;
}
.browser-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border-subtle);
}
.browser-row:last-child {
  border-bottom: 0;
}
dt {
  font-family: var(--mono);
  color: var(--text-1);
}
dd {
  margin: 0;
  color: var(--text-2);
  text-align: right;
}
.sub-note {
  margin-top: 12px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-3);
}
</style>

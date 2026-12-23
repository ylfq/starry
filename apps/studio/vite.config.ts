import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1]
const pagesBasePath = process.env.PAGES_BASE_PATH
const base =
  pagesBasePath !== undefined
    ? `${pagesBasePath.replace(/\/+$/, '')}/`
    : process.env.GITHUB_ACTIONS
      ? `/${repoName || 'starry'}/`
      : '/'

const studioDir = path.dirname(fileURLToPath(import.meta.url))
const localMcpEntry = path.resolve(studioDir, '../../packages/mcp-server/dist/index.js')

export default defineConfig(({ command }) => ({
  base,
  plugins: [vue()],
  define: {
    // 仅在本地 dev 模式注入本机 MCP Server 入口路径，生产构建置空以避免泄露构建机目录结构
    __STARRY_MCP_ENTRY__: JSON.stringify(command === 'serve' ? localMcpEntry : ''),
  },
  optimizeDeps: {
    exclude: ['@starry/mcp-server', '@starry/node-canvas', '@starry/type-solver'],
  },
}))

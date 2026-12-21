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

export default defineConfig({
  base,
  plugins: [vue()],
  optimizeDeps: {
    exclude: ['@starry/node-canvas', '@starry/type-solver'],
  },
})

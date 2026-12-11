import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1]

export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? `/${repoName || 'starry'}/` : '/',
  plugins: [vue()],
  optimizeDeps: {
    exclude: ['@starry/node-canvas', '@starry/type-solver'],
  },
})

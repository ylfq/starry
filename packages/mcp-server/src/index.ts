#!/usr/bin/env node
/**
 * 繁星（Starry）MCP Server stdio 命令行入口。
 *
 * 注意：stdio 模式下 `stdout` 仅承载 MCP JSON-RPC 协议帧，全部诊断日志一律输出至 `stderr`。
 */

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StudioBridge } from './bridge.js'
import { DEFAULT_MCP_BRIDGE_PORT } from './protocol.js'
import { createStarryMcpServer } from './server.js'

interface CliConfig {
  readonly port: number
  readonly allowOrigins: readonly string[]
  readonly showHelp: boolean
}

function parsePort(raw: string | undefined): number {
  if (!raw) return DEFAULT_MCP_BRIDGE_PORT
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
    process.stderr.write(
      `[starry-mcp] Invalid port "${raw}" (must be an integer between 1024 and 65535); falling back to ${DEFAULT_MCP_BRIDGE_PORT}.\n`,
    )
    return DEFAULT_MCP_BRIDGE_PORT
  }
  return parsed
}

function parseArgs(argv: readonly string[]): CliConfig {
  let port = parsePort(process.env.STARRY_MCP_PORT)
  const allowOrigins: string[] = (process.env.STARRY_MCP_ALLOW_ORIGIN ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
  let showHelp = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      showHelp = true
    } else if (arg === '--port' || arg === '-p') {
      port = parsePort(argv[++i])
    } else if (arg?.startsWith('--port=')) {
      port = parsePort(arg.slice('--port='.length))
    } else if (arg === '--allow-origin') {
      const origin = argv[++i]?.trim()
      if (origin) allowOrigins.push(origin)
    } else if (arg?.startsWith('--allow-origin=')) {
      const origin = arg.slice('--allow-origin='.length).trim()
      if (origin) allowOrigins.push(origin)
    }
  }

  return { port, allowOrigins, showHelp }
}

function printHelp(): void {
  process.stderr.write(
    [
      'Starry Studio MCP Server (stdio + local Studio WebSocket bridge)',
      '',
      'Usage:',
      '  starry-mcp [--port <port>] [--allow-origin <origin>]',
      '',
      'Options:',
      `  -p, --port <port>            Local WebSocket bridge port on 127.0.0.1 (default: ${DEFAULT_MCP_BRIDGE_PORT}, env: STARRY_MCP_PORT)`,
      '  --allow-origin <origin>      Additional allowed browser Origin header (repeatable, env: STARRY_MCP_ALLOW_ORIGIN)',
      '  -h, --help                   Show this help message',
      '',
    ].join('\n'),
  )
}

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2))
  if (config.showHelp) {
    printHelp()
    process.exit(0)
  }

  const bridge = new StudioBridge({
    port: config.port,
    allowOrigins: config.allowOrigins,
  })
  await bridge.start()

  const server = createStarryMcpServer(bridge)
  const transport = new StdioServerTransport()
  await server.connect(transport)
  process.stderr.write(`[starry-mcp] MCP stdio server ready (bridge ws://127.0.0.1:${bridge.port}).\n`)

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    process.stderr.write(`[starry-mcp] Shutting down (${signal})...\n`)
    try {
      await server.close()
    } catch {
      /* 忽略关闭异常 */
    }
    try {
      await bridge.close()
    } catch {
      /* 忽略关闭异常 */
    }
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.stdin.on('end', () => void shutdown('stdin-end'))
  process.stdin.on('close', () => void shutdown('stdin-close'))
}

main().catch(err => {
  process.stderr.write(`[starry-mcp] Fatal startup error: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`)
  process.exit(1)
})

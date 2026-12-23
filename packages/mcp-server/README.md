# `@starry/mcp-server`

繁星（Starry）Model Context Protocol（MCP）stdio 服务端与本地 Studio 实时桥接子包。

## 工作原理

1. AI 客户端（Antigravity / Cursor / Claude Desktop 等）以 **stdio** 方式启动 `packages/mcp-server/dist/index.js`；
2. 服务端自动在回环地址 `ws://127.0.0.1:17420` 启动本地 WebSocket 桥接（多客户端同时运行时自动切换为 Hub + Relay 共享同一端口，无端口冲突）；
3. 浏览器打开繁星 Studio 页面后自动（或在右上角「MCP」弹窗内手动开启）建立本地桥接，AI 即可实时查询节点规格、构建/编辑/排版节点图、管理自定义聚合节点与材质定义、校验并导出 Three.js TSL 代码，并直接捕获 WebGPU 实时渲染预览图（MCP Image）进行视觉迭代。

## 构建与接入

```sh
pnpm mcp:build
```

标准 MCP 客户端配置示例（亦可在 Studio 顶部栏「MCP」弹窗内一键复制自动填充路径的配置 JSON）：

```json
{
  "mcpServers": {
    "starry": {
      "command": "node",
      "args": ["/path/to/starry/packages/mcp-server/dist/index.js"]
    }
  }
}
```

可通过 `--port <端口号>` 或环境变量 `STARRY_MCP_PORT` 自定义本地桥接端口（默认 `17420`）。

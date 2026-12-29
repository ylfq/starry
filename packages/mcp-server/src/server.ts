/**
 * 繁星（Starry）Model Context Protocol (MCP) 服务端定义。
 * 注册全部工具（Tools）、资源（Resources）与提示词模板（Prompts），通过本地桥接实时驱动浏览器中的 Starry Studio。
 *
 * 范围约束：完整覆盖节点目录、类型系统、图编排、批量构图、自动布局、自定义聚合节点、材质 Uniform/Attribute、
 * 文档校验/导入导出、原生 Three.js TSL 代码生成与 WebGPU 预览截图回传；刻意不包含案例库（Showcase）能力。
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { StudioBridge } from './bridge.js'
import { RENDER_BRIDGE_TIMEOUT_MS, type BridgeMethod, type BridgeMethodMap } from './protocol.js'

const SERVER_NAME = 'starry-studio-mcp'
const SERVER_VERSION = '0.1.0'

const PREVIEW_MODE_ENUM = z.enum(['plane', 'sphere', 'crystal', 'box', 'torus', 'cloth'])
const PREVIEW_CHANNEL_ENUM = z.enum(['target0', 'mrt1', 'mrt2', 'mrt3', 'quad'])
const CAPTURE_CHANNEL_ENUM = z.enum(['target0', 'mrt1', 'mrt2', 'mrt3', 'quad', 'aggregate'])
const TONE_MAPPING_ENUM = z.enum(['none', 'linear', 'reinhard', 'cineon', 'aces', 'agx', 'neutral'])
const DOCUMENT_MODE_ENUM = z.enum(['shader', 'aggregate'])

const sessionIdField = z
  .string()
  .min(1)
  .optional()
  .describe('可选目标浏览器会话 ID（默认作用于当前激活的 Starry Studio 标签页）')

function formatJsonText(data: unknown): string {
  return JSON.stringify(data, null, 2)
}

function okTextResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: formatJsonText(data) }],
  }
}

function errorToolResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  }
}

async function runBridgeTool<M extends BridgeMethod>(
  bridge: StudioBridge,
  method: M,
  params: BridgeMethodMap[M]['params'],
  options?: { sessionId?: string | undefined; timeoutMs?: number | undefined },
) {
  try {
    const result = await bridge.call(method, params, options)
    return okTextResult(result)
  } catch (err) {
    return errorToolResult(err)
  }
}

/** 创建并配置完整的 Starry Studio MCP Server 实例。 */
export function createStarryMcpServer(bridge: StudioBridge): McpServer {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      instructions:
        '繁星（Starry）WebGPU 着色器与程序化材质节点工作台 MCP 服务端。所有操作实时联动当前打开的浏览器 Starry Studio 画布与 WebGPU 渲染器。推荐工作流：先用 search_nodes / get_node_spec 确认精确的 kind、端口键与参数名，再用 build_graph_batch 一次性构建或修改节点图（内置原子 WGSL 类型校验与自动排版），最后调用 capture_preview 获取实时 WebGPU 渲染图进行视觉审查与迭代微调。',
    },
  )

  // ============================================================================
  // 1. 会话与工作台状态（Session & Workspace）
  // ============================================================================

  server.registerTool(
    'list_sessions',
    {
      title: '列出在线 Studio 会话',
      description: '列出当前通过本地 WebSocket 桥接连接到本 MCP 服务的全部浏览器 Starry Studio 会话。',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => {
      try {
        const sessions = await bridge.listSessions()
        return okTextResult({
          bridgePort: bridge.port,
          connectedCount: sessions.length,
          sessions,
        })
      } catch (err) {
        return errorToolResult(err)
      }
    },
  )

  server.registerTool(
    'get_workspace_state',
    {
      title: '获取工作台状态',
      description:
        '获取当前 Starry Studio 工作台的完整状态概览：文档名、模式（shader/aggregate）、钻取面包屑、节点与连线数量、材质输出配置、预览参数、GPU 状态、错误提示以及撤销/重做可用性。',
      inputSchema: {
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ sessionId }) => runBridgeTool(bridge, 'get_workspace_state', {}, { sessionId }),
  )

  // ============================================================================
  // 2. 节点目录与 WGSL 类型系统（Catalog & Type System）
  // ============================================================================

  server.registerTool(
    'search_nodes',
    {
      title: '检索节点目录',
      description:
        '按关键词、领域（io/space/math/surface/shader/aggregate）、子分类或运算符符号（如 +、*、smoothstep、perlin、physical、reroute）检索 Starry 的全部内建节点及自定义聚合节点。',
      inputSchema: {
        query: z.string().optional().describe('检索词：中英文名称、kind、WGSL 函数名或运算符符号'),
        domain: z
          .enum(['io', 'space', 'math', 'surface', 'shader', 'aggregate'])
          .optional()
          .describe('按顶层功能领域筛选'),
        category: z.string().optional().describe('按子分类 ID 或中文名称筛选'),
        mode: DOCUMENT_MODE_ENUM.optional().describe('按编辑模式过滤可用节点（默认跟随当前工作台模式）'),
        limit: z.number().int().min(1).max(200).optional().describe('最大返回条数（默认 60）'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ query, domain, category, mode, limit, sessionId }) =>
      runBridgeTool(bridge, 'search_nodes', { query, domain, category, mode, limit }, { sessionId }),
  )

  server.registerTool(
    'get_node_spec',
    {
      title: '查询节点完整规格',
      description:
        '查询指定节点 kind（支持内建节点如 physicalMaterial、perlinNoise、wgsl.smoothstep 以及自定义节点 agg:<id>）的全部输入/输出端口键与 WGSL 类型、参数范围/默认值及可选多态重载签名。',
      inputSchema: {
        kind: z.string().min(1).describe('节点类型标识（如 standardMaterial、perlinNoise、add、agg:<id>）'),
        signature: z.string().optional().describe('可选重载签名 ID，用于查看该特定签名下的端口与参数'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ kind, signature, sessionId }) =>
      runBridgeTool(bridge, 'get_node_spec', { kind, signature }, { sessionId }),
  )

  server.registerTool(
    'check_connection_compatibility',
    {
      title: '检查连线与端口类型兼容性',
      description:
        '纯只读类型检查：传入 from+to+input 可验证某条候选连线是否满足 WGSL 类型求解约束并获取精确诊断；或传入 nodeId+direction(+portKey) 列出当前画布中所有可与该端口合法连接的异性端口。',
      inputSchema: {
        from: z.string().optional().describe('试连线的上游节点 ID'),
        output: z.string().optional().describe('试连线的上游输出端口键（单输出节点省略）'),
        to: z.string().optional().describe('试连线的下游节点 ID'),
        input: z.string().optional().describe('试连线的下游输入端口键'),
        nodeId: z.string().optional().describe('查询兼容端口时的起线节点 ID'),
        direction: z.enum(['in', 'out']).optional().describe('起线端口方向：in 或 out'),
        portKey: z.string().optional().describe('起线端口键（单输出端口可省略）'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ from, output, to, input, nodeId, direction, portKey, sessionId }) =>
      runBridgeTool(
        bridge,
        'check_connection_compatibility',
        { from, output, to, input, nodeId, direction, portKey },
        { sessionId },
      ),
  )

  // ============================================================================
  // 3. 节点图读取与精细编辑（Graph Inspection & Editing）
  // ============================================================================

  server.registerTool(
    'get_graph',
    {
      title: '读取当前画布节点图',
      description:
        '读取当前活动画布（着色器主图或当前正在编辑的自定义聚合子图）的完整已求解节点列表、端口类型、参数值、连线及可选 GPU 实时标量读数。',
      inputSchema: {
        includeReadouts: z.boolean().optional().describe('是否附带节点实时 GPU 标量读数（默认 true）'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ includeReadouts, sessionId }) =>
      runBridgeTool(bridge, 'get_graph', { includeReadouts }, { sessionId }),
  )

  server.registerTool(
    'add_node',
    {
      title: '添加单个节点',
      description:
        '在当前画布添加一个新节点（支持指定 kind、可选 signature、位置 x/y、uniform/attribute 绑定 refId、aggregateInput 绑定 portKey 以及初始参数 params）。',
      inputSchema: {
        kind: z.string().min(1).describe('节点类型标识（来自 search_nodes）'),
        signature: z.string().optional().describe('可选初始重载签名 ID'),
        x: z.number().optional().describe('画布世界 X 坐标（缺省则放在当前视口中心并自动错位）'),
        y: z.number().optional().describe('画布世界 Y 坐标'),
        refId: z.string().optional().describe('uniform（自定义输入）或 attribute（自定义几何属性）节点绑定的自定义定义 ID 或名称'),
        portKey: z.string().optional().describe('aggregateInput 节点绑定的聚合输入端口键'),
        params: z.record(z.unknown()).optional().describe('可选初始参数键值对覆盖'),
        select: z.boolean().optional().describe('添加后是否选中该节点（默认 true）'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ kind, signature, x, y, refId, portKey, params, select, sessionId }) =>
      runBridgeTool(bridge, 'add_node', { kind, signature, x, y, refId, portKey, params, select }, { sessionId }),
  )

  server.registerTool(
    'remove_nodes',
    {
      title: '删除节点',
      description: '删除指定 ID 的一个或多个节点（自动保护最后一个材质输出节点与聚合输出锚点，并修剪失效下游连线）。',
      inputSchema: {
        nodeIds: z.array(z.string().min(1)).min(1).describe('待删除的节点 ID 列表'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: true },
    },
    async ({ nodeIds, sessionId }) => runBridgeTool(bridge, 'remove_nodes', { nodeIds }, { sessionId }),
  )

  server.registerTool(
    'connect_ports',
    {
      title: '连接节点端口',
      description:
        '在两个节点之间建立连线（若目标输入已有连线会自动替换），并通过严格 WGSL 类型求解器校验；类型不兼容或成环时会拒绝修改并返回精确错误说明。',
      inputSchema: {
        from: z.string().min(1).describe('上游节点 ID'),
        output: z.string().optional().describe('上游输出端口键（多输出节点如 split/voronoiNoise/cameraInfo 必填，单输出节点省略）'),
        to: z.string().min(1).describe('下游节点 ID'),
        input: z.string().min(1).describe('下游输入端口键'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ from, output, to, input, sessionId }) =>
      runBridgeTool(bridge, 'connect_ports', { from, output, to, input }, { sessionId }),
  )

  server.registerTool(
    'disconnect_port',
    {
      title: '断开端口连线',
      description: '断开指定节点输入端口的连线，并自动清理因上游类型回退而失效的下游连线。',
      inputSchema: {
        to: z.string().min(1).describe('目标节点 ID'),
        input: z.string().min(1).describe('目标输入端口键'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ to, input, sessionId }) => runBridgeTool(bridge, 'disconnect_port', { to, input }, { sessionId }),
  )

  server.registerTool(
    'update_node_params',
    {
      title: '批量修改节点参数与签名',
      description:
        '批量修改一个或多个节点的参数值（颜色用 #rrggbb、向量/矩阵用数值数组、内置贴图可用 builtin:checker / builtin:grid / builtin:brushed / builtin:weave）、显式切换可手选多态签名或重置默认值。',
      inputSchema: {
        updates: z
          .array(
            z.object({
              nodeId: z.string().min(1).describe('目标节点 ID'),
              signature: z.string().optional().describe('可选：切换可手选多态节点的目标签名 ID'),
              params: z.record(z.unknown()).optional().describe('待修改的参数键值对'),
              resetDefaults: z.boolean().optional().describe('是否先将该节点恢复默认参数'),
              preview: z.boolean().optional().describe('是否开启/关闭该节点卡片上方缩略图预览'),
            }),
          )
          .min(1)
          .describe('节点更新项列表'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ updates, sessionId }) => runBridgeTool(bridge, 'update_node_params', { updates }, { sessionId }),
  )

  server.registerTool(
    'build_graph_batch',
    {
      title: '原子批量声明式构图',
      description:
        '一次性声明多个节点与连线来构建完整着色器或追加子图。支持用自定义临时别名 ref 在 edges 中互相引用，先整体执行 WGSL 类型求解与严格校验，全部通过后作为单步可撤销事务提交并自动排版与适配视口。强烈推荐在创建复杂材质或重构节点图时优先使用。',
      inputSchema: {
        mode: z
          .enum(['append', 'replace'])
          .describe('append：向当前画布追加节点和连线；replace：以新声明的完整图替换当前活动画布'),
        nodes: z
          .array(
            z.object({
              ref: z.string().optional().describe('临时别名，供本批次 edges 中的 from/to 引用'),
              kind: z.string().min(1).describe('节点类型标识'),
              signature: z.string().optional().describe('可选重载签名 ID'),
              x: z.number().optional().describe('可选显式 X 坐标'),
              y: z.number().optional().describe('可选显式 Y 坐标'),
              refId: z.string().optional().describe('uniform（自定义输入）或 attribute（自定义几何属性）绑定的自定义定义 ID 或名称'),
              portKey: z.string().optional().describe('aggregateInput 绑定的输入端口键'),
              params: z.record(z.unknown()).optional().describe('节点参数覆盖'),
              preview: z.boolean().optional().describe('是否显示节点缩略图'),
            }),
          )
          .describe('要创建的节点声明列表'),
        edges: z
          .array(
            z.object({
              from: z.string().min(1).describe('上游节点 ref 别名或已有真实 nodeId'),
              output: z.string().optional().describe('上游输出端口键（单输出节点省略）'),
              to: z.string().min(1).describe('下游节点 ref 别名或已有真实 nodeId'),
              input: z.string().min(1).describe('下游输入端口键'),
            }),
          )
          .describe('要建立的连线列表'),
        autoLayout: z.boolean().optional().describe('是否自动分层排版（默认 true）'),
        fitView: z.boolean().optional().describe('提交后是否自动缩放画布适配全图（默认 true）'),
        documentName: z.string().optional().describe('可选同时更新当前项目名称'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ mode, nodes, edges, autoLayout, fitView, documentName, sessionId }) =>
      runBridgeTool(
        bridge,
        'build_graph_batch',
        { mode, nodes, edges, autoLayout, fitView, documentName },
        { sessionId },
      ),
  )

  server.registerTool(
    'auto_layout_graph',
    {
      title: '自动分层排版画布',
      description: '对当前画布节点执行拓扑分层与重心防交叉自动排版（考虑节点实际宽高与缩略图高度），避免重叠并可自动适配视口。',
      inputSchema: {
        fitView: z.boolean().optional().describe('排版后是否自动适配视口（默认 true）'),
        horizontalGap: z.number().min(40).max(400).optional().describe('列间距像素（默认 108）'),
        verticalGap: z.number().min(20).max(300).optional().describe('行间距像素（默认 42）'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    async ({ fitView, horizontalGap, verticalGap, sessionId }) =>
      runBridgeTool(bridge, 'auto_layout_graph', { fitView, horizontalGap, verticalGap }, { sessionId }),
  )

  server.registerTool(
    'undo_redo',
    {
      title: '撤销或重做',
      description: '执行当前 Studio 工作台的撤销（undo）或重做（redo）操作。',
      inputSchema: {
        action: z.enum(['undo', 'redo']).describe('undo 撤销 / redo 重做'),
        steps: z.number().int().min(1).max(20).optional().describe('连续步数（默认 1）'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ action, steps, sessionId }) => runBridgeTool(bridge, 'undo_redo', { action, steps }, { sessionId }),
  )

  // ============================================================================
  // 4. 文档生命周期、校验与代码/JSON 导入导出
  // ============================================================================

  server.registerTool(
    'create_document',
    {
      title: '新建空白工作台文档',
      description: '新建空白模板文档（支持撤销回退）：material（常规 3D PBR 着色器）、mrt（4 路 MRT 物理着色器）或 aggregate（独立纯运算自定义节点）。',
      inputSchema: {
        template: z.enum(['material', 'mrt', 'aggregate']).describe('空白起步模板类型'),
        name: z.string().max(60).optional().describe('可选项目名称'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ template, name, sessionId }) => runBridgeTool(bridge, 'create_document', { template, name }, { sessionId }),
  )

  server.registerTool(
    'validate_document',
    {
      title: '严格校验文档与节点图',
      description:
        '使用 Starry 发布版 0.2.0 独立只读严格校验器（DocumentValidator）检查当前文档或传入的 .starry.json 文本：逐节点校验参数/签名/交叉引用、注释框、聚合 DAG 无环性及全图 WGSL 类型求解。',
      inputSchema: {
        documentJson: z.string().optional().describe('可选外部 .starry.json 字符串；省略则校验当前打开的文档'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ documentJson, sessionId }) =>
      runBridgeTool(bridge, 'validate_document', { documentJson }, { sessionId }),
  )

  server.registerTool(
    'export_document_json',
    {
      title: '导出文档 JSON',
      description: '导出当前项目的发布版 0.2.0 `.starry.json` 序列化文本（默认不含大体积 Base64 贴图，可按需开启 includeAssets）。',
      inputSchema: {
        includeAssets: z.boolean().optional().describe('是否内嵌本地上传贴图的 Base64 DataURL（默认 false）'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ includeAssets, sessionId }) =>
      runBridgeTool(bridge, 'export_document_json', { includeAssets }, { sessionId }),
  )

  server.registerTool(
    'import_document_json',
    {
      title: '导入文档 JSON',
      description: '将一份 `.starry.json` 文本经版本规整与全节点严格校验后载入当前 Studio 工作台（支持撤销恢复）。',
      inputSchema: {
        json: z.string().min(2).describe('完整的 .starry.json 文档内容'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ json, sessionId }) => runBridgeTool(bridge, 'import_document_json', { json }, { sessionId }),
  )

  server.registerTool(
    'export_tsl_code',
    {
      title: '导出原生 Three.js TSL 代码',
      description:
        '将当前激活的 3D/MRT 着色器或自定义聚合节点实时编译为自包含的原生 Three.js WebGPU `three/tsl` + `three/webgpu` TypeScript 模块代码并返回源码字符串。',
      inputSchema: {
        targetId: z.string().optional().describe('可选指定输出节点 ID（缺省自动选择当前激活输出）'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ targetId, sessionId }) => runBridgeTool(bridge, 'export_tsl_code', { targetId }, { sessionId }),
  )

  // ============================================================================
  // 5. 材质级 Uniform 与 Attribute 管理
  // ============================================================================

  server.registerTool(
    'list_material_defs',
    {
      title: '列出材质自定义输入与自定义几何属性',
      description:
        '列出当前项目自定义的外部输入（Uniform）与自定义顶点属性（Attribute）以及内置测试贴图 ID（引擎内置的时间、视口、相机、模型与网格几何数据统一由 time / viewportInfo / cameraInfo / modelInfo / geometry / uv 具名节点提供）。',
      inputSchema: {
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ sessionId }) => runBridgeTool(bridge, 'list_material_defs', {}, { sessionId }),
  )

  server.registerTool(
    'manage_material_uniform',
    {
      title: '管理自定义输入（Uniform）',
      description:
        '新增（add）、修改（update）或删除（remove）项目自定义输入（支持全部 19 种 WGSL 数学类型与 4 种纹理类型：texture2d / textureCube / texture3d / texture2dArray）。',
      inputSchema: {
        action: z.enum(['add', 'update', 'remove']).describe('操作类型'),
        id: z.string().optional().describe('update / remove 时必填：目标 Uniform ID'),
        name: z.string().optional().describe('Uniform 标识符名称（如 uRimStrength、uAlbedoMap、uEnvCube）'),
        type: z
          .string()
          .optional()
          .describe('类型键（如 scalar/uv/color/vec4/int/uint/bool/mat2/mat3/mat4/texture2d/textureCube/texture3d/texture2dArray 等）'),
        value: z
          .unknown()
          .optional()
          .describe('Uniform 默认值（标量、布尔、数值数组，或纹理类型时的内置/项目贴图 ID）'),
        colorSpace: z.enum(['srgb', 'linear']).optional().describe('仅纹理类型有效：色彩空间（默认 srgb，3D 默认 linear）'),
        wrap: z.enum(['repeat', 'mirror', 'clamp']).optional().describe('仅 2D / 3D / 2D 数组纹理有效：边缘包裹模式（默认 repeat）'),
        filter: z.enum(['linear', 'nearest']).optional().describe('仅纹理类型有效：采样过滤方式（linear 线性 / nearest 邻近像素风，默认 linear）'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ action, id, name, type, value, colorSpace, wrap, sessionId }) =>
      runBridgeTool(
        bridge,
        'manage_material_uniform',
        { action, id, name, type, value, colorSpace, wrap },
        { sessionId },
      ),
  )

  server.registerTool(
    'manage_material_attribute',
    {
      title: '管理自定义几何属性（Attribute）',
      description: '新增（add）、修改（update）或删除（remove）项目自定义几何属性（支持 12 种 WGSL 顶点属性类型）。',
      inputSchema: {
        action: z.enum(['add', 'update', 'remove']).describe('操作类型'),
        id: z.string().optional().describe('update / remove 时必填：目标 Attribute ID'),
        name: z.string().optional().describe('Attribute 标识符名称（如 aWearMask）'),
        type: z.string().optional().describe('类型键（如 scalar/vec2/color/vec4/int/ivec2/ivec3/ivec4/uint/uvec2/uvec3/uvec4）'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ action, id, name, type, sessionId }) =>
      runBridgeTool(bridge, 'manage_material_attribute', { action, id, name, type }, { sessionId }),
  )

  // ============================================================================
  // 6. 自定义纯运算聚合节点（Aggregate Subgraphs）
  // ============================================================================

  server.registerTool(
    'list_aggregates',
    {
      title: '列出自定义聚合节点',
      description: '列出当前项目及个人库中的全部自定义纯运算聚合节点（含 ID、kind、输入/输出端口与当前钻取状态）。',
      inputSchema: {
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ sessionId }) => runBridgeTool(bridge, 'list_aggregates', {}, { sessionId }),
  )

  server.registerTool(
    'manage_aggregate',
    {
      title: '管理自定义聚合节点',
      description:
        '创建（create）、复制（duplicate）、更新元数据（update_meta）、删除（delete）、钻取进入子图编辑（enter）、退出返回上级画布（exit）或保存到个人库（save_to_library）。',
      inputSchema: {
        action: z
          .enum(['create', 'duplicate', 'update_meta', 'delete', 'enter', 'exit', 'save_to_library'])
          .describe('操作类型'),
        id: z.string().optional().describe('目标自定义节点 ID（create/exit 外必填）'),
        name: z.string().optional().describe('中文名称'),
        en: z.string().optional().describe('英文短标识'),
        description: z.string().optional().describe('节点说明'),
        color: z.string().optional().describe('主题色（#rrggbb）'),
        empty: z.boolean().optional().describe('create 时是否创建空白子图（默认 false 带默认输入输出连线）'),
        enter: z.boolean().optional().describe('create 后是否立即进入该子图画布（默认 true）'),
        toDepth: z.number().int().min(0).optional().describe('exit 时可选返回到面包屑指定层级（0 表示着色器主图）'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({ action, id, name, en, description, color, empty, enter, toDepth, sessionId }) =>
      runBridgeTool(
        bridge,
        'manage_aggregate',
        { action, id, name, en, description, color, empty, enter, toDepth },
        { sessionId },
      ),
  )

  server.registerTool(
    'manage_aggregate_port',
    {
      title: '管理自定义节点接口端口',
      description:
        '为指定自定义聚合节点新增（add）、更新（update）、删除（remove）或重排（move）输入/输出端口，自动同步内外连线与实例默认参数。',
      inputSchema: {
        aggregateId: z.string().min(1).describe('目标自定义聚合节点 ID'),
        direction: z.enum(['input', 'output']).describe('端口方向：input 或 output'),
        action: z.enum(['add', 'update', 'remove', 'move']).describe('操作类型'),
        key: z.string().optional().describe('目标端口键（update/remove/move 必填；add 时为期望初始键）'),
        newKey: z.string().optional().describe('update 时可选重命名端口键'),
        label: z.string().optional().describe('端口显示名称'),
        type: z.string().optional().describe('端口 WGSL 数学类型（如 scalar/vec2/color/vec4 等）'),
        defaultValue: z.unknown().optional().describe('仅 input 端口有效：默认值'),
        previewSource: z
          .enum(['default', 'uv', 'position', 'normal', 'time'])
          .optional()
          .describe('仅 input 端口有效：独立测试台预览模拟信号源'),
        description: z.string().optional().describe('端口语义说明'),
        delta: z.union([z.literal(-1), z.literal(1)]).optional().describe('move 时排序方向：-1 上移 / 1 下移'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({
      aggregateId,
      direction,
      action,
      key,
      newKey,
      label,
      type,
      defaultValue,
      previewSource,
      description,
      delta,
      sessionId,
    }) =>
      runBridgeTool(
        bridge,
        'manage_aggregate_port',
        {
          aggregateId,
          direction,
          action,
          key,
          newKey,
          label,
          type,
          defaultValue,
          previewSource,
          description,
          delta,
        },
        { sessionId },
      ),
  )

  // ============================================================================
  // 7. WebGPU 实时预览控制与视觉截图回传
  // ============================================================================

  server.registerTool(
    'configure_preview',
    {
      title: '配置实时预览视窗',
      description:
        '实时调整 Studio 预览视窗的几何体形态、MRT 检视通道、目标输出节点、聚合输出预览端口、HDR 环境光强度、动画播放/时间点、三维相机角度或画布适配视图。',
      inputSchema: {
        mode: PREVIEW_MODE_ENUM.optional().describe('预览几何体：plane / sphere / crystal / box / torus / cloth'),
        channel: PREVIEW_CHANNEL_ENUM.optional().describe('MRT 检视通道：target0 / mrt1 / mrt2 / mrt3 / quad'),
        outputKind: z.enum(['materialOutput', 'mrtOutput']).optional().describe('当图中同时存在两种输出时切换激活终点'),
        aggregateOutputPort: z.string().optional().describe('自定义节点模式下的当前预览输出端口键'),
        envIntensity: z.number().min(0).max(5).optional().describe('HDR 环境光强度倍率（0 ~ 5）'),
        toneMapping: TONE_MAPPING_ENUM.optional().describe('全局色调映射算法：none / linear / reinhard / cineon / aces / agx / neutral'),
        exposure: z.number().min(0.1).max(8).optional().describe('全局预览曝光倍率（0.1 ~ 8，默认 1）'),
        playing: z.boolean().optional().describe('动画播放开关'),
        seconds: z.number().min(0).optional().describe('跳转到指定动画时间（秒）'),
        yaw: z.number().optional().describe('3D 预览相机水平方位角（弧度）'),
        pitch: z.number().min(-1.45).max(1.45).optional().describe('3D 预览相机俯仰角（弧度）'),
        zoom: z.number().min(0.45).max(2.6).optional().describe('3D 预览相机缩放倍率'),
        resetCamera: z.boolean().optional().describe('是否复位 3D 预览相机视角'),
        fitCanvas: z.boolean().optional().describe('是否使节点画布自动适配全图'),
        sessionId: sessionIdField,
      },
      annotations: { destructiveHint: false },
    },
    async ({
      mode,
      channel,
      outputKind,
      aggregateOutputPort,
      envIntensity,
      toneMapping,
      exposure,
      playing,
      seconds,
      yaw,
      pitch,
      zoom,
      resetCamera,
      fitCanvas,
      sessionId,
    }) =>
      runBridgeTool(
        bridge,
        'configure_preview',
        {
          mode,
          channel,
          outputKind,
          aggregateOutputPort,
          envIntensity,
          toneMapping,
          exposure,
          playing,
          seconds,
          yaw,
          pitch,
          zoom,
          resetCamera,
          fitCanvas,
        },
        { sessionId },
      ),
  )

  server.registerTool(
    'capture_preview',
    {
      title: '捕获 WebGPU 实时渲染预览图',
      description:
        '调用浏览器真实 WebGPU 管线离屏渲染当前材质或指定中间节点，以 MCP Image（PNG）直接返回视觉画面，供 AI 检视着色器外观、光照、纹理与 MRT 通道并继续迭代调优。支持三种模式：3d（默认，带 HDR 环境光与 ToneMapping 的 3D/平面视窗画面）、bake（2D 平面无透视烘焙纹理）、node（单独捕获任意中间节点 nodeId 的可视化输出用于排错）。',
      inputSchema: {
        source: z.enum(['3d', 'bake', 'node']).optional().describe('捕获模式：3d（默认）/ bake / node'),
        width: z.number().int().min(128).max(2048).optional().describe('输出图像宽度像素（默认 512）'),
        height: z.number().int().min(128).max(2048).optional().describe('输出图像高度像素（默认同 width）'),
        mode: PREVIEW_MODE_ENUM.optional().describe('仅 source=3d 时有效：覆盖预览几何体（默认跟随工作台当前几何体）'),
        channel: CAPTURE_CHANNEL_ENUM.optional().describe('MRT 通道或 aggregate 通道（默认跟随工作台当前设置）'),
        nodeId: z.string().optional().describe('source=node 时必填：要检视的中间节点 ID'),
        aggregateOutputPort: z.string().optional().describe('聚合模式下要渲染的输出端口键'),
        seconds: z.number().min(0).optional().describe('渲染时刻（秒，默认跟随当前播放时间）'),
        envIntensity: z.number().min(0).max(5).optional().describe('覆盖 HDR 环境光强度'),
        toneMapping: TONE_MAPPING_ENUM.optional().describe('覆盖色调映射算法（默认跟随全局查看偏好）'),
        exposure: z.number().min(0.1).max(8).optional().describe('覆盖曝光倍率（默认跟随全局查看偏好）'),
        yaw: z.number().optional().describe('仅 source=3d：相机水平角（弧度）'),
        pitch: z.number().min(-1.45).max(1.45).optional().describe('仅 source=3d：相机俯仰角（弧度）'),
        zoom: z.number().min(0.45).max(2.6).optional().describe('仅 source=3d：相机缩放倍率'),
        sessionId: sessionIdField,
      },
      annotations: { readOnlyHint: true },
    },
    async ({
      source,
      width,
      height,
      mode,
      channel,
      nodeId,
      aggregateOutputPort,
      seconds,
      envIntensity,
      toneMapping,
      exposure,
      yaw,
      pitch,
      zoom,
      sessionId,
    }) => {
      try {
        const res = await bridge.call(
          'capture_preview',
          {
            source,
            width,
            height,
            mode,
            channel,
            nodeId,
            aggregateOutputPort,
            seconds,
            envIntensity,
            toneMapping,
            exposure,
            yaw,
            pitch,
            zoom,
          },
          { sessionId, timeoutMs: RENDER_BRIDGE_TIMEOUT_MS },
        )
        return {
          content: [
            {
              type: 'image' as const,
              data: res.base64,
              mimeType: res.mimeType,
            },
            {
              type: 'text' as const,
              text: formatJsonText({
                width: res.width,
                height: res.height,
                source: res.source,
                mode: res.mode,
                channel: res.channel,
                nodeId: res.nodeId,
                seconds: res.seconds,
                activeOutputKind: res.activeOutputKind,
              }),
            },
          ],
        }
      } catch (err) {
        return errorToolResult(err)
      }
    },
  )

  // ============================================================================
  // 8. MCP Resources（工作台实时上下文、文档、节点目录与导出代码）
  // ============================================================================

  server.registerResource(
    'workspace-state',
    'starry://workspace/state',
    {
      title: 'Starry 工作台实时状态',
      description: '当前连接的 Starry Studio 文档模式、节点/连线计数、预览参数与 GPU 状态。',
      mimeType: 'application/json',
    },
    async uri => {
      const data = await bridge.call('get_workspace_state', {})
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: formatJsonText(data) }],
      }
    },
  )

  server.registerResource(
    'document-current',
    'starry://document/current',
    {
      title: '当前文档快照 (.starry.json)',
      description: '当前 Studio 项目的完整发布版 0.1.0 文档 JSON（不含内嵌 Base64 位图）。',
      mimeType: 'application/json',
    },
    async uri => {
      const data = await bridge.call('export_document_json', { includeAssets: false })
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: data.json }],
      }
    },
  )

  server.registerResource(
    'graph-resolved',
    'starry://graph/resolved',
    {
      title: '当前已求解节点图',
      description: '当前活动画布经 WGSL 类型求解器推断后的全部节点、端口类型、参数、连线与实时 GPU 读数。',
      mimeType: 'application/json',
    },
    async uri => {
      const data = await bridge.call('get_graph', { includeReadouts: true })
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: formatJsonText(data) }],
      }
    },
  )

  server.registerResource(
    'catalog-nodes',
    'starry://catalog/nodes',
    {
      title: 'Starry 全量节点目录',
      description: '168 个内建节点与当前可用自定义聚合节点的分类摘要目录。',
      mimeType: 'application/json',
    },
    async uri => {
      const data = await bridge.call('search_nodes', { limit: 200 })
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: formatJsonText(data) }],
      }
    },
  )

  server.registerResource(
    'catalog-node-spec',
    new ResourceTemplate('starry://catalog/node/{kind}', { list: undefined }),
    {
      title: '单个节点完整规格',
      description: '查询指定 kind 节点的输入/输出端口、WGSL 类型约束、参数范围与全部可选重载签名。',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const rawKind = Array.isArray(variables.kind) ? variables.kind[0] : variables.kind
      const kind = decodeURIComponent(String(rawKind ?? ''))
      const data = await bridge.call('get_node_spec', { kind })
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: formatJsonText(data) }],
      }
    },
  )

  server.registerResource(
    'material-defs',
    'starry://material/defs',
    {
      title: '材质级 Uniform 与 Attribute 清单',
      description: '内置引擎 Uniform/Attribute、内置测试贴图及当前项目自定义定义列表。',
      mimeType: 'application/json',
    },
    async uri => {
      const data = await bridge.call('list_material_defs', {})
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: formatJsonText(data) }],
      }
    },
  )

  server.registerResource(
    'aggregates-list',
    'starry://aggregates',
    {
      title: '自定义聚合节点列表',
      description: '当前项目与个人库中的全部自定义纯运算聚合节点及其输入/输出端口接口定义。',
      mimeType: 'application/json',
    },
    async uri => {
      const data = await bridge.call('list_aggregates', {})
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: formatJsonText(data) }],
      }
    },
  )

  server.registerResource(
    'export-tsl',
    'starry://export/tsl',
    {
      title: '原生 Three.js WebGPU TSL 源码',
      description: '实时编译当前激活节点图得到的原生 Three.js TSL TypeScript 模块代码。',
      mimeType: 'text/typescript',
    },
    async uri => {
      const data = await bridge.call('export_tsl_code', {})
      return {
        contents: [{ uri: uri.href, mimeType: 'text/typescript', text: data.code }],
      }
    },
  )

  // ============================================================================
  // 9. MCP Prompts（着色器构建与调试工作流提示词模板）
  // ============================================================================

  server.registerPrompt(
    'create-pbr-material',
    {
      title: '构思并构建 3D PBR 程序化材质',
      description: '引导 AI 按 Starry 最佳实践创建物理 PBR 材质节点图，并通过 WebGPU 实时截图多轮迭代打磨视觉效果。',
      argsSchema: {
        description: z.string().describe('目标材质的视觉描述（例如：风化青铜、熔岩黑曜石、磨砂清漆陶瓷）'),
        geometry: PREVIEW_MODE_ENUM.optional().describe('期望的预览几何体（默认 sphere）'),
        animated: z.enum(['yes', 'no']).optional().describe('是否包含时间驱动动画（默认 no）'),
      },
    },
    async ({ description, geometry, animated }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `请在当前繁星（Starry）Studio 中设计并实现以下 3D PBR 程序化材质：${description}`,
              `推荐预览几何体：${geometry ?? 'sphere'}；是否动态：${animated === 'yes' ? '是（接入 time 节点）' : '否'}。`,
              ``,
              `请按以下步骤执行：`,
              `1. 先调用 get_workspace_state 确认当前状态；如需新建画布可调用 create_document({ template: "material" })。`,
              `2. 使用 search_nodes 与 get_node_spec 确认你计划使用的噪声、色彩、空间、法线与材质节点（standardMaterial 或 physicalMaterial）的精确 kind、端口键和参数范围；严禁臆造端口名或参数名。`,
              `3. 使用 build_graph_batch({ mode: "replace", ..., autoLayout: true, fitView: true }) 一次性搭建完整节点图，确保将材质节点输出接入 materialOutput 的 color 端口；优先利用 3D position 坐标采样三维噪声避免 UV 接缝，并合理驱动 roughness / metalness / normal / emissive 等物理属性。`,
              `4. 调用 configure_preview 切换到合适预览几何体，再调用 capture_preview({ source: "3d", width: 512 }) 查看真实 WebGPU 渲染画面。`,
              `5. 根据渲染图审视层次感、质感细节、高光粗糙度对比与色彩和谐度，使用 update_node_params 或追加节点进行至少一轮视觉精调并再次 capture_preview 确认效果。`,
            ].join('\n'),
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'create-mrt-material',
    {
      title: '构建多渲染目标（MRT）着色器',
      description: '引导 AI 设计带主渲染颜色及附加 G-Buffer / AOV 通道的 4 路 MRT 着色器并分通道视觉验收。',
      argsSchema: {
        description: z.string().describe('材质外观与需要输出的附加 MRT 通道说明（如法线、粗糙度/金属度、自发光掩码等）'),
      },
    },
    async ({ description }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `请在繁星（Starry）Studio 中构建一个多渲染目标（MRT）物理着色器：${description}`,
              ``,
              `执行规范：`,
              `1. 调用 create_document({ template: "mrt" }) 初始化 MRT 工作台，并用 get_node_spec({ kind: "mrtOutput" }) 核对 color、mrt1、mrt2、mrt3 端口及 mrt1Space~mrt3Space 色彩空间参数（数据通道用 linear，颜色通道用 srgb）。`,
              `2. 用 build_graph_batch 搭建完整着色管线，将主物理材质连接至 mrtOutput.color，将各辅助 AOV/数据通道连接至 mrt1 / mrt2 / mrt3。`,
              `3. 先调用 capture_preview({ source: "3d", channel: "quad", width: 512 }) 检视 2×2 四宫格总览，再视需要分别捕获 target0 与独立 MRT 通道确认无黑屏、无裁剪异常。`,
            ].join('\n'),
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'create-custom-aggregate-node',
    {
      title: '构建可复用自定义纯运算节点',
      description: '引导 AI 在纯运算白名单约束下创建可复用自定义聚合节点、配置清晰端口说明并通过测试台预览验收。',
      argsSchema: {
        name: z.string().describe('自定义节点名称（如 FBM 域扭曲、三色条纹生成器）'),
        description: z.string().describe('算法逻辑、期望输入参数与输出结果说明'),
      },
    },
    async ({ name, description }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `请在繁星（Starry）Studio 中创建一个自定义纯运算聚合节点「${name}」：${description}`,
              ``,
              `执行步骤：`,
              `1. 调用 manage_aggregate({ action: "create", name, enter: true }) 创建并进入该自定义节点子图。`,
              `2. 使用 manage_aggregate_port 配置清晰的输入/输出端口（包含合适类型、默认值、中文说明，并为坐标/时间类输入设置 previewSource 如 uv / position / time 以便独立测试台预览）。`,
              `3. 调用 search_nodes({ mode: "aggregate" }) 确认仅使用纯运算白名单节点与 aggregateInput / aggregateOutput 锚点。`,
              `4. 使用 build_graph_batch 搭建子图算法并自动排版，再调用 capture_preview({ source: "3d", mode: "plane", width: 512 }) 检查每个输出端口的可视化结果。`,
            ].join('\n'),
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'debug-and-optimize-graph',
    {
      title: '诊断并优化当前节点图',
      description: '引导 AI 检查当前画布的 WGSL 类型、未连接输入、GPU 报错与中间节点画面，定位根因并修复。',
      argsSchema: {
        goal: z.string().optional().describe('可选用户反馈的问题或优化目标'),
      },
    },
    async ({ goal }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `请全面诊断并优化当前繁星（Starry）Studio 中打开的节点图。${goal ? `重点关注：${goal}` : ''}`,
              ``,
              `诊断流程：`,
              `1. 调用 get_workspace_state、get_graph 和 validate_document 检查是否存在类型错误、GPU 报错或材质输出未连接等问题。`,
              `2. 调用 capture_preview({ source: "3d", width: 512 }) 观察当前整体渲染表现。`,
              `3. 若存在黑屏、过曝、噪点异常或法线翻转，使用 capture_preview({ source: "node", nodeId: "..." }) 按数据流从上游到下游逐节点排查异常节点。`,
              `4. 给出清晰的根因分析，应用精准修复后调用 auto_layout_graph 整理画布，并再次 capture_preview 验证修复结果。`,
            ].join('\n'),
          },
        },
      ],
    }),
  )

  return server
}

/**
 * 繁星（Starry）MCP Server 与浏览器 Studio 工作台之间的零依赖共享协议契约。
 * 供 `@starry/mcp-server`（Node.js）与 `@starry/studio`（浏览器）两端共同引用，严禁引入任何外部或平台依赖。
 */

/** 本地 WebSocket 桥接默认监听端口（仅绑定 `127.0.0.1` 回环地址）。 */
export const DEFAULT_MCP_BRIDGE_PORT = 17420

/** 本地桥接协议版本号。 */
export const MCP_BRIDGE_PROTOCOL_VERSION = 1

/** 默认单次 RPC 超时时间（毫秒）。 */
export const DEFAULT_BRIDGE_TIMEOUT_MS = 25_000

/** WebGPU 截图 / 烘焙等渲染类 RPC 超时时间（毫秒）。 */
export const RENDER_BRIDGE_TIMEOUT_MS = 45_000

/** 浏览器 Studio 会话摘要信息。 */
export interface StudioSessionInfo {
  readonly sessionId: string
  readonly docName: string
  readonly mode: 'shader' | 'aggregate'
  readonly activeAggregateName?: string | undefined
  readonly gpuStatus: string
  readonly url: string
  readonly connectedAt: number
  readonly lastActiveAt: number
  readonly isActive: boolean
}

/** 工作台实时状态概览。 */
export interface WorkspaceStateResult {
  readonly sessionId: string
  readonly docName: string
  readonly docMode: 'shader' | 'aggregate'
  readonly activeMode: 'shader' | 'aggregate'
  readonly activeAggregateId: string | null
  readonly activeAggregateName: string | null
  readonly breadcrumbs: readonly { readonly depth: number; readonly label: string }[]
  readonly nodeCount: number
  readonly edgeCount: number
  readonly selectedNodeId: string
  readonly selectedNodeIds: readonly string[]
  readonly activeOutputKind: string | null
  readonly presentOutputs: readonly string[]
  readonly hasMrtOutput: boolean
  readonly hasVertexOutput: boolean
  readonly materialColorConnected: boolean
  readonly uniformCount: number
  readonly attributeCount: number
  readonly aggregateCount: number
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly gpuStatus: string
  readonly compilingCount: number
  readonly lastError: string
  readonly preview: {
    readonly mode: string
    readonly channel: string
    readonly envIntensity: number
    readonly toneMapping: string
    readonly exposure: number
    readonly aggregateOutputPort: string
    readonly hasTimeNode: boolean
    readonly playing: boolean
    readonly seconds: number
  }
}

/** 节点目录摘要项。 */
export interface CatalogNodeSummary {
  readonly kind: string
  readonly label: string
  readonly en: string
  readonly subtitle: string
  readonly domain: string
  readonly category: string
  readonly description: string
  readonly formula?: string | undefined
  readonly signatureSummary: string
  readonly isPolymorphic: boolean
  readonly allowedInAggregate: boolean
  readonly isAggregate: boolean
}

/** 节点端口规格详情。 */
export interface NodePortSpecInfo {
  readonly key: string
  readonly label: string
  readonly type: string
  readonly wgslType: string
  readonly description?: string | undefined
}

/** 节点参数规格详情。 */
export interface NodeParamSpecInfo {
  readonly key: string
  readonly label: string
  readonly type: string
  readonly valueType?: string | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly options?: readonly { readonly value: string; readonly label: string }[] | undefined
  readonly defaultValue: unknown
  readonly description?: string | undefined
}

/** 节点完整技术规格。 */
export interface NodeSpecResult {
  readonly kind: string
  readonly label: string
  readonly en: string
  readonly subtitle: string
  readonly domain: string
  readonly category: string
  readonly color: string
  readonly description: string
  readonly formula?: string | undefined
  readonly isPolymorphic: boolean
  readonly signatureSelectable: boolean
  readonly allowedInAggregate: boolean
  readonly spatial: boolean
  readonly animated: boolean
  readonly defaultSignatureId: string
  readonly genericClauses: readonly string[]
  readonly selectableSignatures: readonly {
    readonly id: string
    readonly display: string
    readonly inputs: readonly NodePortSpecInfo[]
    readonly outputs: readonly NodePortSpecInfo[]
  }[]
  readonly activeSignature: {
    readonly id: string
    readonly display: string
    readonly inputs: readonly NodePortSpecInfo[]
    readonly outputs: readonly NodePortSpecInfo[]
    readonly params: readonly NodeParamSpecInfo[]
  }
}

/** 节点图内单个节点序列化结果。 */
export interface GraphNodeInfo {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly x: number
  readonly y: number
  readonly signature: string
  readonly rawSignature?: string | undefined
  readonly params: Record<string, unknown>
  readonly preview?: boolean | undefined
  readonly previewShape?: string | undefined
  readonly inputs: readonly (NodePortSpecInfo & { readonly connected: boolean })[]
  readonly outputs: readonly NodePortSpecInfo[]
  readonly readout?: string | undefined
}

/** 节点图连线序列化结果。 */
export interface GraphEdgeInfo {
  readonly from: string
  readonly output?: string | undefined
  readonly to: string
  readonly input: string
}

/** 当前活动画布节点图查询结果。 */
export interface GetGraphResult {
  readonly mode: 'shader' | 'aggregate'
  readonly aggregateId: string | null
  readonly aggregateName: string | null
  readonly resolvedOk: boolean
  readonly resolveError?: string | undefined
  readonly nodes: readonly GraphNodeInfo[]
  readonly edges: readonly GraphEdgeInfo[]
}

/** 批量声明式构图中的单个节点声明。 */
export interface BatchNodeSpec {
  /** 可选临时引用别名，供本次批量建图内的 `edges` 引用（未指定时默认使用数组下标字符串如 `"0"`）。 */
  readonly ref?: string | undefined
  readonly kind: string
  readonly signature?: string | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  /** `uniform` / `attribute` 节点绑定的定义 ID 或名称。 */
  readonly refId?: string | undefined
  /** `aggregateInput` 节点绑定的输入端口键。 */
  readonly portKey?: string | undefined
  readonly params?: Record<string, unknown> | undefined
  readonly preview?: boolean | undefined
}

/** 批量声明式构图中的单条连线声明。 */
export interface BatchEdgeSpec {
  /** 上游节点临时 `ref` 别名或画布中已有的真实 `nodeId`。 */
  readonly from: string
  readonly output?: string | undefined
  /** 下游节点临时 `ref` 别名或画布中已有的真实 `nodeId`。 */
  readonly to: string
  readonly input: string
}

/** 材质级定义列表结果。 */
export interface MaterialDefsResult {
  readonly builtinUniforms: readonly { readonly id: string; readonly name: string; readonly type: string; readonly wgslType: string; readonly label: string }[]
  readonly customUniforms: readonly {
    readonly id: string
    readonly name: string
    readonly type: string
    readonly wgslType: string
    readonly value: unknown
    readonly colorSpace?: 'srgb' | 'linear' | undefined
    readonly wrap?: 'repeat' | 'clamp' | 'mirror' | undefined
    readonly filter?: 'linear' | 'nearest' | undefined
  }[]
  readonly builtinAttributes: readonly { readonly id: string; readonly name: string; readonly type: string; readonly wgslType: string; readonly label: string }[]
  readonly customAttributes: readonly { readonly id: string; readonly name: string; readonly type: string; readonly wgslType: string }[]
  readonly builtinTextures: readonly { readonly id: string; readonly label: string; readonly kind?: string | undefined }[]
}

/** 自定义聚合节点摘要结果。 */
export interface AggregateSummaryInfo {
  readonly id: string
  readonly kind: string
  readonly name: string
  readonly en: string
  readonly description?: string | undefined
  readonly color: string
  readonly scope: 'document' | 'library' | 'both'
  readonly nodeCount: number
  readonly edgeCount: number
  readonly inputs: readonly {
    readonly key: string
    readonly label: string
    readonly type: string
    readonly wgslType: string
    readonly defaultValue?: unknown
    readonly previewSource?: string | undefined
    readonly description?: string | undefined
  }[]
  readonly outputs: readonly {
    readonly key: string
    readonly label: string
    readonly type: string
    readonly wgslType: string
    readonly description?: string | undefined
  }[]
}

/** 截图捕获返回结果。 */
export interface CapturePreviewResult {
  readonly mimeType: 'image/png'
  readonly base64: string
  readonly width: number
  readonly height: number
  readonly source: '3d' | 'bake' | 'node'
  readonly mode?: string | undefined
  readonly channel?: string | undefined
  readonly nodeId?: string | undefined
  readonly seconds: number
  readonly activeOutputKind: string | null
}

/** 全部 Studio <-> MCP Bridge RPC 方法参数与返回类型映射表。 */
export interface BridgeMethodMap {
  get_workspace_state: {
    params: Record<string, never>
    result: WorkspaceStateResult
  }
  search_nodes: {
    params: {
      query?: string | undefined
      domain?: string | undefined
      category?: string | undefined
      mode?: 'shader' | 'aggregate' | undefined
      limit?: number | undefined
    }
    result: {
      readonly mode: 'shader' | 'aggregate'
      readonly total: number
      readonly nodes: readonly CatalogNodeSummary[]
    }
  }
  get_node_spec: {
    params: {
      kind: string
      signature?: string | undefined
    }
    result: NodeSpecResult
  }
  check_connection_compatibility: {
    params: {
      from?: string | undefined
      output?: string | undefined
      to?: string | undefined
      input?: string | undefined
      nodeId?: string | undefined
      portKey?: string | undefined
      direction?: 'in' | 'out' | undefined
    }
    result: {
      readonly ok: boolean
      readonly message: string
      readonly compatiblePorts?: readonly {
        readonly nodeId: string
        readonly nodeKind: string
        readonly nodeLabel: string
        readonly direction: 'in' | 'out'
        readonly portKey?: string | undefined
      }[] | undefined
    }
  }
  get_graph: {
    params: {
      includeReadouts?: boolean | undefined
    }
    result: GetGraphResult
  }
  add_node: {
    params: {
      kind: string
      signature?: string | undefined
      x?: number | undefined
      y?: number | undefined
      refId?: string | undefined
      portKey?: string | undefined
      params?: Record<string, unknown> | undefined
      select?: boolean | undefined
    }
    result: {
      readonly node: GraphNodeInfo
      readonly warnings?: readonly string[] | undefined
    }
  }
  remove_nodes: {
    params: {
      nodeIds: readonly string[]
    }
    result: {
      readonly removedCount: number
      readonly removedIds: readonly string[]
      readonly keptOutput: boolean
      readonly keptAggregateAnchor: boolean
    }
  }
  connect_ports: {
    params: {
      from: string
      output?: string | undefined
      to: string
      input: string
    }
    result: {
      readonly connected: true
      readonly edge: GraphEdgeInfo
      readonly toNodeSignature: string
    }
  }
  disconnect_port: {
    params: {
      to: string
      input: string
    }
    result: {
      readonly disconnected: boolean
      readonly remainingEdgeCount: number
    }
  }
  update_node_params: {
    params: {
      updates: readonly {
        readonly nodeId: string
        readonly signature?: string | undefined
        readonly params?: Record<string, unknown> | undefined
        readonly resetDefaults?: boolean | undefined
        readonly preview?: boolean | undefined
      }[]
    }
    result: {
      readonly updatedNodes: readonly GraphNodeInfo[]
      readonly warnings?: readonly string[] | undefined
    }
  }
  build_graph_batch: {
    params: {
      mode: 'append' | 'replace'
      nodes: readonly BatchNodeSpec[]
      edges: readonly BatchEdgeSpec[]
      autoLayout?: boolean | undefined
      fitView?: boolean | undefined
      documentName?: string | undefined
    }
    result: {
      readonly mode: 'append' | 'replace'
      readonly createdCount: number
      readonly edgeCount: number
      readonly refMap: Record<string, string>
      readonly graph: GetGraphResult
    }
  }
  auto_layout_graph: {
    params: {
      fitView?: boolean | undefined
      horizontalGap?: number | undefined
      verticalGap?: number | undefined
    }
    result: {
      readonly movedCount: number
      readonly bounds: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }
    }
  }
  undo_redo: {
    params: {
      action: 'undo' | 'redo'
      steps?: number | undefined
    }
    result: {
      readonly action: 'undo' | 'redo'
      readonly appliedSteps: number
      readonly canUndo: boolean
      readonly canRedo: boolean
      readonly nodeCount: number
      readonly edgeCount: number
    }
  }
  create_document: {
    params: {
      template: 'material' | 'mrt' | 'aggregate'
      name?: string | undefined
    }
    result: {
      readonly state: WorkspaceStateResult
      readonly graph: GetGraphResult
    }
  }
  validate_document: {
    params: {
      documentJson?: string | undefined
    }
    result: {
      readonly ok: boolean
      readonly reason?: string | undefined
      readonly target: 'current' | 'provided'
      readonly nodeCount?: number | undefined
      readonly edgeCount?: number | undefined
    }
  }
  export_document_json: {
    params: {
      includeAssets?: boolean | undefined
    }
    result: {
      readonly name: string
      readonly version: string
      readonly json: string
    }
  }
  import_document_json: {
    params: {
      json: string
    }
    result: {
      readonly imported: true
      readonly name: string
      readonly conversionNotes: readonly string[]
      readonly state: WorkspaceStateResult
    }
  }
  export_tsl_code: {
    params: {
      targetId?: string | undefined
    }
    result: {
      readonly filename: string
      readonly mode: 'shader' | 'aggregate'
      readonly code: string
    }
  }
  list_material_defs: {
    params: Record<string, never>
    result: MaterialDefsResult
  }
  manage_material_uniform: {
    params: {
      action: 'add' | 'update' | 'remove'
      id?: string | undefined
      name?: string | undefined
      type?: string | undefined
      value?: unknown
      colorSpace?: 'srgb' | 'linear' | undefined
      wrap?: 'repeat' | 'clamp' | 'mirror' | undefined
      filter?: 'linear' | 'nearest' | undefined
    }
    result: {
      readonly action: 'add' | 'update' | 'remove'
      readonly id?: string | undefined
      readonly defs: MaterialDefsResult
    }
  }
  manage_material_attribute: {
    params: {
      action: 'add' | 'update' | 'remove'
      id?: string | undefined
      name?: string | undefined
      type?: string | undefined
    }
    result: {
      readonly action: 'add' | 'update' | 'remove'
      readonly id?: string | undefined
      readonly defs: MaterialDefsResult
    }
  }
  list_aggregates: {
    params: Record<string, never>
    result: {
      readonly activeAggregateId: string | null
      readonly breadcrumbs: readonly { readonly depth: number; readonly label: string }[]
      readonly aggregates: readonly AggregateSummaryInfo[]
    }
  }
  manage_aggregate: {
    params: {
      action: 'create' | 'duplicate' | 'update_meta' | 'delete' | 'enter' | 'exit' | 'save_to_library'
      id?: string | undefined
      name?: string | undefined
      en?: string | undefined
      description?: string | undefined
      color?: string | undefined
      empty?: boolean | undefined
      enter?: boolean | undefined
      toDepth?: number | undefined
    }
    result: {
      readonly action: string
      readonly aggregate?: AggregateSummaryInfo | undefined
      readonly activeAggregateId: string | null
      readonly activeMode: 'shader' | 'aggregate'
      readonly message: string
    }
  }
  manage_aggregate_port: {
    params: {
      aggregateId: string
      direction: 'input' | 'output'
      action: 'add' | 'update' | 'remove' | 'move'
      key?: string | undefined
      newKey?: string | undefined
      label?: string | undefined
      type?: string | undefined
      defaultValue?: unknown
      previewSource?: string | undefined
      description?: string | undefined
      delta?: -1 | 1 | undefined
    }
    result: {
      readonly ok: true
      readonly portKey?: string | undefined
      readonly aggregate: AggregateSummaryInfo
    }
  }
  configure_preview: {
    params: {
      mode?: 'plane' | 'sphere' | 'crystal' | 'box' | 'torus' | 'cloth' | undefined
      channel?: 'target0' | 'mrt1' | 'mrt2' | 'mrt3' | 'quad' | undefined
      outputKind?: 'materialOutput' | 'mrtOutput' | undefined
      aggregateOutputPort?: string | undefined
      envIntensity?: number | undefined
      toneMapping?: 'none' | 'linear' | 'reinhard' | 'cineon' | 'aces' | 'agx' | 'neutral' | undefined
      exposure?: number | undefined
      playing?: boolean | undefined
      seconds?: number | undefined
      yaw?: number | undefined
      pitch?: number | undefined
      zoom?: number | undefined
      resetCamera?: boolean | undefined
      fitCanvas?: boolean | undefined
    }
    result: {
      readonly preview: WorkspaceStateResult['preview']
      readonly activeOutputKind: string | null
    }
  }
  capture_preview: {
    params: {
      source?: '3d' | 'bake' | 'node' | undefined
      width?: number | undefined
      height?: number | undefined
      mode?: 'plane' | 'sphere' | 'crystal' | 'box' | 'torus' | 'cloth' | undefined
      channel?: 'target0' | 'mrt1' | 'mrt2' | 'mrt3' | 'quad' | 'aggregate' | undefined
      nodeId?: string | undefined
      aggregateOutputPort?: string | undefined
      seconds?: number | undefined
      envIntensity?: number | undefined
      toneMapping?: 'none' | 'linear' | 'reinhard' | 'cineon' | 'aces' | 'agx' | 'neutral' | undefined
      exposure?: number | undefined
      yaw?: number | undefined
      pitch?: number | undefined
      zoom?: number | undefined
    }
    result: CapturePreviewResult
  }
}

/** 合法的 Studio Bridge RPC 方法名联合类型。 */
export type BridgeMethod = keyof BridgeMethodMap

/** WebSocket 桥接链路上的全部 JSON 帧结构。 */
export type BridgeWireMessage =
  | {
      readonly type: 'hello'
      readonly protocolVersion: number
      readonly role: 'studio'
      readonly sessionId: string
      readonly docName: string
      readonly mode: 'shader' | 'aggregate'
      readonly activeAggregateName?: string | undefined
      readonly gpuStatus: string
      readonly url: string
    }
  | {
      readonly type: 'hello'
      readonly protocolVersion: number
      readonly role: 'mcp'
      readonly clientId: string
    }
  | {
      readonly type: 'state'
      readonly sessionId: string
      readonly docName: string
      readonly mode: 'shader' | 'aggregate'
      readonly activeAggregateName?: string | undefined
      readonly gpuStatus: string
      readonly focused?: boolean | undefined
    }
  | {
      readonly type: 'bridge_status'
      readonly mcpClients: number
      readonly port: number
    }
  | {
      readonly type: 'list_sessions'
      readonly requestId: string
    }
  | {
      readonly type: 'sessions_result'
      readonly requestId: string
      readonly sessions: readonly StudioSessionInfo[]
    }
  | {
      readonly type: 'request'
      readonly requestId: string
      readonly sessionId?: string | undefined
      readonly method: BridgeMethod
      readonly params: unknown
    }
  | {
      readonly type: 'response'
      readonly requestId: string
      readonly ok: true
      readonly result: unknown
    }
  | {
      readonly type: 'response'
      readonly requestId: string
      readonly ok: false
      readonly error: string
    }
  | {
      readonly type: 'ping'
      readonly ts: number
    }
  | {
      readonly type: 'pong'
      readonly ts: number
    }

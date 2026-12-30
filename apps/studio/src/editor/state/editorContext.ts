/**
 * 工作室业务面板共享的类型安全 `provide/inject` 上下文。
 *
 * 分层边界：
 * - 业务面板（`StudioTopbar`、`WorkspaceHeader`、`NodeLibrary`、`NodeInspector`、`MaterialDefsPanel`、
 *   `AggregatePanel`、`MaterialPreviewPanel`、`StudioDialogs`）直接通过 `useEditorContext()` 订阅所属业务切片，
 *   消除 `App.vue` 上百行透传 prop/emit；
 * - 通用 UI 控件（`GraphCanvas`、`StudioSelect`、`TypedValueEditor`、`ScrubNumberField`、`TupleField`、
 *   `TexturePreview`、`PlaybackTransportBar`、`EnvIntensityControl`、`Showcase*`、`Icon`）继续保持纯 props/emits。
 */

import { inject, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import type {
  GPUStatus,
  PreviewChannel,
  PreviewMode,
  TextureAssetRecord,
  ToneMappingMode,
} from '../../gpu/types'
import type {
  Kind,
  OutputKind,
  TextureColorSpace,
  TextureFilterMode,
  TextureWrapMode,
} from '../../graph'
import type { DocumentState } from '../document/DocumentCodec'
import type { DrivenParamState } from '../inspector/DrivenValues'
import type { McpBridgeState } from '../mcp/useMcpBridge'
import type { FixedPreviewResolution, PreviewResolutionSetting } from '../preview/PreviewShapes'
import type { SceneModelTextureCatalogItem } from '../scene/modelTextureCatalog'
import type { SceneEditorState } from '../scene/useSceneEditor'
import type { GraphEditorState } from './useGraphEditor'
import type { StudioView } from './useStudioView'

/** 移动端单栏模式下的面板页签类型。 */
export type MobileTab = 'library' | 'graph' | 'inspector'

/** 右侧检查器业务页签类型。 */
export type InspectorTab = 'node' | 'material' | 'aggregate'

/** 工作室顶层弹窗模式类型。 */
export type DialogKind = 'help' | 'export' | 'document' | 'mcp' | 'projects'

/** 注入给工作室业务面板的统一上下文接口。 */
export interface StudioEditorContext {
  /** 核心节点图、材质定义与自定义聚合节点编辑器状态切片。 */
  readonly editor: GraphEditorState
  /** 3D 预览场景编辑器状态、多运行时渲染器与工作台往返上下文。 */
  readonly scene: SceneEditorState

  /** 工作台外壳视图、侧栏折叠与弹窗控制状态。 */
  readonly shell: {
    readonly view: Ref<StudioView>
    readonly switchView: (next: StudioView) => void
    readonly mobile: Ref<MobileTab>
    readonly leftCollapsed: Ref<boolean>
    readonly rightCollapsed: Ref<boolean>
    readonly inspectorTab: Ref<InspectorTab>
    readonly pipelineShortBadge: ComputedRef<string>
    readonly hasMrtOutput: ComputedRef<boolean>
    readonly hasVertexOutput: ComputedRef<boolean>
    readonly gpuStatus: ComputedRef<GPUStatus>
    readonly compilingCount: ComputedRef<number>
    readonly openDialog: (kind: DialogKind) => void
    readonly focusLibrary: () => void
    readonly notify: (message: string) => void
  }

  /** 主预览视窗、动画时钟与渲染输出控制状态。 */
  readonly preview: {
    readonly mode: Ref<PreviewMode>
    readonly scenePreviewActive: Ref<boolean>
    readonly previewResolution: Ref<PreviewResolutionSetting>
    readonly exportResolution: Ref<FixedPreviewResolution>
    readonly expanded: Ref<boolean>
    readonly previewChannel: Ref<PreviewChannel>
    readonly envIntensity: Ref<number>
    readonly toneMapping: Ref<ToneMappingMode>
    readonly exposure: Ref<number>
    readonly aggregateOutputPort: Ref<string>
    readonly hasTimeNode: ComputedRef<boolean>
    readonly playing: Ref<boolean>
    readonly seconds: Ref<number>
    readonly lastError: Ref<string>
    readonly activeOutputKind: ComputedRef<OutputKind | 'aggregateOutput' | null>
    readonly presentOutputs: ComputedRef<readonly OutputKind[]>
    readonly materialColorConnected: ComputedRef<boolean>
    readonly play: (state: boolean) => void
    readonly seek: (seconds: number) => void
    readonly selectOutputTarget: (kind: OutputKind) => void
  }

  /** 属性检查器实时读数与工作台高频业务动作。 */
  readonly actions: {
    readonly drivenStates: ComputedRef<Map<string, DrivenParamState>>
    readonly currentIsSpatial: ComputedRef<boolean>
    readonly add: (kind: Kind, signature?: string) => void
    readonly addCommentFrame: () => void
    readonly groupSelectionWithFrame: () => void
    readonly spawnMaterialDefNode: (kind: 'uniform' | 'attribute', refId: string) => void
    readonly spawnAggregateInputNode: (portKey: string) => void
    readonly remove: (hardDelete?: boolean) => void
    readonly resetCurrent: () => void
    readonly uploadAsset: (nodeId: string, paramKey: string, record: TextureAssetRecord) => void
    readonly uploadUniformAsset: (uniformId: string, record: TextureAssetRecord) => void
    readonly selectUniformAsset: (
      uniformId: string,
      assetId: string,
      samplerMeta?: {
        readonly colorSpace?: TextureColorSpace | undefined
        readonly wrap?: TextureWrapMode | undefined
        readonly filter?: TextureFilterMode | undefined
      },
    ) => void
    readonly importSceneTextureAsUniform: (item: SceneModelTextureCatalogItem) => void
    readonly importSceneTexturesBatch: (items: readonly SceneModelTextureCatalogItem[]) => void
    readonly createAggregate: () => void
    readonly enterAggregate: (id: string) => void
    readonly exitAggregate: (toDepth?: number) => void
    readonly spawnAggregate: (id: string) => void
    readonly duplicateAggregate: (id: string) => void
    readonly deleteAggregate: (id: string) => void
    readonly saveAggregateToLibrary: (id: string) => void
    readonly deleteLibraryAggregate: (id: string) => void
    readonly quickAddAggregatePort: (direction: 'input' | 'output') => void
    readonly exportAggregateJson: (aggId: string) => void
    readonly importAggregateJson: (file: File) => Promise<void>
    readonly importDocument: (next: DocumentState) => void
    readonly openProjectById: (id: string, kind?: 'shader' | 'aggregate' | 'scene') => Promise<void>
    readonly createNewSceneProject: () => Promise<void>
    readonly editShaderFromScene: (refId: string) => Promise<void>
    readonly returnToScene: () => Promise<void>
    readonly createNewAggregateDoc: () => void
    readonly createNewMaterialDoc: () => void
    readonly createNewMrtMaterialDoc: () => void
    readonly exportPng: (size: number, toneMapping?: ToneMappingMode) => Promise<void>
    readonly exportMrtZip: (size: number, toneMapping?: ToneMappingMode) => Promise<void>
    readonly exportTsl: () => void
  }

  /** 本地 MCP 桥接实时连接状态、配置生成与调用日志。 */
  readonly mcp: McpBridgeState
}

/** Vue 依赖注入键：工作室业务面板共享上下文。 */
export const editorContextKey: InjectionKey<StudioEditorContext> = Symbol('starry.editorContext')

/** 在业务面板组件中读取工作室编辑器上下文；缺失时抛出明确错误。 */
export function useEditorContext(): StudioEditorContext {
  const ctx = inject(editorContextKey)
  if (!ctx) throw new Error('缺少 StudioEditorContext 上下文')
  return ctx
}

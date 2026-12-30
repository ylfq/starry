/**
 * 统一着色器与自定义聚合节点图编辑器门面组合式函数。
 * 组合文档持久化栈、聚合钻取导航、材质定义命令、聚合接口命令与节点图命令四个独立业务切片。
 */

import type { Graph } from '../../graph'
import { useDocument } from '../document/useDocument'
import { useAggregateCommands } from './useAggregateCommands'
import { useAggregateNavigation } from './useAggregateNavigation'
import { useFrameCommands } from './useFrameCommands'
import { useGraphCommands } from './useGraphCommands'
import { useMaterialDefsCommands } from './useMaterialDefsCommands'

export type { AddNodeOutcome, ConnectOutcome, EditBreadcrumbItem } from './helpers'

/** 组合全部编辑器业务切片并返回统一的响应式状态与命令集合。 */
export function useGraphEditor() {
  let onDocSwitchedImpl: (nextDoc: import('../document/DocumentCodec').DocumentState) => void = () => {}

  const {
    currentProjectId,
    workspaceReady,
    doc,
    saveStatus,
    consumeStartupNotice,
    canUndo,
    canRedo,
    remember,
    endTransaction,
    undo,
    redo,
    openProject,
    createProject,
    persistNow,
  } = useDocument({
    onDocumentSwitched: nextDoc => onDocSwitchedImpl(nextDoc),
  })

  let onGraphSwitchedImpl: (nextGraph: Graph) => void = () => {}

  const navigation = useAggregateNavigation({
    doc,
    onGraphSwitched: nextGraph => onGraphSwitchedImpl(nextGraph),
  })

  const materialDefs = useMaterialDefsCommands({
    doc,
    graph: navigation.graph,
    remember,
  })

  const aggregates = useAggregateCommands({
    doc,
    graph: navigation.graph,
    docAggregates: navigation.docAggregates,
    libraryAggregates: navigation.libraryAggregates,
    availableAggregates: navigation.availableAggregates,
    activeAggregate: navigation.activeAggregate,
    editStack: navigation.editStack,
    remember,
    syncRuntimeRegistry: navigation.syncRuntimeRegistry,
    allDocumentGraphs: navigation.allDocumentGraphs,
    pruneAllDocumentGraphs: navigation.pruneAllDocumentGraphs,
    enterAggregate: navigation.enterAggregate,
  })

  const graphCommands = useGraphCommands({
    doc,
    graph: navigation.graph,
    activeMode: navigation.activeMode,
    activeAggregateId: navigation.activeAggregateId,
    activeAggregate: navigation.activeAggregate,
    docAggregates: navigation.docAggregates,
    availableAggregates: navigation.availableAggregates,
    editStack: navigation.editStack,
    registryTick: navigation.registryTick,
    materialUniforms: materialDefs.materialUniforms,
    materialAttributes: materialDefs.materialAttributes,
    remember,
    endTransaction,
    syncRuntimeRegistry: navigation.syncRuntimeRegistry,
    ensureAggregateInDoc: navigation.ensureAggregateInDoc,
    bindNodeMaterialDef: materialDefs.bindNodeMaterialDef,
    bindNodeAggregateInput: aggregates.bindNodeAggregateInput,
  })

  const frameCommands = useFrameCommands({
    doc,
    graph: navigation.graph,
    activeAggregate: navigation.activeAggregate,
    remember,
    endTransaction,
    clearNodeSelection: () => {
      graphCommands.selected.value = ''
      graphCommands.selectedIds.value = new Set()
    },
  })

  onGraphSwitchedImpl = nextGraph => {
    frameCommands.clearFrameSelection()
    graphCommands.resetSelectionForGraph(nextGraph)
  }

  onDocSwitchedImpl = nextDoc => {
    navigation.editStack.value =
      nextDoc.mode === 'aggregate' && nextDoc.rootAggregateId ? [nextDoc.rootAggregateId] : []
    navigation.syncRuntimeRegistry()
    frameCommands.clearFrameSelection()
    const targetGraph =
      nextDoc.mode === 'aggregate' && nextDoc.rootAggregateId
        ? (nextDoc.aggregates?.find(a => a.id === nextDoc.rootAggregateId)?.graph ?? nextDoc.graph)
        : nextDoc.graph
    graphCommands.resetSelectionForGraph(targetGraph)
  }

  function selectNode(id: string): void {
    if (id) frameCommands.clearFrameSelection()
    graphCommands.select(id)
  }

  function selectManyNodes(ids: readonly string[], primary?: string): void {
    if (ids.length > 0) frameCommands.clearFrameSelection()
    graphCommands.selectMany(ids, primary)
  }

  return {
    currentProjectId,
    workspaceReady,
    doc,
    docMode: navigation.docMode,
    activeMode: navigation.activeMode,
    activeAggregateId: navigation.activeAggregateId,
    activeAggregate: navigation.activeAggregate,
    docAggregates: navigation.docAggregates,
    libraryAggregates: navigation.libraryAggregates,
    availableAggregates: navigation.availableAggregates,
    editBreadcrumbs: navigation.editBreadcrumbs,
    canExitAggregate: navigation.canExitAggregate,
    registryTick: navigation.registryTick,
    graph: navigation.graph,
    materialUniforms: materialDefs.materialUniforms,
    materialAttributes: materialDefs.materialAttributes,
    resolved: graphCommands.resolved,
    frames: frameCommands.frames,
    selectedFrameId: frameCommands.selectedFrameId,
    selectedFrame: frameCommands.selectedFrame,
    selected: graphCommands.selected,
    selectedIds: graphCommands.selectedIds,
    current: graphCommands.current,
    drivenInputs: graphCommands.drivenInputs,
    compatibleNodeSignatures: graphCommands.compatibleNodeSignatures,
    outputNodeCount: graphCommands.outputNodeCount,
    saveStatus,
    consumeStartupNotice,
    canUndo,
    canRedo,
    undo,
    redo,
    endTransaction,
    openProject,
    createProject,
    persistNow,
    replaceDocument: graphCommands.replaceDocument,
    replaceActiveGraph: graphCommands.replaceActiveGraph,
    renameDocument: graphCommands.renameDocument,
    enterAggregate: navigation.enterAggregate,
    exitAggregate: navigation.exitAggregate,
    select: selectNode,
    selectMany: selectManyNodes,
    selectFrame: frameCommands.selectFrame,
    clearFrameSelection: frameCommands.clearFrameSelection,
    createEmptyFrame: frameCommands.createEmptyFrame,
    createFrameAroundSelection: frameCommands.createFrameAroundSelection,
    updateFrameMeta: frameCommands.updateFrameMeta,
    moveFramesAndNodes: frameCommands.moveFramesAndNodes,
    resizeFrame: frameCommands.resizeFrame,
    removeFrame: frameCommands.removeFrame,
    addNode: graphCommands.addNode,
    move: graphCommands.move,
    moveMany: graphCommands.moveMany,
    removeNode: graphCommands.removeNode,
    insertRerouteOnEdge: graphCommands.insertRerouteOnEdge,
    connect: graphCommands.connect,
    disconnect: graphCommands.disconnect,
    compatiblePorts: graphCommands.compatiblePorts,
    togglePreview: graphCommands.togglePreview,
    setNodePreview: graphCommands.setNodePreview,
    togglePreviewShape: graphCommands.togglePreviewShape,
    bindNodeMaterialDef: materialDefs.bindNodeMaterialDef,
    bindNodeAggregateInput: aggregates.bindNodeAggregateInput,
    addMaterialUniform: materialDefs.addMaterialUniform,
    updateMaterialUniform: materialDefs.updateMaterialUniform,
    uploadMaterialUniformAsset: materialDefs.uploadMaterialUniformAsset,
    adoptMaterialUniformAsset: materialDefs.adoptMaterialUniformAsset,
    createMaterialUniformFromAsset: materialDefs.createMaterialUniformFromAsset,
    removeMaterialUniform: materialDefs.removeMaterialUniform,
    addMaterialAttribute: materialDefs.addMaterialAttribute,
    updateMaterialAttribute: materialDefs.updateMaterialAttribute,
    removeMaterialAttribute: materialDefs.removeMaterialAttribute,
    createAggregate: aggregates.createAggregate,
    duplicateAggregate: aggregates.duplicateAggregate,
    updateAggregateMeta: aggregates.updateAggregateMeta,
    deleteAggregate: aggregates.deleteAggregate,
    addAggregatePort: aggregates.addAggregatePort,
    updateAggregatePort: aggregates.updateAggregatePort,
    removeAggregatePort: aggregates.removeAggregatePort,
    moveAggregatePort: aggregates.moveAggregatePort,
    saveAggregateToLibrary: aggregates.saveAggregateToLibrary,
    deleteLibraryAggregate: aggregates.deleteLibraryAggregate,
    importAggregateBundle: aggregates.importAggregateBundle,
    editNodeParam: graphCommands.editNodeParam,
    uploadNodeAsset: graphCommands.uploadNodeAsset,
    setNodeSignature: graphCommands.setNodeSignature,
    resetParams: graphCommands.resetParams,
  }
}

/** 统一编辑器状态实例返回类型。 */
export type GraphEditorState = ReturnType<typeof useGraphEditor>

/**
 * 材质级预定义 `Uniform` 与 `Attribute` CRUD 及画布节点绑定命令切片。
 */

import { computed, type ComputedRef, type Ref } from 'vue'
import {
  adaptUniformValueForType,
  BUILTIN_ATTRIBUTE_NAMES,
  BUILTIN_UNIFORM_NAMES,
  DEFAULT_TEXTURE_FILTER,
  DEFAULT_TEXTURE_WRAP,
  defaultTextureColorSpaceFor,
  defaultUniformValueForType,
  isAttributeMathType,
  isTextureColorSpace,
  isTextureFilterMode,
  isTextureUniformType,
  isTextureWrapMode,
  isUniformValueType,
  nodeSignature,
  pruneInvalidEdges,
  uniqueMaterialDefName,
  type Graph,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformType,
  type MaterialUniformValue,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import { putAssetBlob, putAssetDataUrl } from '../../gpu/assets/AssetBlobStore'
import type { TextureAssetRecord } from '../../gpu/types'
import type { MathType } from '../../math'
import type { DocumentState } from '../document/DocumentCodec'
import { MAX_DOCUMENT_ASSETS, MAX_MATERIAL_DEFS } from '../document/DocumentLimits'
import {
  applyLockedNodeSignature,
  collectReferencedAssetIds,
  makeShortUid,
  pruneUnusedAssetsInDoc,
  sameParamValue,
  syncUniformNodeParams,
} from './helpers'

/** 材质级 Uniform/Attribute 命令切片所需的文档引用与撤销快照回调。 */
export interface MaterialDefsCommandsDeps {
  readonly doc: Ref<DocumentState>
  readonly graph: ComputedRef<Graph>
  readonly remember: (key?: string) => void
}

/** 管理材质级 `Uniform` / `Attribute` 定义增删改、贴图上传以及节点绑定同步。 */
export function useMaterialDefsCommands({ doc, graph, remember }: MaterialDefsCommandsDeps) {
  const materialUniforms = computed<readonly MaterialUniformDef[]>(() => doc.value.uniforms ?? [])
  const materialAttributes = computed<readonly MaterialAttributeDef[]>(() => doc.value.attributes ?? [])

  function bindNodeMaterialDef(nodeId: string, refId: string): void {
    const node = graph.value.nodes.find(n => n.id === nodeId)
    if (!node || (node.kind !== 'uniform' && node.kind !== 'attribute')) return

    if (node.kind === 'uniform') {
      const def = materialUniforms.value.find(u => u.id === refId)
      const nextRef = def ? def.id : ''
      const nextType: MaterialUniformType = def ? def.type : 'scalar'
      if (node.params.refId === nextRef && nodeSignature(node).id === nextType) return
      remember()
      syncUniformNodeParams(node, nextType, nextRef)
      graph.value.edges = pruneInvalidEdges(graph.value)
      return
    }

    const def = materialAttributes.value.find(a => a.id === refId)
    const nextRef = def ? def.id : ''
    const nextType: MathType = def ? def.type : 'color'
    if (node.params.refId === nextRef && nodeSignature(node).id === nextType) return
    remember()
    node.params = { refId: nextRef }
    applyLockedNodeSignature(node, nextType)
    graph.value.edges = pruneInvalidEdges(graph.value)
  }

  function addMaterialUniform(init?: {
    name?: string
    type?: MaterialUniformType
    value?: MaterialUniformValue
    colorSpace?: TextureColorSpace
    wrap?: TextureWrapMode
    filter?: TextureFilterMode
  }): string {
    if (materialUniforms.value.length >= MAX_MATERIAL_DEFS) return ''
    const type: MaterialUniformType = init?.type && isUniformValueType(init.type) ? init.type : 'scalar'
    const isTex = isTextureUniformType(type)
    const fallbackPrefix =
      type === 'textureCube'
        ? 'uCube'
        : type === 'texture3d'
          ? 'uVol'
          : type === 'texture2dArray'
            ? 'uTexArr'
            : isTex
              ? 'uTex'
              : 'uParam'
    const name = uniqueMaterialDefName(init?.name ?? fallbackPrefix, fallbackPrefix, [
      ...BUILTIN_UNIFORM_NAMES,
      ...materialUniforms.value.map(u => u.name),
    ])
    const value =
      init?.value !== undefined ? adaptUniformValueForType(init.value, type) : defaultUniformValueForType(type)
    const id = makeShortUid('u')
    const wasEmpty = materialUniforms.value.length === 0

    remember()
    doc.value.uniforms ??= []
    const created: MaterialUniformDef = {
      id,
      name,
      type,
      value,
      ...(isTex
        ? {
            colorSpace: isTextureColorSpace(init?.colorSpace)
              ? init.colorSpace
              : defaultTextureColorSpaceFor(type),
            wrap: isTextureWrapMode(init?.wrap) ? init.wrap : DEFAULT_TEXTURE_WRAP,
            filter: isTextureFilterMode(init?.filter) ? init.filter : DEFAULT_TEXTURE_FILTER,
          }
        : {}),
    }
    doc.value.uniforms.push(created)

    if (wasEmpty) {
      let boundAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'uniform' && !n.params.refId) {
          syncUniformNodeParams(n, type, id)
          boundAny = true
        }
      }
      if (boundAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
    return id
  }

  function updateMaterialUniform(
    id: string,
    patch: {
      name?: string
      type?: MaterialUniformType
      value?: MaterialUniformValue
      colorSpace?: TextureColorSpace
      wrap?: TextureWrapMode
      filter?: TextureFilterMode
    },
  ): void {
    const list = doc.value.uniforms
    const def = list?.find(u => u.id === id)
    if (!list || !def) return

    const prevType = def.type
    const otherNames = [...BUILTIN_UNIFORM_NAMES, ...list.filter(u => u.id !== id).map(u => u.name)]
    const nextType: MaterialUniformType =
      patch.type !== undefined && isUniformValueType(patch.type) ? patch.type : def.type
    const nextIsTex = isTextureUniformType(nextType)
    const prevIsTex = isTextureUniformType(prevType)
    const fallbackPrefix = nextIsTex ? 'uTex' : 'uParam'
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, fallbackPrefix, otherNames) : def.name
    const typeChanged = nextType !== def.type
    const nextValue: MaterialUniformValue =
      patch.value !== undefined
        ? adaptUniformValueForType(patch.value, nextType, prevType)
        : typeChanged
          ? adaptUniformValueForType(def.value, nextType, prevType)
          : def.value

    const nextColorSpace: TextureColorSpace | undefined = nextIsTex
      ? isTextureColorSpace(patch.colorSpace)
        ? patch.colorSpace
        : isTextureColorSpace(def.colorSpace) && !typeChanged
          ? def.colorSpace
          : defaultTextureColorSpaceFor(nextType)
      : undefined
    const nextWrap: TextureWrapMode | undefined = nextIsTex
      ? isTextureWrapMode(patch.wrap)
        ? patch.wrap
        : isTextureWrapMode(def.wrap)
          ? def.wrap
          : DEFAULT_TEXTURE_WRAP
      : undefined
    const nextFilter: TextureFilterMode | undefined = nextIsTex
      ? isTextureFilterMode(patch.filter)
        ? patch.filter
        : isTextureFilterMode(def.filter)
          ? def.filter
          : DEFAULT_TEXTURE_FILTER
      : undefined

    const samplerChanged =
      nextColorSpace !== def.colorSpace || nextWrap !== def.wrap || nextFilter !== def.filter
    if (nextName === def.name && !typeChanged && !samplerChanged && sameParamValue(def.value, nextValue)) {
      return
    }

    const valueOnly = nextName === def.name && !typeChanged && !samplerChanged && !nextIsTex
    remember(valueOnly ? `mat-u-val:${id}` : '')
    def.name = nextName
    def.type = nextType
    def.value = nextValue
    if (nextIsTex) {
      def.colorSpace = nextColorSpace
      def.wrap = nextWrap
      def.filter = nextFilter
    } else {
      delete def.colorSpace
      delete def.wrap
      delete def.filter
    }

    if (prevIsTex || nextIsTex) {
      pruneUnusedAssetsInDoc(doc.value)
    }

    if (typeChanged) {
      let affectedAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'uniform' && n.params.refId === id) {
          syncUniformNodeParams(n, nextType, id)
          affectedAny = true
        }
      }
      if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
  }

  /** 为材质级纹理 Uniform（2D / 立方体 / 3D / 2D 数组）上传并绑定用户本地图片资产（超出上限时返回空串）。 */
  function uploadMaterialUniformAsset(uniformId: string, record: TextureAssetRecord): string {
    const def = doc.value.uniforms?.find(u => u.id === uniformId && isTextureUniformType(u.type))
    if (!def) return ''

    const currentAssetCount = Object.keys(doc.value.assets ?? {}).length
    const prevAssetId = typeof def.value === 'string' ? def.value : ''
    const remainingRefs = collectReferencedAssetIds(doc.value.graph.nodes, undefined, doc.value.uniforms, uniformId)
    const willReclaimPrev = prevAssetId.startsWith('asset:') && !remainingRefs.has(prevAssetId)
    if (currentAssetCount - (willReclaimPrev ? 1 : 0) >= MAX_DOCUMENT_ASSETS) {
      return ''
    }

    const suffix = globalThis.crypto?.randomUUID?.()?.slice(0, 8) ?? Math.random().toString(36).slice(2, 10)
    const assetId = `asset:${suffix}`
    if (record.blob) {
      void putAssetBlob(assetId, record.blob)
    } else if (record.dataUrl) {
      void putAssetDataUrl(assetId, record.dataUrl)
    }
    remember()
    doc.value.assets ??= {}
    doc.value.assets[assetId] = {
      name: record.name,
      ...(record.width !== undefined ? { width: record.width } : {}),
      ...(record.height !== undefined ? { height: record.height } : {}),
      ...(record.layers !== undefined ? { layers: record.layers } : {}),
    }
    def.value = assetId
    pruneUnusedAssetsInDoc(doc.value)
    return assetId
  }

  function removeMaterialUniform(id: string): void {
    const list = doc.value.uniforms
    if (!list) return
    const idx = list.findIndex(u => u.id === id)
    if (idx < 0) return

    remember()
    const [removed] = list.splice(idx, 1)
    if (list.length === 0) delete doc.value.uniforms

    if (removed && isTextureUniformType(removed.type)) {
      pruneUnusedAssetsInDoc(doc.value)
    }

    let affectedAny = false
    const fallbackUniform = list[0]
    for (const n of doc.value.graph.nodes) {
      if (n.kind === 'uniform' && n.params.refId === id) {
        syncUniformNodeParams(
          n,
          fallbackUniform ? fallbackUniform.type : 'scalar',
          fallbackUniform ? fallbackUniform.id : '',
        )
        affectedAny = true
      }
    }
    if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
  }

  function addMaterialAttribute(init?: { name?: string; type?: MathType }): string {
    if (materialAttributes.value.length >= MAX_MATERIAL_DEFS) return ''
    const type: MathType = init?.type && isAttributeMathType(init.type) ? init.type : 'color'
    const name = uniqueMaterialDefName(init?.name ?? 'aCustom', 'aCustom', [
      ...BUILTIN_ATTRIBUTE_NAMES,
      ...materialAttributes.value.map(a => a.name),
    ])
    const id = makeShortUid('a')
    const wasEmpty = materialAttributes.value.length === 0

    remember()
    doc.value.attributes ??= []
    doc.value.attributes.push({ id, name, type })

    if (wasEmpty) {
      let boundAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'attribute' && !n.params.refId) {
          n.params = { refId: id }
          applyLockedNodeSignature(n, type)
          boundAny = true
        }
      }
      if (boundAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
    return id
  }

  function updateMaterialAttribute(id: string, patch: { name?: string; type?: MathType }): void {
    const list = doc.value.attributes
    const def = list?.find(a => a.id === id)
    if (!list || !def) return

    const otherNames = [...BUILTIN_ATTRIBUTE_NAMES, ...list.filter(a => a.id !== id).map(a => a.name)]
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, 'aCustom', otherNames) : def.name
    const nextType: MathType = patch.type !== undefined && isAttributeMathType(patch.type) ? patch.type : def.type
    const typeChanged = nextType !== def.type

    if (nextName === def.name && !typeChanged) return

    remember()
    def.name = nextName
    def.type = nextType

    if (typeChanged) {
      let affectedAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'attribute' && n.params.refId === id) {
          applyLockedNodeSignature(n, nextType)
          affectedAny = true
        }
      }
      if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
  }

  function removeMaterialAttribute(id: string): void {
    const list = doc.value.attributes
    if (!list) return
    const idx = list.findIndex(a => a.id === id)
    if (idx < 0) return

    remember()
    list.splice(idx, 1)
    if (list.length === 0) delete doc.value.attributes

    let affectedAny = false
    const fallbackAttr = list[0]
    for (const n of doc.value.graph.nodes) {
      if (n.kind === 'attribute' && n.params.refId === id) {
        n.params = { refId: fallbackAttr ? fallbackAttr.id : '' }
        applyLockedNodeSignature(n, fallbackAttr ? fallbackAttr.type : 'color')
        affectedAny = true
      }
    }
    if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
  }

  return {
    materialUniforms,
    materialAttributes,
    bindNodeMaterialDef,
    addMaterialUniform,
    updateMaterialUniform,
    uploadMaterialUniformAsset,
    removeMaterialUniform,
    addMaterialAttribute,
    updateMaterialAttribute,
    removeMaterialAttribute,
  }
}

/**
 * 材质级预定义 `Uniform` 与 `Attribute` CRUD 及画布节点绑定命令切片。
 */

import { computed, type ComputedRef, type Ref } from 'vue'
import {
  adaptUniformValueForType,
  BUILTIN_ATTRIBUTE_NAMES,
  BUILTIN_MATERIAL_ATTRIBUTES,
  BUILTIN_MATERIAL_UNIFORMS,
  BUILTIN_UNIFORM_NAMES,
  defaultUniformValueForType,
  isAttributeMathType,
  isUniformMathType,
  nodeSignature,
  pruneInvalidEdges,
  resolveAttributeDef,
  resolveUniformDef,
  uniqueMaterialDefName,
  type Graph,
  type MaterialAttributeDef,
  type MaterialUniformDef,
  type MaterialUniformValue,
} from '../../graph'
import type { MathType } from '../../math'
import type { DocumentState } from '../document/DocumentCodec'
import { MAX_MATERIAL_DEFS } from '../document/DocumentLimits'
import { applyLockedNodeSignature, makeShortUid, sameParamValue } from './helpers'

/** 材质级 Uniform/Attribute 命令切片所需的文档引用与撤销快照回调。 */
export interface MaterialDefsCommandsDeps {
  readonly doc: Ref<DocumentState>
  readonly graph: ComputedRef<Graph>
  readonly remember: (key?: string) => void
}

/** 管理材质级 `Uniform` / `Attribute` 定义增删改以及节点绑定同步。 */
export function useMaterialDefsCommands({ doc, graph, remember }: MaterialDefsCommandsDeps) {
  const materialUniforms = computed<readonly MaterialUniformDef[]>(() => doc.value.uniforms ?? [])
  const materialAttributes = computed<readonly MaterialAttributeDef[]>(() => doc.value.attributes ?? [])

  function bindNodeMaterialDef(nodeId: string, refId: string): void {
    const node = graph.value.nodes.find(n => n.id === nodeId)
    if (!node || (node.kind !== 'uniform' && node.kind !== 'attribute')) return

    if (node.kind === 'uniform') {
      const def = resolveUniformDef(refId, materialUniforms.value)
      const nextRef = def ? def.id : ''
      const nextType: MathType = def ? def.type : 'scalar'
      if (node.params.refId === nextRef && nodeSignature(node).id === nextType) return
      remember()
      node.params = { refId: nextRef }
      applyLockedNodeSignature(node, nextType)
      graph.value.edges = pruneInvalidEdges(graph.value)
      return
    }

    const def = resolveAttributeDef(refId, materialAttributes.value)
    const nextRef = def ? def.id : ''
    const nextType: MathType = def ? def.type : 'color'
    if (node.params.refId === nextRef && nodeSignature(node).id === nextType) return
    remember()
    node.params = { refId: nextRef }
    applyLockedNodeSignature(node, nextType)
    graph.value.edges = pruneInvalidEdges(graph.value)
  }

  function addMaterialUniform(init?: { name?: string; type?: MathType; value?: MaterialUniformValue }): string {
    if (materialUniforms.value.length >= MAX_MATERIAL_DEFS) return ''
    const type: MathType = init?.type && isUniformMathType(init.type) ? init.type : 'scalar'
    const name = uniqueMaterialDefName(init?.name ?? 'uParam', 'uParam', [
      ...BUILTIN_UNIFORM_NAMES,
      ...materialUniforms.value.map(u => u.name),
    ])
    const value =
      init?.value !== undefined ? adaptUniformValueForType(init.value, type) : defaultUniformValueForType(type)
    const id = makeShortUid('u')
    const wasEmpty = materialUniforms.value.length === 0

    remember()
    doc.value.uniforms ??= []
    doc.value.uniforms.push({ id, name, type, value })

    if (wasEmpty) {
      let boundAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'uniform' && !n.params.refId) {
          n.params = { refId: id }
          applyLockedNodeSignature(n, type)
          boundAny = true
        }
      }
      if (boundAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
    return id
  }

  function updateMaterialUniform(
    id: string,
    patch: { name?: string; type?: MathType; value?: MaterialUniformValue },
  ): void {
    const list = doc.value.uniforms
    const def = list?.find(u => u.id === id)
    if (!list || !def) return

    const otherNames = [...BUILTIN_UNIFORM_NAMES, ...list.filter(u => u.id !== id).map(u => u.name)]
    const nextName =
      patch.name !== undefined ? uniqueMaterialDefName(patch.name, 'uParam', otherNames) : def.name
    const nextType: MathType = patch.type !== undefined && isUniformMathType(patch.type) ? patch.type : def.type
    const typeChanged = nextType !== def.type
    const nextValue: MaterialUniformValue =
      patch.value !== undefined
        ? adaptUniformValueForType(patch.value, nextType)
        : typeChanged
          ? adaptUniformValueForType(def.value, nextType, def.type)
          : def.value

    if (nextName === def.name && !typeChanged && sameParamValue(def.value, nextValue)) return

    const valueOnly = nextName === def.name && !typeChanged
    remember(valueOnly ? `mat-u-val:${id}` : '')
    def.name = nextName
    def.type = nextType
    def.value = nextValue

    if (typeChanged) {
      let affectedAny = false
      for (const n of doc.value.graph.nodes) {
        if (n.kind === 'uniform' && n.params.refId === id) {
          applyLockedNodeSignature(n, nextType)
          affectedAny = true
        }
      }
      if (affectedAny) doc.value.graph.edges = pruneInvalidEdges(doc.value.graph)
    }
  }

  function removeMaterialUniform(id: string): void {
    const list = doc.value.uniforms
    if (!list) return
    const idx = list.findIndex(u => u.id === id)
    if (idx < 0) return

    remember()
    list.splice(idx, 1)
    if (list.length === 0) delete doc.value.uniforms

    let affectedAny = false
    const fallbackUniform = list[0] ?? BUILTIN_MATERIAL_UNIFORMS[0]
    for (const n of doc.value.graph.nodes) {
      if (n.kind === 'uniform' && n.params.refId === id) {
        n.params = { refId: fallbackUniform ? fallbackUniform.id : '' }
        applyLockedNodeSignature(n, fallbackUniform ? fallbackUniform.type : 'scalar')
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
    const fallbackAttr = list[0] ?? BUILTIN_MATERIAL_ATTRIBUTES[0]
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
    removeMaterialUniform,
    addMaterialAttribute,
    updateMaterialAttribute,
    removeMaterialAttribute,
  }
}

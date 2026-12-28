/**
 * 3D 预览场景文档严格校验与编解码模块（纯只读、零副作用，遵循与 `DocumentValidator` 一致的严格校验策略）。
 */

import type {
  SceneCameraState,
  SceneDocument,
  SceneModelEntry,
  SceneShaderOutputTarget,
  SceneShaderRef,
} from '../../gpu'
import { DOCUMENT_SCHEMA_VERSION, formatVersionLabel } from '../document/VersionMigration'

export type SceneValidationResult = { readonly ok: true } | { readonly ok: false; readonly reason: string }

export type ParseSceneResult =
  | { readonly ok: true; readonly scene: SceneDocument }
  | { readonly ok: false; readonly error: string }

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_OUTPUT_TARGETS = new Set<SceneShaderOutputTarget>(['auto', 'materialOutput', 'mrtOutput'])

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number' &&
    typeof v[2] === 'number' &&
    Number.isFinite(v[0] + v[1] + v[2])
  )
}

/** 严格校验场景文档对象（全部检查通过才允许加载）。 */
export function validateSceneDocumentStrict(value: unknown): SceneValidationResult {
  if (!isRecord(value)) return { ok: false, reason: '场景文档根结构无效' }
  if (value.version !== undefined && value.version !== DOCUMENT_SCHEMA_VERSION) {
    return {
      ok: false,
      reason: `场景版本（${formatVersionLabel(typeof value.version === 'string' || typeof value.version === 'number' ? value.version : null)}）不受支持，当前仅兼容 v${DOCUMENT_SCHEMA_VERSION}`,
    }
  }
  if (value.kind !== 'scene') {
    return { ok: false, reason: '文档类型不是场景（缺少 kind = "scene"）' }
  }
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80) {
    return { ok: false, reason: '场景名称无效或超长' }
  }

  // 校验 models[]
  if (!Array.isArray(value.models)) {
    return { ok: false, reason: '场景缺少 models 列表' }
  }
  const modelIds = new Set<string>()
  for (const rawModel of value.models) {
    if (!isRecord(rawModel)) return { ok: false, reason: '场景中存在损坏的模型条目' }
    if (
      typeof rawModel.id !== 'string' ||
      !rawModel.id ||
      rawModel.id.length > 128 ||
      FORBIDDEN_KEYS.has(rawModel.id) ||
      modelIds.has(rawModel.id)
    ) {
      return { ok: false, reason: `模型标识「${String(rawModel.id)}」无效或重复` }
    }
    modelIds.add(rawModel.id)
    if (typeof rawModel.modelBlobId !== 'string' || !rawModel.modelBlobId || rawModel.modelBlobId.length > 128) {
      return { ok: false, reason: `模型「${rawModel.id}」缺少有效的 modelBlobId` }
    }
    if (typeof rawModel.name !== 'string' || !rawModel.name.trim() || rawModel.name.length > 120) {
      return { ok: false, reason: `模型「${rawModel.id}」名称无效` }
    }
    if (!isRecord(rawModel.transform)) {
      return { ok: false, reason: `模型「${rawModel.name}」缺少 transform 配置` }
    }
    if (
      !isVec3(rawModel.transform.position) ||
      !isVec3(rawModel.transform.rotation) ||
      typeof rawModel.transform.scale !== 'number' ||
      !Number.isFinite(rawModel.transform.scale) ||
      rawModel.transform.scale <= 0
    ) {
      return { ok: false, reason: `模型「${rawModel.name}」变换参数无效` }
    }
    if (typeof rawModel.normalize !== 'boolean') {
      return { ok: false, reason: `模型「${rawModel.name}」normalize 字段必须为布尔值` }
    }
    if (typeof rawModel.visible !== 'boolean') {
      return { ok: false, reason: `模型「${rawModel.name}」visible 字段必须为布尔值` }
    }
    if (!Array.isArray(rawModel.slots)) {
      return { ok: false, reason: `模型「${rawModel.name}」缺少 slots 列表` }
    }
    const slotKeys = new Set<string>()
    for (const slot of rawModel.slots) {
      if (!isRecord(slot) || typeof slot.key !== 'string' || !slot.key || typeof slot.name !== 'string') {
        return { ok: false, reason: `模型「${rawModel.name}」存在无效材质槽条目` }
      }
      if (slotKeys.has(slot.key)) {
        return { ok: false, reason: `模型「${rawModel.name}」存在重复材质槽键「${slot.key}」` }
      }
      slotKeys.add(slot.key)
    }
    if (!Array.isArray(rawModel.meshes)) {
      return { ok: false, reason: `模型「${rawModel.name}」缺少 meshes 列表` }
    }
    const meshPaths = new Set<string>()
    for (const mesh of rawModel.meshes) {
      if (
        !isRecord(mesh) ||
        typeof mesh.path !== 'string' ||
        !mesh.path ||
        typeof mesh.name !== 'string' ||
        typeof mesh.slotKey !== 'string' ||
        !mesh.slotKey
      ) {
        return { ok: false, reason: `模型「${rawModel.name}」存在无效网格条目` }
      }
      if (meshPaths.has(mesh.path)) {
        return { ok: false, reason: `模型「${rawModel.name}」存在重复网格路径「${mesh.path}」` }
      }
      meshPaths.add(mesh.path)
    }
    if (rawModel.animation !== undefined) {
      if (!isRecord(rawModel.animation)) {
        return { ok: false, reason: `模型「${rawModel.name}」动画配置结构无效` }
      }
      const anim = rawModel.animation
      if (typeof anim.clipIndex !== 'number' || !Number.isInteger(anim.clipIndex) || anim.clipIndex < -1) {
        return { ok: false, reason: `模型「${rawModel.name}」动画片段索引无效` }
      }
      if (typeof anim.playing !== 'boolean') {
        return { ok: false, reason: `模型「${rawModel.name}」动画播放开关必须为布尔值` }
      }
      if (typeof anim.loop !== 'boolean') {
        return { ok: false, reason: `模型「${rawModel.name}」动画循环开关必须为布尔值` }
      }
      if (
        typeof anim.speed !== 'number' ||
        !Number.isFinite(anim.speed) ||
        anim.speed < 0.05 ||
        anim.speed > 10
      ) {
        return { ok: false, reason: `模型「${rawModel.name}」动画播放倍速无效` }
      }
    }
  }

  // 校验 shaderRefs[]
  if (!Array.isArray(value.shaderRefs)) {
    return { ok: false, reason: '场景缺少 shaderRefs 列表' }
  }
  const refIds = new Set<string>()
  for (const rawRef of value.shaderRefs) {
    if (!isRecord(rawRef)) return { ok: false, reason: '场景中存在损坏的着色器引用条目' }
    if (
      typeof rawRef.refId !== 'string' ||
      !rawRef.refId ||
      rawRef.refId.length > 128 ||
      FORBIDDEN_KEYS.has(rawRef.refId) ||
      refIds.has(rawRef.refId)
    ) {
      return { ok: false, reason: `着色器引用标识「${String(rawRef.refId)}」无效或重复` }
    }
    refIds.add(rawRef.refId)
    if (typeof rawRef.projectId !== 'string' || !rawRef.projectId || rawRef.projectId.length > 128) {
      return { ok: false, reason: `着色器引用「${rawRef.refId}」缺少有效的 projectId` }
    }
    if (
      typeof rawRef.output !== 'string' ||
      !VALID_OUTPUT_TARGETS.has(rawRef.output as SceneShaderOutputTarget)
    ) {
      return { ok: false, reason: `着色器引用「${rawRef.refId}」输出策略无效` }
    }
    if (typeof rawRef.labelColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(rawRef.labelColor)) {
      return { ok: false, reason: `着色器引用「${rawRef.refId}」标记色格式无效` }
    }
  }

  // 校验 slotAssignments 与 meshOverrides
  if (!isRecord(value.slotAssignments)) {
    return { ok: false, reason: '场景缺少 slotAssignments 字典' }
  }
  for (const [k, v] of Object.entries(value.slotAssignments)) {
    if (FORBIDDEN_KEYS.has(k) || typeof v !== 'string' || (v && !refIds.has(v))) {
      return { ok: false, reason: `材质槽分配「${k}」指向了未知着色器引用「${String(v)}」` }
    }
  }
  if (!isRecord(value.meshOverrides)) {
    return { ok: false, reason: '场景缺少 meshOverrides 字典' }
  }
  for (const [k, v] of Object.entries(value.meshOverrides)) {
    if (FORBIDDEN_KEYS.has(k) || typeof v !== 'string' || (v !== 'clay' && !refIds.has(v))) {
      return { ok: false, reason: `网格覆盖「${k}」指向了未知着色器引用「${String(v)}」` }
    }
  }

  // 校验 camera
  if (!isRecord(value.camera)) {
    return { ok: false, reason: '场景缺少相机配置' }
  }
  if (
    !isVec3(value.camera.target) ||
    typeof value.camera.yaw !== 'number' ||
    typeof value.camera.pitch !== 'number' ||
    typeof value.camera.distance !== 'number' ||
    !Number.isFinite(value.camera.yaw + value.camera.pitch + value.camera.distance) ||
    value.camera.distance <= 0
  ) {
    return { ok: false, reason: '场景相机参数无效' }
  }

  return { ok: true }
}

/** 解析并严格校验场景 JSON 字符串。 */
export function parseSceneDocument(rawJson: string): ParseSceneResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { ok: false, error: '场景 JSON 语法无效' }
  }
  const check = validateSceneDocumentStrict(parsed)
  if (!check.ok) return { ok: false, error: check.reason }

  const raw = parsed as SceneDocument
  const scene: SceneDocument = {
    kind: 'scene',
    name: raw.name.trim(),
    models: raw.models.map((m: SceneModelEntry) => ({
      id: m.id,
      modelBlobId: m.modelBlobId,
      name: m.name,
      transform: {
        position: [...m.transform.position] as [number, number, number],
        rotation: [...m.transform.rotation] as [number, number, number],
        scale: m.transform.scale,
      },
      normalize: m.normalize,
      slots: m.slots.map(s => ({ key: s.key, name: s.name })),
      meshes: m.meshes.map(ms => ({ path: ms.path, name: ms.name, slotKey: ms.slotKey })),
      visible: m.visible,
      ...(m.animation
        ? {
            animation: {
              clipIndex: m.animation.clipIndex,
              playing: m.animation.playing,
              loop: m.animation.loop,
              speed: m.animation.speed,
            },
          }
        : {}),
    })),
    shaderRefs: raw.shaderRefs.map((r: SceneShaderRef) => ({
      refId: r.refId,
      projectId: r.projectId,
      output: r.output,
      labelColor: r.labelColor,
    })),
    slotAssignments: { ...raw.slotAssignments },
    meshOverrides: { ...raw.meshOverrides },
    camera: {
      target: [...(raw.camera as SceneCameraState).target] as [number, number, number],
      yaw: raw.camera.yaw,
      pitch: raw.camera.pitch,
      distance: raw.camera.distance,
    },
  }
  return { ok: true, scene }
}

/** 将场景文档序列化为带 schema `0.2.0` 版本号的紧凑 JSON。 */
export function serializeSceneCompact(scene: SceneDocument): string {
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...scene })
}

/** 将场景文档序列化为格式化 JSON。 */
export function serializeScenePretty(scene: SceneDocument): string {
  return JSON.stringify({ version: DOCUMENT_SCHEMA_VERSION, ...scene }, null, 2)
}

/**
 * 3D 预览场景文档严格校验与编解码模块（纯只读、零副作用，遵循与 `DocumentValidator` 一致的严格校验策略）。
 */

import { isTextureColorSpace, isTextureFilterMode, isTextureWrapMode } from '../../graph'
import {
  isModelTextureRole,
  type SceneCameraState,
  type SceneDocument,
  type SceneModelEntry,
  type SceneModelTextureEntry,
  type SceneShaderOutputTarget,
  type SceneShaderRef,
  type SceneUniformOverride,
  type TextureAssetRecord,
} from '../../gpu'
import { MAX_SCENE_ASSETS } from '../document/DocumentLimits'
import { validateAssetsStrict } from '../document/DocumentValidator'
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

function isValidSceneUniformValue(v: unknown): boolean {
  if (typeof v === 'boolean') return true
  if (typeof v === 'number') return Number.isFinite(v)
  if (typeof v === 'string') return v.length > 0 && v.length <= 128
  if (Array.isArray(v) && v.length >= 1 && v.length <= 16) {
    return v.every(n => typeof n === 'number' && Number.isFinite(n))
  }
  return false
}

function validateUniformOverrideMap(raw: unknown, scope: string): SceneValidationResult {
  if (!isRecord(raw)) return { ok: false, reason: `${scope} Uniform 覆盖格式无效` }
  for (const [uid, entry] of Object.entries(raw)) {
    if (!uid || uid.length > 128 || FORBIDDEN_KEYS.has(uid) || !isRecord(entry)) {
      return { ok: false, reason: `${scope} Uniform 覆盖条目「${uid}」无效` }
    }
    if (!isValidSceneUniformValue(entry.value)) {
      return { ok: false, reason: `${scope} Uniform 覆盖「${uid}」数值无效` }
    }
    if (entry.colorSpace !== undefined && !isTextureColorSpace(entry.colorSpace)) {
      return { ok: false, reason: `${scope} Uniform 覆盖「${uid}」色彩空间无效` }
    }
    if (entry.wrap !== undefined && !isTextureWrapMode(entry.wrap)) {
      return { ok: false, reason: `${scope} Uniform 覆盖「${uid}」边缘包裹模式无效` }
    }
    if (entry.filter !== undefined && !isTextureFilterMode(entry.filter)) {
      return { ok: false, reason: `${scope} Uniform 覆盖「${uid}」过滤模式无效` }
    }
  }
  return { ok: true }
}

function cloneOverrideMap(
  raw: Readonly<Record<string, SceneUniformOverride>> | undefined,
): Record<string, SceneUniformOverride> | undefined {
  if (!raw) return undefined
  const entries = Object.entries(raw)
  if (entries.length === 0) return undefined
  const out: Record<string, SceneUniformOverride> = {}
  for (const [k, v] of entries) {
    out[k] = {
      value: Array.isArray(v.value) ? [...v.value] : v.value,
      ...(v.colorSpace !== undefined ? { colorSpace: v.colorSpace } : {}),
      ...(v.wrap !== undefined ? { wrap: v.wrap } : {}),
      ...(v.filter !== undefined ? { filter: v.filter } : {}),
    }
  }
  return out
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
    if (rawModel.textures !== undefined) {
      if (!Array.isArray(rawModel.textures) || rawModel.textures.length > MAX_SCENE_ASSETS) {
        return { ok: false, reason: `模型「${rawModel.name}」贴图清单格式无效或超出数量上限` }
      }
      const seenTexIds = new Set<string>()
      for (const rawTex of rawModel.textures) {
        if (!isRecord(rawTex)) {
          return { ok: false, reason: `模型「${rawModel.name}」存在损坏的贴图条目` }
        }
        if (
          typeof rawTex.assetId !== 'string' ||
          !rawTex.assetId.startsWith('asset:') ||
          rawTex.assetId.length > 64 ||
          FORBIDDEN_KEYS.has(rawTex.assetId) ||
          seenTexIds.has(rawTex.assetId)
        ) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图标识「${String(rawTex.assetId)}」无效或重复` }
        }
        seenTexIds.add(rawTex.assetId)
        if (typeof rawTex.sourceKey !== 'string' || !rawTex.sourceKey || rawTex.sourceKey.length > 64) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.assetId}」缺少有效的 sourceKey` }
        }
        if (typeof rawTex.name !== 'string' || rawTex.name.length > 120) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.assetId}」名称无效` }
        }
        if (rawTex.width !== undefined && (typeof rawTex.width !== 'number' || rawTex.width < 1 || rawTex.width > 8192)) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.name || rawTex.assetId}」宽度无效` }
        }
        if (rawTex.height !== undefined && (typeof rawTex.height !== 'number' || rawTex.height < 1 || rawTex.height > 8192)) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.name || rawTex.assetId}」高度无效` }
        }
        if (!isTextureColorSpace(rawTex.colorSpace) || !isTextureWrapMode(rawTex.wrap) || !isTextureFilterMode(rawTex.filter)) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.name || rawTex.assetId}」采样配置无效` }
        }
        if (!Array.isArray(rawTex.usages) || rawTex.usages.length > 64) {
          return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.name || rawTex.assetId}」用途清单无效` }
        }
        for (const usage of rawTex.usages) {
          if (
            !isRecord(usage) ||
            typeof usage.slotKey !== 'string' ||
            !usage.slotKey ||
            !isModelTextureRole(usage.role) ||
            !isTextureColorSpace(usage.colorSpace) ||
            !isTextureWrapMode(usage.wrap) ||
            !isTextureFilterMode(usage.filter)
          ) {
            return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.name || rawTex.assetId}」通道绑定记录无效` }
          }
          if (
            usage.uvChannel !== undefined &&
            (typeof usage.uvChannel !== 'number' || !Number.isInteger(usage.uvChannel) || usage.uvChannel < 0 || usage.uvChannel > 7)
          ) {
            return { ok: false, reason: `模型「${rawModel.name}」贴图「${rawTex.name || rawTex.assetId}」UV 通道索引无效` }
          }
        }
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
    if (rawRef.uniformOverrides !== undefined) {
      const ovRes = validateUniformOverrideMap(rawRef.uniformOverrides, `着色器引用「${rawRef.refId}」`)
      if (!ovRes.ok) return ovRes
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
  if (value.slotUniformOverrides !== undefined) {
    if (!isRecord(value.slotUniformOverrides)) {
      return { ok: false, reason: '场景 slotUniformOverrides 字典格式无效' }
    }
    for (const [sKey, mapVal] of Object.entries(value.slotUniformOverrides)) {
      if (FORBIDDEN_KEYS.has(sKey)) {
        return { ok: false, reason: `材质槽 Uniform 覆盖键「${sKey}」无效` }
      }
      const ovRes = validateUniformOverrideMap(mapVal, `材质槽「${sKey}」`)
      if (!ovRes.ok) return ovRes
    }
  }
  if (value.assets !== undefined) {
    const assetRes = validateAssetsStrict(value.assets, MAX_SCENE_ASSETS)
    if (!assetRes.ok) return assetRes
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
      ...(m.textures !== undefined
        ? {
            textures: m.textures.map(
              (t: SceneModelTextureEntry): SceneModelTextureEntry => ({
                assetId: t.assetId,
                sourceKey: t.sourceKey,
                name: t.name,
                ...(t.width !== undefined ? { width: t.width } : {}),
                ...(t.height !== undefined ? { height: t.height } : {}),
                colorSpace: t.colorSpace,
                wrap: t.wrap,
                filter: t.filter,
                usages: t.usages.map(u => ({
                  slotKey: u.slotKey,
                  role: u.role,
                  colorSpace: u.colorSpace,
                  wrap: u.wrap,
                  filter: u.filter,
                  ...(u.uvChannel !== undefined ? { uvChannel: u.uvChannel } : {}),
                })),
              }),
            ),
          }
        : {}),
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
    shaderRefs: raw.shaderRefs.map((r: SceneShaderRef) => {
      const overrides = cloneOverrideMap(r.uniformOverrides)
      return {
        refId: r.refId,
        projectId: r.projectId,
        output: r.output,
        labelColor: r.labelColor,
        ...(overrides ? { uniformOverrides: overrides } : {}),
      }
    }),
    slotAssignments: { ...raw.slotAssignments },
    meshOverrides: { ...raw.meshOverrides },
    ...(raw.slotUniformOverrides
      ? (() => {
          const out: Record<string, Record<string, SceneUniformOverride>> = {}
          for (const [k, mapVal] of Object.entries(raw.slotUniformOverrides)) {
            const cloned = cloneOverrideMap(mapVal)
            if (cloned) out[k] = cloned
          }
          return Object.keys(out).length > 0 ? { slotUniformOverrides: out } : {}
        })()
      : {}),
    ...(raw.assets && Object.keys(raw.assets).length > 0
      ? {
          assets: Object.fromEntries(
            Object.entries(raw.assets).map(([id, rec]: [string, TextureAssetRecord]) => [
              id,
              {
                name: rec.name,
                ...(rec.width !== undefined ? { width: rec.width } : {}),
                ...(rec.height !== undefined ? { height: rec.height } : {}),
                ...(rec.layers !== undefined ? { layers: rec.layers } : {}),
                ...(rec.flipY !== undefined ? { flipY: rec.flipY } : {}),
                ...(rec.rev !== undefined ? { rev: rec.rev } : {}),
                ...(rec.dataUrl !== undefined ? { dataUrl: rec.dataUrl } : {}),
              },
            ]),
          ),
        }
      : {}),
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

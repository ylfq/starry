/**
 * 3D 模型导入与几何预处理器（`.glb` 与自包含 `.gltf`）。
 * 特性：
 * - 本地打包 Draco / Meshopt 解码器（零外网依赖）；
 * - 拦截依赖外部 `.bin`/贴图的多文件 `.gltf` 以及带必需扩展 `KHR_texture_basisu` 的文件并给出明确中文错误；
 * - 丢弃原始材质与贴图，完整保留原始场景层级、`SkinnedMesh`、骨骼 `Skeleton`、`skinIndex`/`skinWeight`、形态目标（Morph Targets）与骨骼动画片段；
 * - 自动补齐缺失法线、注入全零 UV（记录警告）并生成切线空间（无形态目标时调用 MikkTSpace，含形态目标的索引网格采用就地切线计算避免顶点膨胀）；
 * - 支持按着色器声明的内置/自定义 Attribute 按需注入兜底顶点缓冲，防止 WebGPU 渲染管线创建失败。
 */

import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import * as MikkTSpace from 'three/addons/libs/mikktspace.module.js'
import { computeMikkTSpaceTangents } from 'three/addons/utils/BufferGeometryUtils.js'
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  Group,
  Mesh,
  SkinnedMesh,
  Sphere,
  Uint16BufferAttribute,
  Vector3,
  type AnimationClip,
  type Material,
  type Object3D,
  type Skeleton,
} from 'three/webgpu'
import { sanitizeShaderIdent, type MaterialAttributeDef } from '../../graph'
import { laneCount, laneType } from '../../math'
import type {
  SceneDiagnostic,
  SceneMaterialSlot,
  SceneMeshEntry,
  SceneModelAnimationClipInfo,
} from './SceneTypes'

/** 模型体积警告阈值（200 MB）。 */
export const MODEL_WARN_BYTES = 200 * 1024 * 1024

/** 模型初始绑定姿势节点快照（供切换动画片段或回归静态绑定姿势时完整复位骨骼、节点变换与形态目标）。 */
export interface RestPoseNodeSnapshot {
  readonly object: Object3D
  readonly position: [number, number, number]
  readonly quaternion: [number, number, number, number]
  readonly scale: [number, number, number]
  readonly morphTargetInfluences: readonly number[] | null
}

/** 单个解析后的模型网格记录（直接持有场景树中的 `Mesh` 或 `SkinnedMesh` 实例）。 */
export interface ParsedModelMesh {
  readonly path: string
  readonly name: string
  readonly slotKey: string
  readonly mesh: Mesh
  readonly geometry: BufferGeometry
  readonly hadOriginalUv: boolean
  readonly isSkinned: boolean
}

/** 模型完整解析结果（保留原始场景层级、骨骼、动画片段、初始绑定姿势快照、归一化中心/半径、材质槽清单及诊断信息）。 */
export interface ParsedModelAsset {
  readonly sceneRoot: Group
  readonly skeletons: readonly Skeleton[]
  readonly animations: readonly AnimationClip[]
  readonly animationClips: readonly SceneModelAnimationClipInfo[]
  readonly restPose: readonly RestPoseNodeSnapshot[]
  readonly slots: SceneMaterialSlot[]
  readonly meshes: SceneMeshEntry[]
  readonly parsedMeshes: readonly ParsedModelMesh[]
  readonly center: [number, number, number]
  readonly radius: number
  readonly diagnostics: Omit<SceneDiagnostic, 'modelId'>[]
}

/** 采集场景树中全部节点的初始本地变换与形态目标权重，用于切回绑定姿势或切换片段前清除残留姿态。 */
function captureModelRestPose(root: Object3D): RestPoseNodeSnapshot[] {
  const snapshots: RestPoseNodeSnapshot[] = []
  root.traverse(obj => {
    const influences =
      obj instanceof Mesh && Array.isArray(obj.morphTargetInfluences)
        ? [...obj.morphTargetInfluences]
        : null
    snapshots.push({
      object: obj,
      position: [obj.position.x, obj.position.y, obj.position.z],
      quaternion: [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w],
      scale: [obj.scale.x, obj.scale.y, obj.scale.z],
      morphTargetInfluences: influences,
    })
  })
  return snapshots
}

/** 将模型场景树完整复位至 glTF 导入时的原始绑定/静止姿势，并刷新世界矩阵与全部骨骼矩阵。 */
export function restoreModelRestPose(
  sceneRoot: Object3D,
  restPose: readonly RestPoseNodeSnapshot[],
  skeletons: readonly Skeleton[],
): void {
  for (const snap of restPose) {
    snap.object.position.set(snap.position[0], snap.position[1], snap.position[2])
    snap.object.quaternion.set(snap.quaternion[0], snap.quaternion[1], snap.quaternion[2], snap.quaternion[3])
    snap.object.scale.set(snap.scale[0], snap.scale[1], snap.scale[2])
    if (snap.morphTargetInfluences && snap.object instanceof Mesh && Array.isArray(snap.object.morphTargetInfluences)) {
      const dst = snap.object.morphTargetInfluences
      const len = Math.min(dst.length, snap.morphTargetInfluences.length)
      for (let i = 0; i < len; i++) {
        dst[i] = snap.morphTargetInfluences[i] ?? 0
      }
    }
  }
  sceneRoot.updateMatrixWorld(true)
  for (const skel of skeletons) {
    skel.update()
  }
}

/** 释放尚未挂入渲染器的解析模型几何体与骨骼资源。 */
export function disposeParsedModelAsset(asset: ParsedModelAsset): void {
  const geometries = new Set<BufferGeometry>()
  for (const pm of asset.parsedMeshes) geometries.add(pm.geometry)
  for (const geo of geometries) geo.dispose()
  for (const skel of asset.skeletons) skel.dispose()
}

let sharedDracoLoader: DRACOLoader | null = null

function getDracoLoader(): DRACOLoader {
  if (!sharedDracoLoader) {
    sharedDracoLoader = new DRACOLoader()
    sharedDracoLoader.setDecoderPath(`${import.meta.env.BASE_URL}draco/`)
  }
  return sharedDracoLoader
}

/** 检查 GLB 或 GLTF 的 JSON 头，拦截不支持的外部文件引用与 `KHR_texture_basisu` 必需扩展。 */
function inspectGltfHeader(buffer: ArrayBuffer, filename: string): void {
  const bytes = new Uint8Array(buffer)
  if (bytes.byteLength < 12) {
    throw new Error('模型文件内容过短或已损坏')
  }

  let jsonText: string | null = null
  const isGlb =
    bytes[0] === 0x67 && // 'g'
    bytes[1] === 0x6c && // 'l'
    bytes[2] === 0x54 && // 'T'
    bytes[3] === 0x46 // 'F'

  if (isGlb) {
    const view = new DataView(buffer)
    const version = view.getUint32(4, true)
    if (version !== 2) {
      throw new Error(`不支持的 GLB 版本（v${version}），仅支持 glTF 2.0`)
    }
    if (bytes.byteLength >= 20) {
      const chunkLen = view.getUint32(12, true)
      const chunkType = view.getUint32(16, true)
      // JSON chunk type = 0x4E4F534A ('JSON')
      if (chunkType === 0x4e4f534a && 20 + chunkLen <= bytes.byteLength) {
        jsonText = new TextDecoder().decode(bytes.subarray(20, 20 + chunkLen))
      }
    }
  } else {
    const lower = filename.toLowerCase()
    if (!lower.endsWith('.gltf') && !lower.endsWith('.glb')) {
      throw new Error('仅支持 .glb 与自包含 .gltf 格式模型文件')
    }
    jsonText = new TextDecoder().decode(bytes)
  }

  if (!jsonText) return

  let gltfJson: Record<string, unknown>
  try {
    gltfJson = JSON.parse(jsonText) as Record<string, unknown>
  } catch {
    throw new Error('glTF JSON 头解析失败，文件可能已损坏')
  }

  const extRequired = gltfJson.extensionsRequired
  if (Array.isArray(extRequired) && extRequired.includes('KHR_texture_basisu')) {
    throw new Error('当前版本暂不支持包含必需扩展 KHR_texture_basisu 的 glTF 文件')
  }

  if (!isGlb) {
    const buffers = gltfJson.buffers
    if (Array.isArray(buffers)) {
      for (const buf of buffers) {
        if (buf && typeof buf === 'object' && typeof (buf as { uri?: unknown }).uri === 'string') {
          const uri = (buf as { uri: string }).uri.trim()
          if (uri && !uri.startsWith('data:')) {
            throw new Error('暂不支持依赖外部 .bin 文件的多文件 .gltf，请导出为单文件 .glb 或嵌入式 .gltf')
          }
        }
      }
    }
    const images = gltfJson.images
    if (Array.isArray(images)) {
      for (const img of images) {
        if (img && typeof img === 'object' && typeof (img as { uri?: unknown }).uri === 'string') {
          const uri = (img as { uri: string }).uri.trim()
          if (uri && !uri.startsWith('data:')) {
            throw new Error('暂不支持引用外部贴图文件的多文件 .gltf，请改用单文件 .glb 格式')
          }
        }
      }
    }
  }
}

/** 释放原始 glTF 材质及其关联的纹理，防止显存泄漏。 */
function disposeOriginalMaterials(root: Object3D): void {
  const materials = new Set<Material>()
  root.traverse(obj => {
    if (obj instanceof Mesh) {
      if (Array.isArray(obj.material)) {
        for (const m of obj.material) materials.add(m)
      } else if (obj.material) {
        materials.add(obj.material)
      }
    }
  })
  for (const mat of materials) {
    for (const val of Object.values(mat as unknown as Record<string, unknown>)) {
      if (val && typeof val === 'object' && 'isTexture' in val) {
        const maybeDisposable = val as unknown as { dispose?: () => void }
        if (typeof maybeDisposable.dispose === 'function') {
          try {
            maybeDisposable.dispose()
          } catch {
            /* 忽略纹理释放异常 */
          }
        }
      }
    }
    try {
      mat.dispose()
    } catch {
      /* 忽略材质释放异常 */
    }
  }
}

/** 规范化单个网格几何体：完整保留蒙皮与形态目标属性，补齐缺失法线/UV 并生成切线空间。 */
function prepareMeshGeometry(geo: BufferGeometry): { geometry: BufferGeometry; hadOriginalUv: boolean } {
  const posAttr = geo.getAttribute('position')
  const vertexCount = posAttr ? posAttr.count : 0

  // 若少数非标准导出器将 skinIndex 写为浮点数组，转为 Uint16 以匹配 WebGPU uvec4 蒙皮管线
  const skinIndexAttr = geo.getAttribute('skinIndex')
  if (skinIndexAttr && skinIndexAttr.array instanceof Float32Array) {
    const u16 = new Uint16Array(skinIndexAttr.array.length)
    for (let i = 0; i < u16.length; i++) u16[i] = Math.max(0, Math.round(skinIndexAttr.array[i] ?? 0))
    geo.setAttribute('skinIndex', new Uint16BufferAttribute(u16, skinIndexAttr.itemSize))
  }

  if (!geo.getAttribute('normal') && vertexCount > 0) {
    geo.computeVertexNormals()
  }

  const hadOriginalUv = Boolean(geo.getAttribute('uv'))
  if (!hadOriginalUv && vertexCount > 0) {
    geo.setAttribute('uv', new BufferAttribute(new Float32Array(vertexCount * 2), 2))
  }

  if (!geo.getAttribute('tangent') && vertexCount > 0) {
    if (hadOriginalUv && geo.getAttribute('normal')) {
      const hasMorphs = Object.keys(geo.morphAttributes).length > 0
      // 含形态目标的索引网格优先就地 computeTangents，避免非索引展开成倍放大 Morph 缓冲；其余走 MikkTSpace
      if (hasMorphs && geo.index) {
        try {
          geo.computeTangents()
        } catch {
          /* 回退 MikkTSpace */
        }
      }
      if (!geo.getAttribute('tangent')) {
        try {
          computeMikkTSpaceTangents(geo, MikkTSpace)
        } catch {
          try {
            if (geo.index) geo.computeTangents()
          } catch {
            /* 走下方默认缓冲兜底 */
          }
        }
      }
    }
    if (!geo.getAttribute('tangent')) {
      const count = geo.getAttribute('position')?.count ?? 0
      const fallback = new Float32Array(count * 4)
      for (let i = 0; i < count; i++) {
        fallback[i * 4] = 1
        fallback[i * 4 + 3] = 1
      }
      geo.setAttribute('tangent', new BufferAttribute(fallback, 4))
    }
  }

  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  return { geometry: geo, hadOriginalUv }
}

/** 从二进制 `Blob` 解析 `.glb` / 自包含 `.gltf` 并完成全部几何预处理。 */
export async function parseModelBlob(blob: Blob, filename: string): Promise<ParsedModelAsset> {
  const buffer = await blob.arrayBuffer()
  inspectGltfHeader(buffer, filename)

  const loader = new GLTFLoader()
  loader.setDRACOLoader(getDracoLoader())
  loader.setMeshoptDecoder(MeshoptDecoder)

  const gltf = await loader.parseAsync(buffer, '')
  const root = gltf.scene
  root.updateMatrixWorld(true)

  const diagnostics: Omit<SceneDiagnostic, 'modelId'>[] = []
  if (blob.size > MODEL_WARN_BYTES) {
    diagnostics.push({
      code: 'size-warning',
      message: `模型文件体积较大（${(blob.size / (1024 * 1024)).toFixed(1)} MB），加载与显存占用可能偏高`,
    })
  }

  const associations = gltf.parser?.associations
  const slotsMap = new Map<string, SceneMaterialSlot>()
  const meshEntries: SceneMeshEntry[] = []
  const parsedMeshes: ParsedModelMesh[] = []

  // 为每个节点构建稳定层级路径（同级同名节点自动追加序号区分）
  const usedPaths = new Map<string, number>()

  function buildHierarchyPath(obj: Object3D): string {
    const parts: string[] = []
    let cur: Object3D | null = obj
    while (cur && cur !== root) {
      parts.push((cur.name || cur.type || 'Node').replace(/[/#]/g, '_'))
      cur = cur.parent
    }
    parts.reverse()
    const base = parts.join('/') || 'Root'
    const seq = usedPaths.get(base) ?? 0
    usedPaths.set(base, seq + 1)
    return `${base}#${seq}`
  }

  function resolveSlotKey(mat: Material | undefined): SceneMaterialSlot {
    if (!mat) {
      const key = 'm_default'
      let slot = slotsMap.get(key)
      if (!slot) {
        slot = { key, name: '默认材质槽' }
        slotsMap.set(key, slot)
      }
      return slot
    }
    const assoc = associations?.get(mat) as { materials?: number; index?: number } | undefined
    const matIndex = typeof assoc?.materials === 'number' ? assoc.materials : assoc?.index
    const key =
      typeof matIndex === 'number' && Number.isInteger(matIndex) && matIndex >= 0
        ? `m${matIndex}`
        : `m_ext_${slotsMap.size}`
    let slot = slotsMap.get(key)
    if (!slot) {
      const displayName = mat.name?.trim() || (typeof matIndex === 'number' ? `材质槽 ${matIndex + 1}` : `材质槽 ${slotsMap.size + 1}`)
      slot = { key, name: displayName }
      slotsMap.set(key, slot)
    }
    return slot
  }

  const wholeBox = new Box3()
  const tempBox = new Box3()
  const seenGeos = new Set<BufferGeometry>()
  const skeletonsSet = new Set<Skeleton>()

  root.traverse(obj => {
    // 关闭模型自带灯光避免干扰工作室 HDR 棚拍照明（保留节点层级不破坏骨骼父子关系）
    if ((obj as { isLight?: boolean }).isLight) {
      obj.visible = false
      if ('intensity' in obj) (obj as { intensity: number }).intensity = 0
      return
    }
    if (!(obj instanceof Mesh)) return
    const rawGeo = obj.geometry as BufferGeometry | undefined
    if (!rawGeo || !rawGeo.getAttribute('position')) return

    const isSkinned = obj instanceof SkinnedMesh
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material
    const slot = resolveSlotKey(mat)
    const meshPath = buildHierarchyPath(obj)
    const meshName = obj.name?.trim() || `网格 ${meshEntries.length + 1}`

    // 多个网格共用同一份原始几何体时克隆独立副本，避免后续按网格补全 Attribute 互相污染
    const targetGeo = seenGeos.has(rawGeo) ? rawGeo.clone() : rawGeo
    seenGeos.add(targetGeo)
    if (obj.geometry !== targetGeo) obj.geometry = targetGeo

    const { geometry, hadOriginalUv } = prepareMeshGeometry(targetGeo)

    if (isSkinned) {
      obj.frustumCulled = false
      if (obj.skeleton) {
        skeletonsSet.add(obj.skeleton)
        obj.skeleton.update()
      }
      obj.computeBoundingBox()
      obj.computeBoundingSphere()
      if (obj.boundingBox && !obj.boundingBox.isEmpty()) {
        tempBox.copy(obj.boundingBox).applyMatrix4(obj.matrixWorld)
        wholeBox.union(tempBox)
      }
    } else if (geometry.boundingBox && !geometry.boundingBox.isEmpty()) {
      tempBox.copy(geometry.boundingBox).applyMatrix4(obj.matrixWorld)
      wholeBox.union(tempBox)
    }

    if (!hadOriginalUv) {
      diagnostics.push({
        code: 'missing-uv',
        meshPath,
        message: `网格「${meshName}」缺少 UV 坐标，已注入全零 UV（依赖 UV 的纹理节点将退化为单色）`,
      })
    }

    meshEntries.push({ path: meshPath, name: meshName, slotKey: slot.key })
    parsedMeshes.push({
      path: meshPath,
      name: meshName,
      slotKey: slot.key,
      mesh: obj,
      geometry,
      hadOriginalUv,
      isSkinned,
    })
  })

  disposeOriginalMaterials(root)

  if (parsedMeshes.length === 0) {
    throw new Error('模型中未找到任何有效网格几何体')
  }

  const centerVec = new Vector3()
  const sphere = new Sphere()
  if (!wholeBox.isEmpty()) {
    wholeBox.getCenter(centerVec)
    wholeBox.getBoundingSphere(sphere)
  }
  const radius = Number.isFinite(sphere.radius) && sphere.radius > 1e-5 ? sphere.radius : 1

  const slots = [...slotsMap.values()].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }))
  const animations = gltf.animations ?? []
  const animationClips: SceneModelAnimationClipInfo[] = animations.map((clip, index) => ({
    index,
    name: clip.name?.trim() || `动画 ${index + 1}`,
    duration: Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0,
  }))
  const restPose = captureModelRestPose(root)

  return {
    sceneRoot: root,
    skeletons: [...skeletonsSet],
    animations,
    animationClips,
    restPose,
    slots,
    meshes: meshEntries,
    parsedMeshes,
    center: [centerVec.x, centerVec.y, centerVec.z],
    radius,
    diagnostics,
  }
}

/**
 * 检查目标网格几何体是否包含着色器声明的全部自定义 Attribute；
 * 若缺失则自动注入同名同类型的全零顶点缓冲防止 WebGPU 管线创建失败，并返回对应诊断警告列表。
 */
export function ensureGeometryCustomAttributes(
  geometry: BufferGeometry,
  meshName: string,
  meshPath: string,
  modelId: string,
  requiredAttributes: readonly MaterialAttributeDef[],
): SceneDiagnostic[] {
  const warnings: SceneDiagnostic[] = []
  if (requiredAttributes.length === 0) return warnings

  const vertexCount = geometry.getAttribute('position')?.count ?? 0
  if (vertexCount <= 0) return warnings

  for (const attr of requiredAttributes) {
    const safeName = sanitizeShaderIdent(attr.name, '')
    if (!safeName) continue
    if (geometry.getAttribute(safeName)) continue

    const itemSize = Math.max(1, Math.min(4, laneCount(attr.type)))
    const family = laneType(attr.type)
    const array =
      family === 'int'
        ? new Int32Array(vertexCount * itemSize)
        : family === 'uint'
          ? new Uint32Array(vertexCount * itemSize)
          : new Float32Array(vertexCount * itemSize)
    geometry.setAttribute(safeName, new BufferAttribute(array, itemSize))
    warnings.push({
      code: 'missing-attribute',
      modelId,
      meshPath,
      message: `网格「${meshName}」缺少着色器声明的顶点属性「${safeName}」，已自动注入全零缓冲`,
    })
  }

  return warnings
}

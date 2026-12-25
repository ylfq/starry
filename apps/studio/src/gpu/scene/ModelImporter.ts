/**
 * 3D 模型导入与几何预处理器（`.glb` 与自包含 `.gltf`）。
 * 特性：
 * - 本地打包 Draco / Meshopt 解码器（零外网依赖）；
 * - 拦截依赖外部 `.bin`/贴图的多文件 `.gltf` 以及带必需扩展 `KHR_texture_basisu` 的文件并给出明确中文错误；
 * - 丢弃原始材质与贴图，仅提取静态网格几何体与材质槽/网格层级清单；
 * - 蒙皮网格按绑定姿势转为静态网格并生成诊断提示；
 * - 自动补齐缺失法线、注入全零 UV（记录警告）并调用 Three.js 自带 MikkTSpace 生成切线空间；
 * - 支持按着色器声明的自定义 Attribute 按需注入全零顶点缓冲，防止 WebGPU 渲染管线创建失败。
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
  Matrix4,
  Mesh,
  SkinnedMesh,
  Sphere,
  Vector3,
  type Material,
  type Object3D,
} from 'three/webgpu'
import { sanitizeShaderIdent, type MaterialAttributeDef } from '../../graph'
import { laneCount, laneType } from '../../math'
import type { SceneDiagnostic, SceneMaterialSlot, SceneMeshEntry } from './SceneTypes'

/** 模型体积警告阈值（200 MB）。 */
export const MODEL_WARN_BYTES = 200 * 1024 * 1024

/** 单个解析后的模型网格几何记录。 */
export interface ParsedModelMesh {
  readonly path: string
  readonly name: string
  readonly slotKey: string
  readonly geometry: BufferGeometry
  readonly hadOriginalUv: boolean
  readonly wasSkinned: boolean
}

/** 模型完整解析结果（含归一化中心/半径、材质槽清单、网格几何体及诊断信息）。 */
export interface ParsedModelAsset {
  readonly slots: SceneMaterialSlot[]
  readonly meshes: SceneMeshEntry[]
  readonly parsedMeshes: readonly ParsedModelMesh[]
  readonly center: [number, number, number]
  readonly radius: number
  readonly diagnostics: Omit<SceneDiagnostic, 'modelId'>[]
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

/** 规范化单个网格几何体：剥离蒙皮属性、补法线、处理缺失 UV 并生成 MikkTSpace 切线。 */
function prepareMeshGeometry(
  rawGeo: BufferGeometry,
  worldMatrix: Matrix4,
): { geometry: BufferGeometry; hadOriginalUv: boolean } {
  const geo = rawGeo.clone()
  // 静态化：丢弃蒙皮与变形目标属性，应用烘焙后的世界矩阵
  geo.deleteAttribute('skinIndex')
  geo.deleteAttribute('skinWeight')
  geo.morphAttributes = {}
  geo.applyMatrix4(worldMatrix)

  const posAttr = geo.getAttribute('position')
  const vertexCount = posAttr ? posAttr.count : 0

  if (!geo.getAttribute('normal') && vertexCount > 0) {
    geo.computeVertexNormals()
  }

  const hadOriginalUv = Boolean(geo.getAttribute('uv'))
  if (!hadOriginalUv && vertexCount > 0) {
    geo.setAttribute('uv', new BufferAttribute(new Float32Array(vertexCount * 2), 2))
  }

  if (!geo.getAttribute('tangent') && vertexCount > 0) {
    if (hadOriginalUv && geo.getAttribute('normal')) {
      try {
        // MikkTSpace 要求非索引三角形或可展开几何体，Three 自带工具在必要时会转换并写入 vec4 tangent
        computeMikkTSpaceTangents(geo, MikkTSpace)
      } catch {
        // 退化三角形或非标准拓扑兜底：尝试 computeTangents，若仍失败注入默认切线缓冲
        try {
          if (geo.index) geo.computeTangents()
        } catch {
          /* 走下方默认缓冲兜底 */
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
  let hasSkinnedAny = false

  root.traverse(obj => {
    if (!(obj instanceof Mesh)) return
    const rawGeo = obj.geometry as BufferGeometry | undefined
    if (!rawGeo || !rawGeo.getAttribute('position')) return

    const wasSkinned = obj instanceof SkinnedMesh
    if (wasSkinned) hasSkinnedAny = true

    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material
    const slot = resolveSlotKey(mat)
    const meshPath = buildHierarchyPath(obj)
    const meshName = obj.name?.trim() || `网格 ${meshEntries.length + 1}`

    const { geometry, hadOriginalUv } = prepareMeshGeometry(rawGeo, obj.matrixWorld)
    if (geometry.boundingBox) {
      wholeBox.union(geometry.boundingBox)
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
      geometry,
      hadOriginalUv,
      wasSkinned,
    })
  })

  if (hasSkinnedAny) {
    diagnostics.push({
      code: 'skinned-baked',
      message: '模型包含蒙皮网格，第一版已按绑定姿势转换为静态网格',
    })
  }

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

  return {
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

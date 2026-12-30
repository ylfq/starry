/**
 * 3D 模型导入与几何预处理器（`.glb` 与自包含 `.gltf`）。
 * 特性：
 * - 本地打包 Draco / Meshopt 解码器（零外网依赖）；
 * - 拦截依赖外部 `.bin`/贴图的多文件 `.gltf` 以及带必需扩展 `KHR_texture_basisu` 的文件并给出明确中文错误；
 * - 保留模型内嵌贴图资源（含材质槽通道语义、色彩空间、采样器配置与原始二进制载荷）供着色器引用，同时释放临时解析材质防止显存泄漏；
 * - 完整保留原始场景层级、`SkinnedMesh`、骨骼 `Skeleton`、`skinIndex`/`skinWeight`、形态目标（Morph Targets）与骨骼动画片段；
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
  ClampToEdgeWrapping,
  Group,
  Mesh,
  MirroredRepeatWrapping,
  NearestFilter,
  NearestMipmapLinearFilter,
  NearestMipmapNearestFilter,
  SkinnedMesh,
  Sphere,
  SRGBColorSpace,
  Uint16BufferAttribute,
  Vector3,
  type AnimationClip,
  type Material,
  type Object3D,
  type Skeleton,
  type Texture,
} from 'three/webgpu'
import {
  sanitizeShaderIdent,
  type MaterialAttributeDef,
  type TextureColorSpace,
  type TextureFilterMode,
  type TextureWrapMode,
} from '../../graph'
import { laneCount, laneType } from '../../math'
import {
  MODEL_TEXTURE_ROLE_META,
  modelTextureRoleLabel,
  type ModelTextureRole,
  type SceneDiagnostic,
  type SceneMaterialSlot,
  type SceneMeshEntry,
  type SceneModelAnimationClipInfo,
  type SceneModelTextureUsage,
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

/** 从 glTF / GLB 模型中提取的单张内置贴图及其语义绑定记录（保留无损二进制载荷供写入 `AssetBlobStore`）。 */
export interface ExtractedModelTexture {
  readonly sourceKey: string
  readonly name: string
  readonly blob: Blob
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly colorSpace: TextureColorSpace
  readonly wrap: TextureWrapMode
  readonly filter: TextureFilterMode
  readonly usages: SceneModelTextureUsage[]
}

/** 模型完整解析结果（保留原始场景层级、骨骼、动画片段、初始绑定姿势快照、归一化中心/半径、材质槽清单、提取贴图及诊断信息）。 */
export interface ParsedModelAsset {
  readonly sceneRoot: Group
  readonly skeletons: readonly Skeleton[]
  readonly animations: readonly AnimationClip[]
  readonly animationClips: readonly SceneModelAnimationClipInfo[]
  readonly restPose: readonly RestPoseNodeSnapshot[]
  readonly slots: SceneMaterialSlot[]
  readonly meshes: SceneMeshEntry[]
  readonly parsedMeshes: readonly ParsedModelMesh[]
  readonly textures: readonly ExtractedModelTexture[]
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

const MATERIAL_TEXTURE_ROLE_PROPS: readonly { readonly prop: string; readonly role: ModelTextureRole }[] = [
  { prop: 'map', role: 'baseColor' },
  { prop: 'normalMap', role: 'normal' },
  { prop: 'roughnessMap', role: 'roughness' },
  { prop: 'metalnessMap', role: 'metalness' },
  { prop: 'aoMap', role: 'occlusion' },
  { prop: 'emissiveMap', role: 'emissive' },
  { prop: 'alphaMap', role: 'alpha' },
  { prop: 'bumpMap', role: 'bump' },
  { prop: 'clearcoatMap', role: 'clearcoat' },
  { prop: 'clearcoatRoughnessMap', role: 'clearcoatRoughness' },
  { prop: 'clearcoatNormalMap', role: 'clearcoatNormal' },
  { prop: 'sheenColorMap', role: 'sheenColor' },
  { prop: 'sheenRoughnessMap', role: 'sheenRoughness' },
  { prop: 'specularIntensityMap', role: 'specular' },
  { prop: 'specularColorMap', role: 'specularColor' },
  { prop: 'transmissionMap', role: 'transmission' },
  { prop: 'thicknessMap', role: 'thickness' },
  { prop: 'iridescenceMap', role: 'iridescence' },
  { prop: 'iridescenceThicknessMap', role: 'iridescenceThickness' },
  { prop: 'anisotropyMap', role: 'anisotropy' },
]

function wrapFromThreeTexture(tex: Texture): TextureWrapMode {
  if (tex.wrapS === ClampToEdgeWrapping && tex.wrapT === ClampToEdgeWrapping) return 'clamp'
  if (tex.wrapS === MirroredRepeatWrapping || tex.wrapT === MirroredRepeatWrapping) return 'mirror'
  return 'repeat'
}

function filterFromThreeTexture(tex: Texture): TextureFilterMode {
  if (
    tex.magFilter === NearestFilter ||
    tex.minFilter === NearestFilter ||
    tex.minFilter === NearestMipmapNearestFilter ||
    tex.minFilter === NearestMipmapLinearFilter
  ) {
    return 'nearest'
  }
  return 'linear'
}

function colorSpaceForTextureRole(tex: Texture, role: ModelTextureRole): TextureColorSpace {
  if (tex.colorSpace === SRGBColorSpace) return 'srgb'
  return MODEL_TEXTURE_ROLE_META[role]?.colorSpace ?? 'linear'
}

function sniffImageMime(bytes: Uint8Array, declared?: unknown): string {
  if (typeof declared === 'string') {
    const clean = declared.trim().toLowerCase()
    if (clean === 'image/jpg') return 'image/jpeg'
    if (clean.startsWith('image/')) return clean
  }
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif'
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp'
  }
  return 'image/png'
}

function decodeDataUriToBlob(uri: string): Blob | null {
  const comma = uri.indexOf(',')
  if (comma < 0) return null
  const meta = uri.slice(0, comma)
  const payload = uri.slice(comma + 1)
  const mimeMatch = /^data:([^;,]+)/i.exec(meta)
  const declaredMime = mimeMatch?.[1]
  try {
    if (/;base64/i.test(meta)) {
      const bin = atob(payload)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return new Blob([bytes], { type: sniffImageMime(bytes, declaredMime) })
    }
    const decoded = decodeURIComponent(payload)
    const bytes = new TextEncoder().encode(decoded)
    return new Blob([bytes], { type: sniffImageMime(bytes, declaredMime) })
  } catch {
    return null
  }
}

function readDimensionsFromImageLike(image: unknown): { width?: number; height?: number } {
  if (!image || typeof image !== 'object') return {}
  const rec = image as { naturalWidth?: unknown; naturalHeight?: unknown; width?: unknown; height?: unknown }
  const rawW = typeof rec.naturalWidth === 'number' && rec.naturalWidth > 0 ? rec.naturalWidth : rec.width
  const rawH = typeof rec.naturalHeight === 'number' && rec.naturalHeight > 0 ? rec.naturalHeight : rec.height
  const width = typeof rawW === 'number' && Number.isFinite(rawW) && rawW >= 1 && rawW <= 8192 ? Math.round(rawW) : undefined
  const height = typeof rawH === 'number' && Number.isFinite(rawH) && rawH >= 1 && rawH <= 8192 ? Math.round(rawH) : undefined
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }
}

async function readDimensionsFromBlob(blob: Blob): Promise<{ width?: number; height?: number }> {
  if (typeof createImageBitmap !== 'function') return {}
  try {
    const bmp = await createImageBitmap(blob)
    try {
      const width = bmp.width >= 1 && bmp.width <= 8192 ? bmp.width : undefined
      const height = bmp.height >= 1 && bmp.height <= 8192 ? bmp.height : undefined
      return {
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
      }
    } finally {
      bmp.close()
    }
  } catch {
    return {}
  }
}

async function encodeImageLikeToPngBlob(image: unknown): Promise<{
  blob: Blob
  width?: number
  height?: number
} | null> {
  if (typeof document === 'undefined' || !image || typeof image !== 'object') return null
  const dims = readDimensionsFromImageLike(image)
  if (!dims.width || !dims.height) return null
  const canvas = document.createElement('canvas')
  canvas.width = dims.width
  canvas.height = dims.height
  const ctx2d = canvas.getContext('2d')
  if (!ctx2d) return null
  try {
    ctx2d.drawImage(image as CanvasImageSource, 0, 0, dims.width, dims.height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) return null
    return { blob, width: dims.width, height: dims.height }
  } catch {
    return null
  }
}

function cleanTextureDisplayName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.startsWith('data:')) return ''
  // 去掉末尾路径段前的目录与常见图片后缀，保持简短易读
  const base = trimmed.split(/[\\/]/).pop() ?? trimmed
  return base.replace(/\.(png|jpe?g|webp|bmp|gif|avif)$/i, '').trim().slice(0, 64)
}

interface GltfParserLike {
  readonly json?: {
    readonly images?: readonly {
      readonly name?: string
      readonly uri?: string
      readonly bufferView?: number
      readonly mimeType?: string
    }[]
    readonly textures?: readonly {
      readonly name?: string
      readonly source?: number
      readonly extensions?: Record<string, { readonly source?: number }>
    }[]
  }
  readonly associations?: Map<unknown, { readonly materials?: number; readonly textures?: number; readonly index?: number }>
  getDependency?: (type: string, index: number) => Promise<unknown>
}

function resolveGltfImageSourceIndex(parser: GltfParserLike | undefined, textureIndex: number | undefined): number | undefined {
  if (textureIndex === undefined || !Number.isInteger(textureIndex) || textureIndex < 0) return undefined
  const texDef = parser?.json?.textures?.[textureIndex]
  if (!texDef) return undefined
  if (typeof texDef.source === 'number' && Number.isInteger(texDef.source) && texDef.source >= 0) {
    return texDef.source
  }
  // 兼容 EXT_texture_webp 等扩展把 source 写在 extensions 内
  if (texDef.extensions && typeof texDef.extensions === 'object') {
    for (const ext of Object.values(texDef.extensions)) {
      if (ext && typeof ext.source === 'number' && Number.isInteger(ext.source) && ext.source >= 0) {
        return ext.source
      }
    }
  }
  return undefined
}

/**
 * 在销毁原始临时 glTF 材质前提取模型中全部内嵌贴图资源（无损提取 `bufferView`/`data:` 二进制载荷，
 * 按图像源自动去重，并记录其在各材质槽上的 PBR 语义角色与 glTF 采样器配置）。
 */
async function extractModelTextures(
  root: Object3D,
  parser: GltfParserLike | undefined,
  resolveSlot: (mat: Material | undefined) => SceneMaterialSlot,
): Promise<ExtractedModelTexture[]> {
  interface TextureAccumulator {
    readonly sourceKey: string
    readonly sourceIndex?: number | undefined
    rawName: string
    sampleTex?: Texture | undefined
    colorSpace?: TextureColorSpace | undefined
    wrap?: TextureWrapMode | undefined
    filter?: TextureFilterMode | undefined
    readonly usages: SceneModelTextureUsage[]
    readonly usageKeys: Set<string>
  }

  const accumulators = new Map<string, TextureAccumulator>()
  const slotNameByKey = new Map<string, string>()
  const seenMaterials = new Set<Material>()
  let fallbackSeq = 0
  const fallbackKeyByImage = new WeakMap<object, string>()
  const identityByThreeSource = new Map<
    unknown,
    { sourceKey: string; sourceIndex?: number | undefined; textureIndex?: number | undefined }
  >()

  if (parser?.associations) {
    for (const [obj, assoc] of parser.associations.entries()) {
      if (!obj || typeof obj !== 'object' || !('isTexture' in obj)) continue
      const texIndex = typeof assoc?.textures === 'number' ? assoc.textures : undefined
      if (texIndex === undefined) continue
      const srcIndex = resolveGltfImageSourceIndex(parser, texIndex)
      const identity =
        srcIndex !== undefined
          ? { sourceKey: `i${srcIndex}`, sourceIndex: srcIndex, textureIndex: texIndex }
          : { sourceKey: `t${texIndex}`, textureIndex: texIndex }
      const threeSrc = (obj as Texture).source
      if (threeSrc && !identityByThreeSource.has(threeSrc)) {
        identityByThreeSource.set(threeSrc, identity)
      }
    }
  }

  function getOrCreateAcc(sourceKey: string, sourceIndex?: number): TextureAccumulator {
    let acc = accumulators.get(sourceKey)
    if (!acc) {
      acc = {
        sourceKey,
        sourceIndex,
        rawName: '',
        usages: [],
        usageKeys: new Set(),
      }
      accumulators.set(sourceKey, acc)
    }
    return acc
  }

  function resolveTextureIdentity(tex: Texture): {
    sourceKey: string
    sourceIndex?: number | undefined
    textureIndex?: number | undefined
  } {
    const assoc = parser?.associations?.get(tex)
    const texIndex = typeof assoc?.textures === 'number' ? assoc.textures : undefined
    const srcIndex = resolveGltfImageSourceIndex(parser, texIndex)
    if (srcIndex !== undefined) {
      return { sourceKey: `i${srcIndex}`, sourceIndex: srcIndex, textureIndex: texIndex }
    }
    if (texIndex !== undefined) {
      return { sourceKey: `t${texIndex}`, textureIndex: texIndex }
    }
    // 兼容 GLTFLoader 在 texCoord > 0 时对纹理执行 texture.clone() 导致 associations 丢失的场景
    const viaSource = tex.source ? identityByThreeSource.get(tex.source) : undefined
    if (viaSource) return viaSource
    const imgObj = tex.image && typeof tex.image === 'object' ? (tex.image as object) : null
    if (imgObj) {
      let existing = fallbackKeyByImage.get(imgObj)
      if (!existing) {
        existing = `x${fallbackSeq++}`
        fallbackKeyByImage.set(imgObj, existing)
      }
      return { sourceKey: existing }
    }
    return { sourceKey: `x${fallbackSeq++}` }
  }

  function recordMaterialTextures(mat: Material): void {
    if (seenMaterials.has(mat)) return
    seenMaterials.add(mat)
    const slot = resolveSlot(mat)
    slotNameByKey.set(slot.key, slot.name)
    const matRec = mat as unknown as Record<string, unknown>

    const roughTex = matRec.roughnessMap as Texture | null | undefined
    const metalTex = matRec.metalnessMap as Texture | null | undefined
    const roughId = roughTex && typeof roughTex === 'object' && 'isTexture' in roughTex ? resolveTextureIdentity(roughTex) : null
    const metalId = metalTex && typeof metalTex === 'object' && 'isTexture' in metalTex ? resolveTextureIdentity(metalTex) : null
    const sharesMetallicRoughness = Boolean(roughId && metalId && roughId.sourceKey === metalId.sourceKey)

    for (const { prop, role: rawRole } of MATERIAL_TEXTURE_ROLE_PROPS) {
      if (sharesMetallicRoughness && prop === 'metalnessMap') continue
      const val = matRec[prop]
      if (!val || typeof val !== 'object' || !('isTexture' in val)) continue
      const tex = val as Texture
      const role: ModelTextureRole = sharesMetallicRoughness && prop === 'roughnessMap' ? 'metallicRoughness' : rawRole
      const id = resolveTextureIdentity(tex)
      const acc = getOrCreateAcc(id.sourceKey, id.sourceIndex)

      if (!acc.sampleTex) acc.sampleTex = tex
      if (!acc.rawName) {
        const texDefName = id.textureIndex !== undefined ? parser?.json?.textures?.[id.textureIndex]?.name : undefined
        const imgDefName = id.sourceIndex !== undefined ? parser?.json?.images?.[id.sourceIndex]?.name : undefined
        const imgDefUri = id.sourceIndex !== undefined ? parser?.json?.images?.[id.sourceIndex]?.uri : undefined
        acc.rawName =
          cleanTextureDisplayName(tex.name || '') ||
          cleanTextureDisplayName(texDefName || '') ||
          cleanTextureDisplayName(imgDefName || '') ||
          cleanTextureDisplayName(imgDefUri || '')
      }

      const colorSpace = colorSpaceForTextureRole(tex, role)
      const wrap = wrapFromThreeTexture(tex)
      const filter = filterFromThreeTexture(tex)
      const uvChannel = typeof tex.channel === 'number' && Number.isInteger(tex.channel) && tex.channel > 0 ? tex.channel : undefined

      // 优先以基础色/自发光等彩色通道决定默认色彩空间，其余保留首次采样器推荐
      if (!acc.colorSpace || (colorSpace === 'srgb' && (role === 'baseColor' || role === 'emissive'))) {
        acc.colorSpace = colorSpace
      }
      if (!acc.wrap) acc.wrap = wrap
      if (!acc.filter) acc.filter = filter

      const usageKey = `${slot.key}|${role}|${uvChannel ?? 0}`
      if (!acc.usageKeys.has(usageKey)) {
        acc.usageKeys.add(usageKey)
        acc.usages.push({
          slotKey: slot.key,
          role,
          colorSpace,
          wrap,
          filter,
          ...(uvChannel !== undefined ? { uvChannel } : {}),
        })
      }
    }
  }

  root.traverse(obj => {
    if (!(obj instanceof Mesh)) return
    if (Array.isArray(obj.material)) {
      for (const m of obj.material) {
        if (m) recordMaterialTextures(m)
      }
    } else if (obj.material) {
      recordMaterialTextures(obj.material)
    }
  })

  // 兜底收录 glTF JSON 中声明但未绑定到标准材质槽的内嵌图像（例如自定义扩展或附加贴图）
  const jsonImages = parser?.json?.images ?? []
  for (let i = 0; i < jsonImages.length; i++) {
    const imgDef = jsonImages[i]
    if (!imgDef) continue
    const hasEmbedded =
      imgDef.bufferView !== undefined || (typeof imgDef.uri === 'string' && imgDef.uri.trim().startsWith('data:'))
    if (!hasEmbedded) continue
    const sourceKey = `i${i}`
    const acc = getOrCreateAcc(sourceKey, i)
    if (!acc.rawName) {
      acc.rawName = cleanTextureDisplayName(imgDef.name || '') || cleanTextureDisplayName(imgDef.uri || '')
    }
  }

  const results: ExtractedModelTexture[] = []
  const usedNames = new Map<string, number>()

  for (const acc of accumulators.values()) {
    let blob: Blob | null = null
    let dims: { width?: number; height?: number } = acc.sampleTex ? readDimensionsFromImageLike(acc.sampleTex.image) : {}

    if (acc.sourceIndex !== undefined) {
      const imgDef = jsonImages[acc.sourceIndex]
      if (imgDef?.bufferView !== undefined && parser?.getDependency) {
        try {
          const rawBuf = await parser.getDependency('bufferView', imgDef.bufferView)
          const bytes =
            rawBuf instanceof Uint8Array
              ? rawBuf
              : rawBuf instanceof ArrayBuffer
                ? new Uint8Array(rawBuf)
                : ArrayBuffer.isView(rawBuf)
                  ? new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength)
                  : null
          if (bytes && bytes.byteLength > 0) {
            const copy = new Uint8Array(bytes.byteLength)
            copy.set(bytes)
            blob = new Blob([copy], { type: sniffImageMime(copy, imgDef.mimeType) })
          }
        } catch {
          /* 回退至已解码纹理图像编码 */
        }
      } else if (typeof imgDef?.uri === 'string' && imgDef.uri.trim().startsWith('data:')) {
        blob = decodeDataUriToBlob(imgDef.uri.trim())
      }
    }

    if (!blob && acc.sampleTex?.image) {
      const encoded = await encodeImageLikeToPngBlob(acc.sampleTex.image)
      if (encoded) {
        blob = encoded.blob
        if (!dims.width && encoded.width) dims.width = encoded.width
        if (!dims.height && encoded.height) dims.height = encoded.height
      }
    }

    if (!blob) continue

    if (!dims.width || !dims.height) {
      dims = await readDimensionsFromBlob(blob)
    }

    let baseName = acc.rawName
    if (!baseName) {
      if (acc.usages.length > 0) {
        const firstUsage = acc.usages[0]!
        const slotLabel = slotNameByKey.get(firstUsage.slotKey) ?? firstUsage.slotKey
        const roleLabels = [...new Set(acc.usages.filter(u => u.slotKey === firstUsage.slotKey).map(u => modelTextureRoleLabel(u.role)))]
        baseName = `${slotLabel} · ${roleLabels.join('/')}`
      } else {
        baseName = `模型贴图 ${results.length + 1}`
      }
    }
    const trimmedName = baseName.slice(0, 72)
    const seq = usedNames.get(trimmedName) ?? 0
    usedNames.set(trimmedName, seq + 1)
    const finalName = seq === 0 ? trimmedName : `${trimmedName.slice(0, 66)} #${seq + 1}`

    results.push({
      sourceKey: acc.sourceKey,
      name: finalName,
      blob,
      ...(dims.width !== undefined ? { width: dims.width } : {}),
      ...(dims.height !== undefined ? { height: dims.height } : {}),
      colorSpace: acc.colorSpace ?? 'srgb',
      wrap: acc.wrap ?? 'repeat',
      filter: acc.filter ?? 'linear',
      usages: acc.usages,
    })
  }

  return results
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

  const extractedTextures = await extractModelTextures(
    root,
    gltf.parser as unknown as GltfParserLike | undefined,
    resolveSlotKey,
  )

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
    textures: extractedTextures,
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

/**
 * 全量节点输出端口、输入端口与面板属性的功能说明与悬浮提示（`PortTipContent`）构造器。
 * 保证画布端口、画布行内滑动/选择属性以及右侧检查器所有参数均展示「标题 + 同行类型标签 + 下方语义提示信息」。
 */

import type { PortTipContent } from '@starry/node-canvas'
import {
  aggregateIdFromKind,
  definitionOf,
  getActiveAggregateInterface,
  getAggregateDef,
  isAggregateInputKind,
  isAggregateKind,
  isAggregateOutputKind,
  isTexturePortType,
  nodeLabel,
  type GNode,
  type InputPort,
  type Kind,
  type OutputPort,
  type Param,
  type PortType,
} from '../graph'
import { laneType } from '../math'
import { portTypes, uniformTypeStyle } from './PortTypes'

/** 多输出节点各具名输出通道的语义说明字典。 */
const multiOutputDescriptions: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  uv: {
    uv0: '读取网格主纹理映射坐标通道 UV 0（未接自定义属性时的标准 2D 采样坐标）',
    uv1: '读取网格第二套纹理映射坐标通道 UV 1（常用于烘焙光照贴图或细节层）',
    uv2: '读取网格第三套纹理映射坐标通道 UV 2',
    uv3: '读取网格第四套纹理映射坐标通道 UV 3',
    pointUV: '点精灵图元内部归一化二维坐标（非点图元渲染时安全回退为 UV 0）',
  },
  voronoiNoise: {
    f1: '当前采样点到最近晶胞特征点的归一化距离 F1（常用作细胞中心高光或凹坑高度）',
    f2: '当前采样点到次近晶胞特征点的归一化距离 F2（与 F1 相减可提取晶胞裂纹边界）',
    cell: '当前采样点所属晶胞的稳定随机灰度值（同一晶胞内恒定，适合马赛克或分块着色）',
  },
  toClipSpace: {
    clip: '经 MVP 投影后的齐次裁剪空间四维坐标（可直接连入「顶点输出 · 裁剪空间顶点」）',
    ndc: '经透视除法（clip.xyz / clip.w）归一化后的标准设备坐标',
    screenUV: '由 NDC XY 映射至 [0, 1] 区间的归一化屏幕空间采样坐标',
  },
  cameraInfo: {
    position: '当前渲染相机在世界空间中的三维位置坐标',
    viewDir: '世界空间中从当前表面片元指向相机的单位视线方向向量',
    viewDirView: '相机观察（View）空间中从表面指向相机的单位视线方向向量',
    near: '当前渲染相机的近裁剪平面距离（cameraNear）',
    far: '当前渲染相机的远裁剪平面距离（cameraFar）',
    viewMatrix: '将世界空间变换至相机观察空间的 4×4 视图矩阵（cameraViewMatrix）',
    projectionMatrix: '将观察空间投影至齐次裁剪空间的 4×4 投影矩阵（cameraProjectionMatrix）',
    projectionInverse: '将裁剪空间反投影回观察空间的 4×4 逆投影矩阵（cameraProjectionMatrixInverse）',
    worldMatrix: '相机自身在世界空间中的 4×4 位姿变换矩阵（cameraWorldMatrix）',
    normalMatrix: '相机观察变换对应的 3×3 法线旋转矩阵（cameraNormalMatrix）',
  },
  time: {
    time: '全局连续运行时间（秒），受预览播放、暂停与重置控制',
    deltaTime: '当前渲染帧与上一帧之间的时间间隔（秒，deltaTime）',
    frameId: '渲染管线自启动以来累计的当前帧序号（u32，frameId）',
  },
  viewportInfo: {
    size: '当前渲染缓冲区的物理像素宽高尺寸 (width, height)（screenSize）',
    dpr: '当前显示设备的物理像素比（devicePixelRatio / screenDPR）',
    rect: '当前渲染视口的像素矩形区域 (x, y, width, height)（viewport）',
  },
  modelInfo: {
    position: '当前网格实例原点在世界空间中的三维坐标（modelPosition）',
    scale: '当前网格实例在世界空间中的三轴缩放比例（modelScale）',
    direction: '当前网格实例在世界空间中的局部前向朝向向量（modelDirection）',
    viewPosition: '当前网格实例原点在相机观察空间中的三维坐标（modelViewPosition）',
    radius: '当前网格几何体包围球半径（modelRadius）',
    worldMatrix: '将模型本地空间变换至世界空间的 4×4 矩阵（modelWorldMatrix）',
    worldMatrixInverse: '将世界空间反变换回模型本地空间的 4×4 逆矩阵（modelWorldMatrixInverse）',
    viewMatrix: '将模型本地空间直接变换至相机观察空间的 4×4 矩阵（modelViewMatrix）',
    normalMatrix: '将本地法线变换至世界空间的 3×3 逆转置法线矩阵（modelNormalMatrix）',
  },
  geometry: {
    position: '三维网格顶点在模型本地空间中的三维坐标（positionLocal）',
    normal: '三维网格表面在模型本地空间中的单位几何法线（normalLocal）',
    tangent: '网格本地空间的 MikkTSpace 单位切线向量 T（tangentLocal）',
    bitangent: '由法线、切线与手性符号叉乘求得的本地空间单位副切线向量 B（bitangentLocal）',
    tangentSign: '切线空间手性符号 W（+1 或 -1，决定副切线镜像朝向，tangent.w）',
    frontFacing: '判断当前渲染片元是否朝向相机正面（@builtin(front_facing)，适合双面材质正反面区分）',
    vertexColor: '网格顶点属性携带的线性 RGB 颜色分量（无顶点色属性时回退为纯白）',
    vertexAlpha: '网格顶点属性携带的 Alpha 不透明度分量（无顶点色属性时回退为 1）',
    vertexIndex: '当前顶点的 WebGPU 硬件内建索引 @builtin(vertex_index)',
    instanceIndex: '当前实例化网格绘制的硬件内建实例索引 @builtin(instance_index)',
    skinIndex: '骨骼蒙皮网格的 4 通道骨骼关节索引（uvec4，skinIndex）',
    skinWeight: '骨骼蒙皮网格对应的 4 通道骨骼影响权重（vec4，skinWeight）',
  },
  sampleTexture: {
    color: '对输入纹理按当前坐标与采样方式采样得到的 RGB 颜色（sRGB 纹理已自动解码至线性空间）',
    alpha: '对输入纹理采样得到的第四通道 Alpha 不透明度',
  },
  textureSize: {
    size: '目标 Mip 层级下的纹素像素维度向量（2D / 立方体 / 2D 数组为 uvec2，3D 体纹理为 uvec3）',
    width: '目标 Mip 层级下的 X 方向纹素宽度（u32）',
    height: '目标 Mip 层级下的 Y 方向纹素高度（u32）',
    depth: '目标 Mip 层级下的三维体纹理 Z 方向深度（u32）',
    layers: '二维纹理数组总层数（u32）',
  },
  triplanarCoord: {
    uvX: '沿 X 轴正交投射（采样 YZ 平面）生成的二维纹理坐标',
    uvY: '沿 Y 轴正交投射（采样 XZ 平面）生成的二维纹理坐标',
    uvZ: '沿 Z 轴正交投射（采样 XY 平面）生成的二维纹理坐标',
    weights: '按表面法线朝向与过渡锐度归一化后的 X / Y / Z 三轴投影混合权重',
  },
}

/** 未在端口或参数定义上显式内联 `description` 的输入/属性补充说明表。 */
const fallbackInputDescriptions: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  mix: {
    a: '混合系数为 0 时呈现的第一种输入颜色',
    b: '混合系数为 1 时呈现的第二种输入颜色',
    factor: '从颜色 A 过渡到颜色 B 的线性插值权重（0 为 A，1 为 B）',
  },
  multiply: {
    a: '参与逐通道相乘的基础底色',
    b: '与底色逐通道相乘调制的叠加颜色',
  },
  ramp: {
    factor: '驱动色带映射的归一化强度系数（未连线时默认取水平 UV.x）',
  },
  hsv: {
    color: '待执行色相、饱和度与明度调整的输入 RGB 颜色',
    saturation: '色彩饱和度缩放倍率（0 为去色灰阶，1 保持原饱和度，> 1 增强鲜艳度）',
    value: '色彩整体明度增益倍率（0 为纯黑，1 保持原亮度）',
  },
  heightToNormal: {
    height: '用于求屏幕空间偏导梯度并转换为切线法线贴图的标量高度场',
  },
  normalBlend: {
    base: '提供宏观曲面起伏朝向的切线空间基础法线贴图（[0, 1] RGB）',
    detail: '叠加在基础法线之上的高频微观细节法线贴图（[0, 1] RGB）',
  },
  parallaxUV: {
    coord: '施加视差偏移前的基础二维 UV 纹理坐标（未连线时默认取网格 UV 0）',
    height: '控制表面凹凸深浅的标量高度场（0.5 为基准平面）',
  },
  mapRange: {
    value: '待从源区间线性重映射到目标区间的标量或向量输入值',
    fromMin: '输入值所在源区间的下界起点（映射后对应目标最小值）',
    fromMax: '输入值所在源区间的上界终点（映射后对应目标最大值）',
    toMin: '重映射输出目标区间的下界起点',
    toMax: '重映射输出目标区间的上界终点',
  },
  triplanarCoord: {
    scale: '三轴正交平面投射坐标的整体平铺缩放倍率',
  },
  triplanarBlend: {
    x: 'X 轴投射平面采样得到的颜色或标量值',
    y: 'Y 轴投射平面采样得到的颜色或标量值',
    z: 'Z 轴投射平面采样得到的颜色或标量值',
    weights: '控制 X / Y / Z 三轴采样结果混合比例的三维权重向量（可接「三平面坐标 · 混合权重」）',
  },
  sampleTexture: {
    texture: '待采样的纹理句柄（支持二维纹理、立方体贴图、三维体纹理与二维纹理数组）',
    coord: '采样坐标或方向向量（2D / 数组为 UV vec2，立方体为 3D 方向，3D 体纹理为 UVW vec3）',
    layer: '二维纹理数组层索引（从 0 起，支持常数或着色器表达式驱动）',
    lod: '显式 Mip LOD 层级（0 为基础原图；兼容顶点着色器；直读模式下自动取整）',
    bias: '在自动 Mip 层级上叠加的偏移量（正值模糊，负值锐化）',
    ddx: '屏幕 X 方向 UV 偏导向量（未连线时自动取片元 dpdx）',
    ddy: '屏幕 Y 方向 UV 偏导向量（未连线时自动取片元 dpdy）',
    texel: '无过滤纹素直读使用的整数坐标（2D / 数组为 ivec2，3D 为 ivec3）',
    mode: '选择纹理采样方式（常规过滤 / 三平面 / 显式 LOD / Mip 偏移 / 偏导梯度 / 纹素直读 / 双三次平滑）',
  },
  textureSize: {
    texture: '待查询尺寸的纹理句柄（支持 2D / 立方体 / 3D / 2D 数组）',
    lod: '要查询的 Mip 层级（0 为基础分辨率）',
  },
  transform: {
    coord: '待施加齐次矩阵仿射变换的二维或三维空间坐标（未连线时默认取网格 UV 0）',
  },
  voronoiNoise: {
    coord: '采样细胞噪声所使用的二维或三维空间坐标（未连线时默认取网格 UV 0）',
  },
  materialOutput: {
    side: '控制网格三角形的光栅化剔除面（正面、背面或双面渲染）',
    wireframe: '开启后以网格线框拓扑模式渲染三维几何体表面',
  },
  mrtOutput: {
    side: '控制网格三角形的光栅化剔除面（正面、背面或双面渲染）',
    wireframe: '开启后以网格线框拓扑模式渲染三维几何体表面',
    mrt2Space: '选择 MRT 2 附件的数据编码空间',
    mrt3Space: '选择 MRT 3 附件的数据编码空间',
  },
  toClipSpace: {
    fromSpace: '指定输入三维坐标所处的来源坐标系（模型本地空间、世界空间或相机观察空间）',
  },
  spaceTransform: {
    fromSpace: '指定输入三维向量所处的来源坐标系（本地 / 世界 / 观察）',
    toSpace: '指定输出三维向量转换后的目标坐标系（本地 / 世界 / 观察）',
  },
  physicalMaterial: {
    enableClearcoat: '启用表层透明清漆车漆/亮油涂层反射计算',
    enableTransmission: '启用电介质透光折射、Beer-Lambert 体积吸收与色散计算',
    enableSheen: '启用织物微纤维丝绒边缘光泽与 EON 能量守恒粗糙漫反射层',
    enableIridescence: '启用基于薄膜光学干涉的肥皂泡/油膜虹彩反射层',
    enableAnisotropy: '启用拉丝金属各向异性高光、电介质高光调制与逆反射层',
    clearcoat: '表层透明清漆涂层的反射覆盖强度',
    clearcoatRoughness: '表层透明清漆涂层的微表面高光粗糙度',
    clearcoatNormal: '独立作用于清漆表层的切线空间法线贴图',
    clearcoatNormalScale: '清漆表层法线贴图的凹凸扰动缩放倍率',
    transmission: '光线穿透表面进入介质内部的光学透射比例',
    ior: '电介质材料的光学折射率（影响菲涅尔反射率与透射折射弯曲角）',
    thickness: '光线穿过半透明几何体内部计算的等效介质体积厚度',
    attenuationDistance: '透射光线在介质内衰减至吸收颜色时的特征传输距离',
    sheen: '织物或丝绒表面掠射角微纤维逆散射光泽强度',
    sheenRoughness: '微纤维丝绒光泽层的高光散射粗糙度',
    iridescence: '表面纳米薄膜干涉产生的视角相关彩虹色移强度',
    iridescenceIOR: '表面干涉薄膜层的光学折射率',
    anisotropy: '沿切线方向拉伸高光反射的各向异性强度',
    specularIntensity: '电介质表面基础镜面高光反射强度缩放系数',
  },
}

/** 解析节点输出端口的语义提示说明。 */
export function resolveOutputPortDescription(
  node: GNode,
  port: OutputPort,
  boundMaterialName?: string,
): string {
  if (port.description) return port.description

  if (port.key) {
    const multiHit = multiOutputDescriptions[node.kind]?.[port.key]
    if (multiHit) return multiHit
    if (node.kind === 'split') {
      return `从输入向量拆解提取出的 ${port.label} 通道标量分量`
    }
    if (node.kind === 'splitMatrix') {
      return `从输入方阵按列主序拆解提取出的${port.label}向量`
    }
  }

  if (node.kind === 'uniform') {
    if (boundMaterialName) {
      return `输出材质定义中自定义输入「${boundMaterialName}」的实时值（多处引用共享同一底层数据源）`
    }
    return '尚未绑定自定义输入，请先在「材质定义」中创建自定义输入并绑定'
  } else if (node.kind === 'attribute') {
    if (boundMaterialName) {
      return `读取网格自定义几何属性「${boundMaterialName}」（片元阶段自动插值传递）`
    }
    return '尚未绑定自定义几何属性，请先在「材质定义」中创建自定义几何属性并绑定'
  }

  if (isAggregateInputKind(node.kind)) {
    const portKey = typeof node.params.portKey === 'string' ? node.params.portKey : ''
    const spec = portKey ? getActiveAggregateInterface()?.inputs.find(p => p.key === portKey) : undefined
    if (spec) {
      const previewNote =
        spec.previewSource && spec.previewSource !== 'default'
          ? `（独立编辑预览时注入模拟${spec.previewSource === 'uv' ? '二维坐标' : spec.previewSource === 'position' ? '三维坐标' : '时钟'}）`
          : ''
      const customDesc = spec.description?.trim()
      if (customDesc) return `${customDesc}${previewNote}`
      return `输出自定义节点外部输入端口「${spec.label}」（${spec.key}）的实时传入值${previewNote}`
    }
    return '尚未绑定自定义输入端口，请在下拉选择器中选择「节点接口」中声明的输入端口'
  }
  if (isAggregateKind(node.kind) && port.key) {
    const agg = getAggregateDef(aggregateIdFromKind(node.kind))
    const spec = agg?.outputs.find(p => p.key === port.key)
    const customDesc = spec?.description?.trim()
    if (customDesc) return customDesc
    const style = portTypes[port.type]
    return `自定义节点「${agg?.name ?? nodeLabel(node)}」的输出端口「${port.label}」（${style.name}）`
  }

  const def = definitionOf(node.kind)
  if (def.description) return def.description

  const style = portTypes[port.type]
  return `输出「${nodeLabel(node)}」计算得到的「${port.label}」（${style.name}）`
}

/** 解析节点本地参数或输入端口的语义提示说明。 */
function resolveFieldDescription(
  kind: Kind,
  title: string,
  key: string,
  label: string,
  explicitDesc: string | undefined,
  param?: Param,
): string {
  if (explicitDesc && explicitDesc.trim()) return explicitDesc.trim()
  if (param?.description && param.description.trim()) return param.description.trim()

  const mapped = fallbackInputDescriptions[kind]?.[key]
  if (mapped) return mapped

  if (key === 'coord') {
    return `驱动「${title}」采样的二维或三维空间坐标（未连线时默认使用网格 UV 0）`
  }
  if (key === 'baseColor') {
    return `表面漫反射或金属反射的基础反照率颜色（自动从 sRGB 转换至线性空间参与光照）`
  }
  if (key === 'normal') {
    return `用于扰动表面微观光照朝向的切线空间 RGB 法线贴图（未连线时使用几何平滑法线）`
  }
  if (key === 'roughness') {
    return `控制微表面高光散射粗糙程度（0 为镜面锐利反射，1 为完全漫射粗糙表面）`
  }
  if (key === 'metallic') {
    return `控制材质介于电介质（0）与纯金属导体（1）之间的物理金属性权重`
  }
  if (key === 'ao') {
    return `调制间接环境光照的烘焙环境光遮蔽系数（0 为完全遮蔽，1 为无遮蔽）`
  }
  if (key === 'emissive') {
    return `不受外部光源影响的自发光辐射颜色`
  }
  if (key === 'mode' && param?.type === 'enum') {
    return `选择「${title}」对输入三维向量的空间变换语义（坐标点含平移、法线使用逆转置矩阵并归一化、方向忽略平移）`
  }

  if (param?.type === 'range') {
    return `调节「${title}」的「${label}」参数`
  }
  if (param?.type === 'color') {
    return `设置「${title}」的「${label}」RGB 颜色值`
  }
  if (param?.type === 'tuple') {
    return `设置「${title}」的「${label}」各分量数值`
  }
  if (param?.type === 'boolean') {
    return `切换「${title}」的「${label}」开关状态`
  }
  if (param?.type === 'enum') {
    return `切换「${title}」的「${label}」工作模式`
  }
  return `传入「${title}」节点的「${label}」参数`
}

/** 解析画布节点卡片上单个输入端口（含行内可滑动参数与 `Uniform`/`Attribute` 选择行）的提示说明。 */
export function resolveInputPortDescription(
  node: GNode,
  port: InputPort,
  param: Param | undefined,
  boundMaterialName?: string,
): string {
  if (port.key === 'refId' && (node.kind === 'uniform' || node.kind === 'attribute')) {
    if (node.kind === 'uniform') {
      if (boundMaterialName) return `当前绑定自定义输入「${boundMaterialName}」，输出端口类型随所选定义自动推断`
      return '下拉选择在「材质定义」中创建的自定义输入，输出端口类型自动推断'
    }
    if (boundMaterialName) return `当前绑定自定义几何属性「${boundMaterialName}」，输出端口类型随所选定义自动推断`
    return '下拉选择在「材质定义」中创建的自定义几何属性，输出端口类型自动推断'
  }
  if (port.key === 'portKey' && isAggregateInputKind(node.kind)) {
    const portKey = typeof node.params.portKey === 'string' ? node.params.portKey : ''
    const spec = portKey ? getActiveAggregateInterface()?.inputs.find(p => p.key === portKey) : undefined
    if (spec) {
      const customDesc = spec.description?.trim()
      if (customDesc) return `${customDesc}（绑定输入端口 ${spec.key}，输出类型自动推断）`
      return `当前绑定自定义输入端口「${spec.label}」（${spec.key}），输出端口类型随接口定义自动推断`
    }
    return '下拉选择在「节点接口」中声明的输入端口，输出类型自动推断'
  }
  if (isAggregateOutputKind(node.kind)) {
    const spec = getActiveAggregateInterface()?.outputs.find(p => p.key === port.key)
    const customDesc = spec?.description?.trim() || port.description?.trim()
    if (customDesc) return customDesc
    return `接收内部纯运算结果并作为自定义节点外部输出端口「${port.label}」（${port.key}）暴露`
  }
  if (isAggregateKind(node.kind)) {
    const agg = getAggregateDef(aggregateIdFromKind(node.kind))
    const spec = agg?.inputs.find(p => p.key === port.key)
    const customDesc = spec?.description?.trim() || port.description?.trim()
    if (customDesc) return customDesc
    return `向自定义节点「${agg?.name ?? nodeLabel(node)}」传入「${port.label}」（${port.key}）`
  }
  return resolveFieldDescription(node.kind, nodeLabel(node), port.key, port.label, port.description, param)
}

/** 为右侧属性检查器中的任意 `Param`（含标量滑动条、向量各轴滑动条、枚举、开关、颜色、资产、文本）构造统一浮层数据。 */
export function buildParamPortTip(
  kind: Kind,
  nodeTitle: string,
  param: Param,
  laneAxis?: string,
): PortTipContent {
  const label = laneAxis ? `${param.label} · ${laneAxis}` : param.label
  const baseDesc = resolveFieldDescription(kind, nodeTitle, param.key, param.label, param.description, param)
  const description = laneAxis ? `${baseDesc}（${laneAxis} 分量）` : baseDesc

  switch (param.type) {
    case 'range': {
      const pType: PortType = param.valueType ?? 'scalar'
      const style = portTypes[pType]
      return {
        label,
        typeId: pType,
        typeName: style.name,
        codeLabel: style.shader,
        color: style.color,
        description,
      }
    }
    case 'color': {
      const style = portTypes.color
      return {
        label,
        typeId: 'color',
        typeName: style.name,
        codeLabel: style.shader,
        color: style.color,
        description,
      }
    }
    case 'tuple': {
      const pType: PortType = laneAxis ? laneType(param.valueType) : param.valueType
      const style = portTypes[pType]
      return {
        label,
        typeId: pType,
        typeName: style.name,
        codeLabel: style.shader,
        color: style.color,
        description,
      }
    }
    case 'boolean': {
      const style = portTypes.bool
      return {
        label,
        typeId: 'bool',
        typeName: '布尔配置开关',
        codeLabel: 'bool',
        color: style.color,
        description,
      }
    }
    case 'enum':
      return {
        label,
        typeId: 'enum',
        typeName: '离散模式选项',
        codeLabel: 'enum',
        color: '#38E8FF',
        description,
      }
    case 'asset':
      return {
        label,
        typeId: 'asset',
        typeName: '位图纹理资产',
        codeLabel: 'texture_2d',
        color: '#D4956A',
        description,
      }
    case 'string':
      return {
        label,
        typeId: 'string',
        typeName: param.identifier ? 'WGSL 标识符' : '文本参数',
        codeLabel: param.identifier ? 'ident' : 'string',
        color: '#889EE0',
        description,
      }
  }
}

/** 为面板独立滑动属性或配置项（如 HDR 环境光强度、Uniform 默认值、重载选择器）构造统一格式提示浮层。 */
export function buildCustomPropertyTip(options: {
  label: string
  typeId?: PortType | string
  codeLabel?: string
  color?: string
  description: string
}): PortTipContent {
  const knownStyle =
    isTexturePortType(options.typeId)
      ? uniformTypeStyle(options.typeId)
      : options.typeId && Object.hasOwn(portTypes, options.typeId)
        ? portTypes[options.typeId as PortType]
        : undefined
  return {
    label: options.label,
    typeId: options.typeId ?? 'scalar',
    typeName: knownStyle?.name ?? '属性配置',
    codeLabel: options.codeLabel ?? knownStyle?.shader ?? 'f32',
    color: options.color ?? knownStyle?.color ?? '#48D8E8',
    description: options.description,
  }
}

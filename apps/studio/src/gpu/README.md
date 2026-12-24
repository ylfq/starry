# `src/gpu` —— 单设备 WebGPU 渲染、BSDF 光学移植、TSL 导出与星河引擎

本模块封装繁星（Starry）全部 WebGPU 实时渲染、Three.js TSL 材质编译、GPU 标量读数、案例多卡渲染、离屏单遍 MRT 烘焙、原生 TSL 代码导出与宏观星座星河渲染器。

- **零 WebGPU 轻量类型入口**：[`types.ts`](./types.ts) 仅导出纯 TypeScript 类型与内置测试纹理元信息（`PreviewMode`、`PreviewChannel`、`BakeChannel`、`TextureAssetRecord`、`BUILTIN_TEXTURE_ASSETS` 等），供 `editor/`、`showcase/` 等模块零开销引用，避免无谓拉入 `three/webgpu`。
- **单向分层约束**：本目录严禁依赖 `editor/` 或 `components/`（由 `check:boundaries` 自动守卫）。

---

## 八大子模块全景详解

### 1. `core/` —— 单设备共享上下文、环境与全局 Uniform
| 文件 | 职责 |
| :--- | :--- |
| `GPUContext.ts` | 管理全应用唯一 `WebGPURenderer` 实例、共享离屏渲染目标、多 Canvas 2D 位图拷贝呈现（`attach` / `detach` / `renderTo`）以及 WebGPU `device.lost` 自动重建与观察者通知恢复机制。 |
| `StudioEnvironment.ts` | 预拉取并内存缓存 1K RGBE `.hdr` 全景图，通过 `PMREMGenerator` 烘焙 IBL 环境贴图；离线兜底程序化棚拍环境；通过 `WeakRef` 追踪所有活跃 `pmremTexture` 节点，在 HDR 就绪或设备恢复时无缝原地切换。 |
| `StudioLights.ts` | 工作室棚拍三点光源方向与颜色**唯一事实源**（同时驱动实时 `MaterialLighting.ts` 与导出模板 `TslShadeTemplates.ts`，杜绝光影漂移）。 |
| `PreviewGeometries.ts` | 6 种 3D 预览几何体缓存（平面、球体、切面晶体、圆角立方体、环结、垂坠布面），均预计算 MikkTSpace 切线与平滑法线。 |
| `UniformStore.ts` | 统一托管参数级 Uniform（按 `nodeId:paramKey` 索引）、材质级自定义 Uniform 与全局动画时间 Uniform，支持零重建实时原地更新。 |

### 2. `assets/` —— IndexedDB 二进制资产与 GPU 贴图缓存
| 文件 | 职责 |
| :--- | :--- |
| `AssetBlobStore.ts` | 封装浏览器 IndexedDB 存储本地上传位图的原始 `Blob` / `DataURL`，避免在 `localStorage` 中塞入数 MB Base64 导致配额溢出。 |
| `TextureAssetStore.ts` | 管理内置程序化测试贴图（棋盘格、噪声、法线测试图等）与用户上传位图的 Three.js `Texture` 生命周期、GPU 上传、版本号增量刷新与释放。 |

### 3. `shading/` —— Three.js BSDF 移植、材质编译与表达式构建
| 文件 | 职责 |
| :--- | :--- |
| `ThreeBsdfPort.ts` | Three.js WebGPU `0.187.0` 光学原语纯局部值传递封装层：直接复用 `three/tsl` 的 `DFGLUT`/`EnvironmentBRDF`/`F_Schlick`/`BRDF_Lambert`/`BRDF_EON`/`D_GGX*`/`V_GGX_SmithCorrelated*`，补充无全局 `PropertyNode` 耦合的各向异性切线帧、Fdez-Agüera 多重散射、Belcour 2017 薄膜干涉虹彩、Charlie 丝绒光泽、比尔-朗伯透射衰减、Blinn-Phong、卡通色阶、单像素 `dpdxFine`/`dpdyFine` 与 Tokuyoshi/Kaplanyan 法线方差高光抗锯齿。 |
| `MaterialLighting.ts` | 实现全部 6 大材质模型（`Basic`/`Lambert`/`Phong`/`Toon`/`Standard`/`Physical`）的可组合光照求值（`evaluateMaterialShade`），支持任意多材质混合与 MRT 输出。 |
| `ExpressionBuilder.ts` | 实现运行时 `ShaderOps<Node>` 后端（`createTslOps` / `createTslSession` / `buildExpression`），负责将 `graph/` 节点树降级为 Three.js TSL `Node` DAG，处理内置 Uniform/几何量回退、2D 缩略图解析球投影与聚合节点测试台输入。 |
| `MathOps.ts` | 为 `NativeIntrinsics` 未覆盖的 12 个纯 WGSL 数学函数按签名缓存 `FunctionNode` / `wgslFn` 并自动去重管理 `WgslHelper` 依赖图。 |
| `MaterialFactory.ts` | 构造预览材质（`makeSurfaceMaterial`）、离屏单图导出材质（`makeExportMaterial`）与硬件多附件单遍 MRT 烘焙材质（`makeHardwareMrtBakeMaterial`），包含 `mrtOutput` 2×2 四宫格同屏诊断模式。 |
| `VertexStageBuilder.ts` | 解析 `vertexOutput` 节点的局部坐标置换、自定义法线或直接裁剪空间输出，并将其挂载至材质的顶点着色阶段。 |
| `AnalyticThumbSphere.ts` | 为 2D 节点缩略图提供解析球体法线、视角与位置虚拟场，使 3D 法线/菲涅尔/空间节点在小缩略图中也能呈现立体可读效果。 |

### 4. `runtime/` —— 服务调度、缓存、多画布注册与遥测
| 文件 | 职责 |
| :--- | :--- |
| `GPUService.ts` | 全局注入的唯一 WebGPU 门面服务（`gpuServiceKey`），协调主预览、节点缩略图、案例库、读数内核、贴图导出、图拓扑重建与低开销增量 `syncParams`（带缓存指纹避免重复扫描）。 |
| `ProgramCache.ts` | 按节点子图拓扑与结构签名键缓存已编译材质（LRU 淘汰与延迟销毁），仅在结构变化时重编译，拖动滑杆时零重编译。 |
| `SurfaceRegistry.ts` | 管理主预览画布与全部节点缩略图画布的挂载、尺寸变更、视口可见性裁剪、自适应帧预算调度与 3D 预览相机/旋转控制。 |
| `FrameTelemetry.ts` | 采集 GPU 渲染帧耗时滑动窗口统计，驱动编辑器自适应分辨率降档与恢复策略。 |

### 5. `readout/` —— GPU 标量实时读数管线
| 文件 | 职责 |
| :--- | :--- |
| `ReadoutPlanner.ts` | 分析节点图中需实时读数的标量/向量输出端口并打包进紧凑多通道离屏像素槽位。 |
| `ReadoutEncoder.ts` | 将目标 TSL 表达式编码为无损 RGBA32F 浮点读数渲染材质。 |
| `ReadoutKernel.ts` | 低频节流执行离屏 1×N 浮点纹理渲染与异步 GPU 缓冲回读，将真实计算数值推送给节点卡片与属性面板连线驱动态（`DrivenValues`）。 |

### 6. `showcase/` —— 案例库多卡 WebGPU 渲染器
| 文件 | 职责 |
| :--- | :--- |
| `ShowcaseProgramPool.ts` | 惰性分帧编译 15 个内置案例的 WebGPU 材质并池化复用，防止进入案例库瞬间阻塞主线程。 |
| `ShowcaseRenderer.ts` | 协调 15 张案例卡片与检视大弹窗画布：静态卡片单帧超采样定格零空转；动态卡片悬停时激活 60fps 动画与自转；大弹窗打开时自动暂停后台网格渲染。 |

### 7. `export/` —— 纹理烘焙、PKZIP 打包与原生 TSL 代码生成器
| 文件 | 职责 |
| :--- | :--- |
| `TextureExporter.ts` | 离屏高分辨率单图 PNG 导出与 WebGPU 硬件单 Pass 多附件 `RenderTarget({ count })` 全通道 MRT `.zip` 同步烘焙回读（自动绑定聚合作用域）。 |
| `zipStore.ts` | 零依赖标准 UTF-8 PKZIP（无压缩直存 STORE 模式）打包器，专为 PNG 贴图包优化。 |
| `tsl/index.ts` | 原生 Three.js WebGPU TSL `.ts` 模块导出入口（`generateTslModuleCode` / `downloadTslModuleFile`），支持单材质原生 PBR 快路径、可组合多材质/MRT 路径与独立纯运算聚合函数模块。 |
| `tsl/TslCodePrinter.ts` | 实现代码生成版 `ShaderOps<string>` 后端，收集最小 `three/tsl` & `three/webgpu` 导入集合、Uniform、贴图参数与按需特性标志。 |
| `tsl/TslShadeTemplates.ts` | 按实际启用的光学特性按需内联与运行时 1:1 对齐的辅助模板（同步 `StudioLights`、细粒度偏导、法线方差抗锯齿与 `positionViewDirection.normalize()`）。 |
| `tsl/TslMaterialEmitters.ts` | 输出原生 `MeshPhysicalNodeMaterial` / `MeshStandardNodeMaterial` 属性赋值、可组合多材质/MRT 节点装配与独立聚合函数导出体。 |
| `tsl/TslVertexEmitter.ts` | 拼装顶点置换、自定义法线与裁剪空间顶点输出阶段代码。 |

### 8. `galaxy/` —— WebGPU 星图渲染
| 文件 | 职责 |
| :--- | :--- |
| `galaxyField.ts` | 根据节点卡片中心和连线计算星体位置、色系、亮度等级、有向星轨、主轴方向和整图取景范围。 |
| `galaxySky.ts` | 首次进入星图时将弥散云气、发光气体、亮丝与暗尘烘焙为一张无星点的 2048 × 1280 RGBA8 纹理（10 MiB）。每帧用三组视差坐标分别采样远、中、近景。平移、缩放、改变窗口大小和重新进入星图都复用缓存。 |
| `galaxyShaders.ts` | 五组实例着色器分别绘制远景星群、视差星尘、流星、银蓝星轨和节点星。远星按空间分块和实例序号生成，三个深度共用一次绘制。星轨按像素覆盖率抗锯齿，流光沿数据方向移动。节点 ID 决定星芒形态，只有选中状态会触发选中环。 |
| `galaxyPasses.ts` | 管理实例几何、缓冲扩容和脏区上传。远景星群使用渲染器创建时生成的随机种子，同一视口内布局稳定。节点星的几何与颜色保持静态，选中状态变化时只更新 `aStarState` 缓冲。 |
| `GalaxyGpuRenderer.ts` | 通过共享 `GPUContext` 管理预编译和设备恢复，在同一场景合成星云与五组实例。GPU 设备恢复后重新生成星云缓存，并向界面报告首帧提交状态。 |

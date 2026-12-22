# 繁星（Starry）

[![CI](https://github.com/ylfq/starry/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ylfq/starry/actions/workflows/ci.yml)
[![Deploy to GitHub Pages](https://github.com/ylfq/starry/actions/workflows/deploy-pages.yml/badge.svg?branch=main)](https://github.com/ylfq/starry/actions/workflows/deploy-pages.yml)

繁星（Starry）是一个基于 Vue 3、Three.js TSL 与 WebGPU 的三维着色器、PBR/MRT 材质与自定义纯运算节点工作台。支持通过可视化节点图实时编排程序化噪声、物理材质、多渲染目标（MRT）、三维顶点置换与可复用自定义节点，并一键烘焙贴图或导出原生 Three.js WebGPU TSL 代码模块。

- **在线体验（GitHub Pages）**：https://ylfq.github.io/starry/

## 运行环境与本地启动

繁星（Starry）采用全 GPU 管线，**仅支持 WebGPU**（不提供 WebGL 2 或 CPU 回退）：

- 浏览器：Chrome / Edge 113+、Safari 18+、Firefox 141+。
- 访问方式：请通过 `localhost` 或 `HTTPS` 安全上下文打开页面；若通过非安全局域网 `http` 访问或设备不支持 WebGPU，页面会展示环境说明与解决指引。

先准备 pnpm 和 Node.js（20.19 及以上的 20.x 版本，或 22.12 及以上版本），然后在项目根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的 `http://localhost:...` 地址即可进入工作台。底部状态栏实时显示 WebGPU 设备状态；若显卡驱动重置导致设备丢失，应用会自动重建渲染器并恢复全部画布与节点图。

## 核心能力

### 1. 168 个内建节点与完整 PBR / MRT 着色管线
- **6 大着色器材质模型**：内置 `Standard`、`Physical`（清漆、透射/色散、Charlie 丝绒、EON 漫反射粗糙度、Belcour 薄膜虹彩、各向异性）、`Toon`、`Phong`、`Lambert`、`Basic` 材质节点，支持任意多材质混合。
- **单目标与 MRT 多渲染目标输出**：支持常规 `materialOutput`、4 路 G-Buffer/AOV `mrtOutput`（含 2×2 四宫格同屏预览与单 Pass `.zip` 贴图烘焙）以及 `vertexOutput` 三维顶点置换。
- **材质级 Uniform / Attribute / Varying**：内置 23 个 Three.js 引擎 Uniform 与 10 个 BufferGeometry 顶点属性，支持声明自定义强类型 Uniform（19 种类型）与 Attribute（12 种类型）。
- **空间变换、噪声与贴图**：提供 9 个坐标空间与矩阵变换节点（含 MikkTSpace 切线空间变换）、2D/3D 程序噪声（Perlin / Simplex / Voronoi F1·F2·Cell / Value / White）、本地位图导入（IndexedDB 二进制托管）、三平面投射、视差映射与 RNM 法线混合。
- **全量 WGSL 数学运算库**：覆盖数值、三角/双曲、指数对数、插值、取整/分解（`frexp`/`modf`/`ldexp`）、逻辑比较、类型转换/位重解释、整数位运算、打包解包、向量几何与方阵运算。支持 19 种具体 WGSL 数学类型（`f32`/`i32`/`u32`/`bool` 标量、2~4 维向量以及 `mat2`/`mat3`/`mat4` 三种浮点方阵）与前向多态类型推断。

### 2. 自定义纯运算节点（Aggregate Nodes）
- 可将任意纯运算子图封装为带多输入/多输出端口与端口说明的自定义节点，支持嵌套组合（严格 DAG 无环校验）、独立测试台预览与双击钻取编辑。
- 支持保存至浏览器个人自定义节点库跨项目复用，或导出/导入独立的 `.custom-node.starry.json` 与纯函数 Three.js TSL `.ts` 模块。

### 3. 实时预览、自适应 SSAA、案例库与星河视图
- **多形态 3D 预览**：支持平面、球体、晶体、圆角立方体、环结与布面 6 种预览几何体、HDR IBL 环境光强度调节、展开大图预览以及自适应 SSAA 超采样抗锯齿。
- **1:1 高清着色器案例库**：内置 15 个涵盖 PBR 多材质、MRT、流体噪声、极坐标光学与自定义节点模板的实时 WebGPU 案例，静置单帧零空转，悬停卡片激活 60fps 实时动画与 3D 自转，并支持全局/单卡封面几何切换与检索。
- **星座星河宏观视界**：低缩放或按 `G` 键平滑过渡至 WebGPU 星河拓扑总览，便于纵览大型节点图结构。

### 4. 导出、持久化与版本兼容校验
- 支持导出单张 PNG 纹理（256 / 512 / 1024 / 2048 px）、单 Pass MRT 多目标 `.zip` 贴图包、自包含原生 Three.js WebGPU TSL 代码（`.ts`）以及包含内嵌贴图的 `.starry.json` 项目文件。
- 加载旧版或版本号不兼容的存档时，系统会自动尝试兼容转换，并经独立校验模块对全部节点（含所有自定义节点子图）、参数与类型约束执行严格检查，**仅在所有节点检查无误后才允许加载**。

## 常用快捷键

- 拖动节点调整布局，滚轮缩放，中键或按住 `Space` 拖动平移画布，`Shift` + 框选多选节点。
- 按 `/` 或 `A` 搜索节点，按 `F` 适应全图，按 `G` 切换星河视图，按 `[` / `]` 折叠左右侧栏，按 `?` 查看帮助。
- 使用 `Ctrl/Cmd + Z` 撤销，`Ctrl/Cmd + Shift + Z` 重做，`Delete` 删除选中节点或连线。

## 代码结构

仓库采用 pnpm workspace 对称 Monorepo 组织，拆分为两个零领域耦合的通用子包与一个载入 WGSL/WebGPU 适配的编辑器主体：

- [`packages/type-solver`](./packages/type-solver/README.md)（`@starry/type-solver`）：零运行时依赖的通用有限域多轴位掩码类型求解包（预编译 LUT、类 TS 泛型签名解析、位掩码合一、Kahn 前向求解、下游增量兼容探测与按需懒单态化）。
- [`packages/node-canvas`](./packages/node-canvas/README.md)（`@starry/node-canvas`）：仅依赖 Vue 3 的通用节点图核心与画布渲染子包（`core/` 零 Vue 依赖，`CanvasAdapter` + 具名插槽接入宿主表现）。
- [`apps/studio`](./apps/studio/README.md)（`@starry/studio`）：繁星（Starry）编辑器主体。
  - `src/adapters/`：`wgslTypeDomain.ts` 与 `wgslCanvasAdapter.ts` 领域规则装配层。
  - `src/math/`：19 种 WGSL 数学类型、通道工具与正交特征距离。
  - `src/graph/`：168 个内建节点库、材质定义（`MaterialDefs.ts`）、自定义聚合节点（`AggregateNodes.ts`）、图推断桥接（`GraphInference.ts`）与 `compile/` 统一多后端着色器抽象。
  - `src/gpu/`：单设备 WebGPU 服务（`GPUContext`、`UniformStore`、`ThreeBsdfPort`、`MaterialLighting`、`MaterialFactory`、`ProgramCache`、`ReadoutKernel`、`TextureAssetStore`、`AssetBlobStore`、`TextureExporter`、`TslCodeExporter`、`ShowcaseRenderer`、`GPUService`）。
  - `src/editor/` & `src/components/` & `src/showcase/`：文档编解码（`DocumentCodec`）、版本兼容转换（`LegacyMigration`）、独立严格校验（`DocumentValidator`）、自适应分辨率（`AdaptiveResolution`）、星河渲染器（`GalaxyGpuRenderer`）、工作室面板与 15 个实时案例。

## 构建与检查

```sh
pnpm check:boundaries
pnpm typecheck
pnpm build
pnpm preview
```

`pnpm check:boundaries` 校验三包零反向依赖边界；`pnpm build` 检查 Vue / TypeScript 类型并将生产构建写入 `apps/studio/dist`；`pnpm preview` 启动本地生产预览服务。

# 繁星（Starry）

[![CI](https://github.com/ylfq/starry/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ylfq/starry/actions/workflows/ci.yml)
[![Deploy to GitHub Pages](https://github.com/ylfq/starry/actions/workflows/deploy-pages.yml/badge.svg?branch=main)](https://github.com/ylfq/starry/actions/workflows/deploy-pages.yml)

繁星（Starry）是一个基于 **Vue 3、Three.js TSL 与 WebGPU** 的三维着色器、PBR/MRT 材质与自定义纯运算节点工作台。支持通过可视化节点图实时编排程序化噪声、物理材质、多渲染目标（MRT）、三维顶点置换与可复用自定义节点，并一键烘焙单图/MRT 贴图包或导出自包含原生 Three.js WebGPU TSL 代码模块。

- **在线体验（GitHub Pages）**：https://ylfq.github.io/starry/

---

## 运行环境与本地启动

繁星（Starry）采用全 GPU 管线，**仅支持 WebGPU**（不提供 WebGL 2 或 CPU 回退）：

- **浏览器**：Chrome / Edge 113+、Safari 18+、Firefox 141+。
- **访问方式**：请通过 `localhost` 或 `HTTPS` 安全上下文打开页面；若通过非安全局域网 `http` 访问或设备不支持 WebGPU，页面会展示环境说明与解决指引。

先准备 `pnpm` 和 Node.js（20.19+ 或 22.12+），然后在项目根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的 `http://localhost:...` 地址即可进入工作台。底部状态栏实时显示 WebGPU 设备状态；若显卡驱动重置导致设备丢失，应用会自动重建渲染器并恢复全部画布与节点图。

---

## 核心能力

### 1. 168 个内建节点与完整 PBR / MRT 着色管线
- **6 大着色器材质模型**：内置 `Standard`、`Physical`（清漆、透射/色散、Charlie 丝绒、EON 漫反射粗糙度、Belcour 薄膜虹彩、各向异性）、`Toon`、`Phong`、`Lambert`、`Basic` 材质节点，支持任意多材质混合。
- **单目标与 MRT 多渲染目标输出**：支持常规 `materialOutput`、4 路 G-Buffer/AOV `mrtOutput`（含 2×2 四宫格同屏预览与单 Pass `.zip` 贴图烘焙）以及 `vertexOutput` 三维顶点置换。
- **材质级 Uniform / Attribute / Varying**：内置 23 个 Three.js 引擎 Uniform 与 10 个 `BufferGeometry` 顶点属性，支持声明自定义强类型 Uniform（19 种类型）与 Attribute（12 种类型）。
- **空间变换、噪声与贴图**：提供 9 个坐标空间与矩阵变换节点（含 MikkTSpace 切线空间变换）、2D/3D 程序噪声（Perlin / Simplex / Voronoi F1·F2·Cell / Value / White）、本地位图导入（IndexedDB 二进制托管）、三平面投射、视差映射与 RNM 法线混合。
- **全量 WGSL 数学运算库**：覆盖四则算术、三角/双曲、指数对数、插值、取整/分解（`frexp`/`modf`/`ldexp`）、逻辑比较、类型转换/位重解释、整数位运算、打包解包、向量几何与方阵运算。支持 19 种具体 WGSL 数学类型（`f32`/`i32`/`u32`/`bool` 标量、2~4 维向量以及 `mat2`/`mat3`/`mat4` 浮点方阵）与前向多态类型推断。

### 2. 自定义纯运算节点（Aggregate Nodes）
- 可将任意纯运算子图封装为带多输入/多输出端口与端口说明的自定义节点，支持嵌套组合（严格 DAG 无环校验）、独立测试台预览与双击钻取编辑。
- 支持保存至浏览器个人自定义节点库跨项目复用，或导出/导入独立的 `.custom-node.starry.json` 与纯函数 Three.js TSL `.ts` 模块。

### 3. 实时预览、自适应 SSAA、案例库与星图
- **多形态 3D 预览**：支持平面、球体、晶体、圆角立方体、环结与布面 6 种预览几何体、HDR IBL 环境光强度调节、展开大图预览以及自适应 SSAA 超采样抗锯齿。
- **1:1 高清着色器案例库**：内置 15 个涵盖 PBR 多材质、MRT、流体噪声、极坐标光学与自定义节点模板的实时 WebGPU 案例，静置单帧零空转，悬停卡片激活 60fps 实时动画与 3D 自转，并支持全局/单卡封面几何切换与检索。
- **星图** 点击画布工具栏的「星图」或按 `G` 居中查看整张节点图。缩小至 16% 以下也会进入星图。银蓝细线连接节点，流光沿数据方向移动。悬停可查看节点信息，单击选中，双击定位到对应的节点卡片。

### 4. 导出、持久化与发布版版本契约
- 支持导出单张 PNG 纹理（256 / 512 / 1024 / 2048 px）、单 Pass MRT 多目标 `.zip` 贴图包、自包含原生 Three.js WebGPU TSL 代码（`.ts`）以及包含内嵌贴图的 `.starry.json` 项目文件。
- 存档、自动保存快照与个人自定义节点库统一以发布版本号 **`0.1.0`** 标记（兼容 `0.1.0` 初版数字标记 `3` 及个人库裸数组格式），加载时经独立只读校验模块对全部节点（含嵌套聚合子图）、参数与类型约束执行严格检查，**仅在全部检查通过后才允许加载**。

---

## 整体架构与分层依赖

仓库采用 pnpm workspace 对称 Monorepo 组织，拆分为 **2 个零领域耦合的通用子包** 与 **1 个载入 WGSL/WebGPU 适配的工作台主体应用**。全部跨包边界、无头核心 DOM 隔离、应用内单向分层以及全仓零循环依赖均由 [`scripts/check-boundaries.mjs`](./scripts/check-boundaries.mjs) 自动守卫：

```mermaid
flowchart TB
  subgraph Packages["通用零领域耦合子包 (packages/)"]
    TS["@starry/type-solver<br/>零运行时依赖 · 多轴位掩码类型求解引擎"]
    NC["@starry/node-canvas<br/>仅依赖 Vue 3 · core/ 零 DOM 节点画布子包"]
  end

  subgraph Studio["工作台组合根应用 (apps/studio)"]
    direction TB
    M["math/<br/>19 种 WGSL 类型与正交距离"]
    A["adapters/<br/>WGSL 类型与画布规则装配层"]
    G["graph/<br/>168 节点库 · 聚合子图 · 多后端编译抽象"]
    SH["showcase/<br/>15 个实时案例与声明式构图器"]
    GPU["gpu/<br/>共享 WebGPU 渲染 · TSL 导出 · 星河引擎"]
    ED["editor/<br/>发布版文档校验 · 业务命令切片 · 预览调度"]
    UI["components/ & styles/<br/>7 大组件域 · 4 层级联全局样式"]

    A --> M
    A --> TS
    A --> NC
    G --> M
    G --> A
    G --> TS
    G --> NC
    SH --> G
    GPU --> G
    GPU --> M
    GPU --> A
    GPU --> SH
    ED --> G
    ED --> GPU
    ED --> A
    ED --> SH
    UI --> ED
    UI --> GPU
    UI --> G
    UI --> NC
  end
```

---

## 子仓库与核心模块文档导航

### 子仓库（Workspaces）

| 子仓库 | 包名 | 依赖约束 | 文档入口 |
| :--- | :--- | :--- | :--- |
| `packages/type-solver` | `@starry/type-solver` | **零运行时依赖**（纯 TypeScript，不含 Vue / Three / WGSL） | [packages/type-solver/README.md](./packages/type-solver/README.md) |
| `packages/node-canvas` | `@starry/node-canvas` | 仅对等依赖 `vue ^3.5`（`core/` **零 Vue、零 DOM 依赖**） | [packages/node-canvas/README.md](./packages/node-canvas/README.md) |
| `packages/mcp-server` | `@starry/mcp-server` | Node.js stdio MCP 服务端与本地 Studio 实时桥接（`protocol.ts` 零依赖共享） | [packages/mcp-server/README.md](./packages/mcp-server/README.md) |
| `apps/studio` | `@starry/studio` | 组合根应用，装配 Vue 3、Three.js WebGPU/TSL 与内核子包 | [apps/studio/README.md](./apps/studio/README.md) |

### Studio 大型业务与引擎模块（`apps/studio/src/`）

| 模块路径 | 职责摘要 | 详细文档 |
| :--- | :--- | :--- |
| `apps/studio/src/math` | 19 种 WGSL 数学类型编码、分量校验、矩阵构造与偏好距离 | [math/README.md](./apps/studio/src/math/README.md) |
| `apps/studio/src/adapters` | WGSL 类型规则适配、画布渲染适配、19 色端口表、端口文案与拖放载荷 | [adapters/README.md](./apps/studio/src/adapters/README.md) |
| `apps/studio/src/graph` | 节点图契约、全图推断、按需单态化、`NodeTaxonomy`、材质定义、聚合节点、编译抽象与 168 内建节点 | [graph/README.md](./apps/studio/src/graph/README.md) |
| `apps/studio/src/gpu` | 单设备 WebGPU 渲染管线、Three.js BSDF 移植、GPU 读数、案例渲染、单遍 MRT 烘焙、TSL 源码导出与星河引擎 | [gpu/README.md](./apps/studio/src/gpu/README.md) |
| `apps/studio/src/editor` | 发布版 `0.1.0` 文档编解码与严格校验、按业务拆分的命令切片、`editorContextKey` 注入与自适应 SSAA 预览 | [editor/README.md](./apps/studio/src/editor/README.md) |
| `apps/studio/src/components` | 7 大业务分组组件树、通用纯 `props/emits` 控件、业务上下文注入面板与 `styles/` 4 层级联样式 | [components/README.md](./apps/studio/src/components/README.md) |
| `apps/studio/src/showcase` | 15 个内置实时 PBR/MRT/流体/光学/自定义节点案例与 `GraphBuilder` 声明式构图 DSL | [showcase/README.md](./apps/studio/src/showcase/README.md) |

---

## 常用快捷键

- 拖动节点调整布局，滚轮缩放，中键或按住 `Space` 拖动平移画布，`Shift` + 框选多选节点。
- 按 `/` 或 `A` 搜索节点，按 `F` 适应全图，按 `G` 切换星图，按 `[` / `]` 折叠左右侧栏，按 `?` 查看帮助。
- 使用 `Ctrl/Cmd + Z` 撤销，`Ctrl/Cmd + Shift + Z` 重做，`Delete` 删除选中节点或连线。

---

## 构建与质量门禁

```sh
pnpm check:boundaries   # 校验包隔离、node-canvas/core 零 DOM、Studio 单向分层与全仓零循环依赖
pnpm typecheck          # 全仓 TypeScript / Vue 复合工程类型检查（type-solver -> node-canvas -> mcp-server -> studio）
pnpm mcp:build          # 编译 MCP stdio 服务端产物至 packages/mcp-server/dist
pnpm build              # 类型检查 + 编译 MCP 服务端 + 生产打包 Studio 输出至 apps/studio/dist
pnpm preview            # 启动本地生产预览服务
```

持续集成流程见 [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)，自动执行 `check:boundaries`、`typecheck` 与生产构建。

# `@starry/studio`（繁星 · Starry）

繁星（Starry）WebGPU 程序化纹理与三维着色器节点工作台主体应用。作为 Monorepo 的组合根（Composition Root），负责将 WGSL 数学类型规则、168 个着色器与数学节点、自定义纯运算聚合节点以及单设备 WebGPU/TSL 渲染与导出管线装配到两个通用内核子包 `@starry/type-solver` 与 `@starry/node-canvas` 上。

---

## 内部单向分层架构

Studio 源码按职责严格划分为 **8 大核心模块**，单向依赖约束由 [`scripts/check-boundaries.mjs`](../../scripts/check-boundaries.mjs) 在本地与 CI 自动强制执行（严禁反向依赖与任意循环依赖）：

```mermaid
flowchart LR
  M["math/<br/>WGSL 数学类型基座"]
  A["adapters/<br/>类型与画布规则适配"]
  G["graph/<br/>节点图 · 聚合 · 编译抽象"]
  SH["showcase/<br/>15 个实时案例"]
  GPU["gpu/<br/>WebGPU 渲染 · TSL 导出 · 星河"]
  ED["editor/<br/>文档校验 · 状态切片 · 预览调度"]
  UI["components/ & styles/<br/>7 大组件域 · 4 层样式表"]

  A --> M
  G --> M
  G --> A
  SH --> G
  GPU --> M
  GPU --> A
  GPU --> G
  GPU --> SH
  ED --> A
  ED --> G
  ED --> GPU
  ED --> SH
  UI --> ED
  UI --> GPU
  UI --> G
  UI --> A
```

- **`math/`**：不依赖 `graph` / `gpu` / `editor` / `components` / `showcase`。
- **`adapters/`**：不依赖 `editor` / `components`。
- **`graph/`**：不依赖 `gpu` / `editor` / `components` / `showcase`。
- **`gpu/`**：不依赖 `editor` / `components`（另设零 WebGPU 依赖的 [`src/gpu/types.ts`](./src/gpu/types.ts) 供类型层按需引用）。

---

## 大型模块索引与详细文档

每个大型核心模块均配有独立的架构与开发说明文档：

| 模块 | 文件数 | 职责定位 | 详细文档 |
| :--- | :--- | :--- | :--- |
| **`src/math/`** | 3 | 19 种 WGSL 数学类型编码、维度/通道查询、分量校验与偏好距离 | [src/math/README.md](./src/math/README.md) |
| **`src/adapters/`** | 5 | WGSL 类型规则适配、画布渲染适配、19 色端口表、端口语义说明与拖放载荷 | [src/adapters/README.md](./src/adapters/README.md) |
| **`src/graph/`** | 101 | 节点图模型、全图推断、按需单态化、`NodeTaxonomy` 单一真源、材质级定义、自定义聚合子图、多后端编译抽象与 168 个内建节点 | [src/graph/README.md](./src/graph/README.md) |
| **`src/gpu/`** | 37 | 单设备共享 WebGPU 服务、Three.js BSDF 光学原语移植、GPU 标量读数、案例多卡渲染、硬件单遍 MRT 烘焙、原生 TSL 代码导出与星图渲染 | [src/gpu/README.md](./src/gpu/README.md) |
| **`src/editor/`** | 38 | 发布版 `'0.1.0'` 文档编解码与严格校验、按业务拆分的命令切片、`editorContextKey` 强类型注入、自适应 SSAA 预览、缩略图调度与星图标签布局 | [src/editor/README.md](./src/editor/README.md) |
| **`src/components/`** + **`src/styles/`** | 31 + 4 | 7 大业务分组组件（通用控件纯 `props/emits`，业务面板接入 `editorContext`）与 4 层有序全局样式表 | [src/components/README.md](./src/components/README.md) |
| **`src/showcase/`** | 6 | 15 个涵盖 PBR/MRT/流体/光学/自定义节点模板的实时案例与 `GraphBuilder` 声明式构图器 | [src/showcase/README.md](./src/showcase/README.md) |
| **`src/utils/`** | 1 | 跨层纯浏览器工具（`download.ts`：文本/二进制文件下载与安全文件名清洗） | — |

---

## 入口装配流程

1. **`src/main.ts`**：检测浏览器 `navigator.gpu` 支持情况；若不支持或处于非安全上下文则挂载 `components/shell/UnsupportedPage.vue`；就绪时注入全局共享 `GPUService`（`gpuServiceKey`）、调用 `configureTooltipClipSelectors(...)` 注册面板滚动裁剪容器并挂载 `App.vue`。
2. **`src/App.vue`**：工作室根外壳，组合 `useGraphEditor`、`useStudioPreferences`、`useToast`、`usePlayback`、`useGpuGraphSync` 与 `useStudioShortcuts`，通过强类型 `editorContextKey` 向各业务面板提供状态与指令。

---

## 节点扩展与文档版本约定

- **新增内建节点**：放在 `src/graph/nodes/` 对应分组，按复杂度选用 `defineNode`、`defineTypedMathNode`（命中 `NativeIntrinsics` 的数学节点**无需**写 `wgsl` 片段）或 `defineNoiseNode`，并在 `src/graph/NodeTaxonomy.ts` 中登记分类即可自动接入类型求解、节点库搜索、画布渲染、属性面板与 WebGPU/TSL 编译（详见 [src/graph/README.md](./src/graph/README.md)）。
- **文档与个人库版本**：统一使用发布版本号 **`0.1.0`**（`DOCUMENT_SCHEMA_VERSION`），仅保留对已发布 `0.1.0`（含其初始数字版本 `3` 与个人聚合库裸数组）的兼容规整，拒绝开发期历史格式（详见 [src/editor/README.md](./src/editor/README.md)）。

---

## 开发与构建命令

在仓库根目录或本目录均可运行：

```sh
pnpm dev                # 启动本地开发服务器
pnpm check:boundaries   # 校验包边界、层级单向依赖与零循环依赖
pnpm typecheck          # 全仓类型检查（type-solver -> node-canvas -> studio）
pnpm build              # 类型检查并将生产构建写入 apps/studio/dist
pnpm preview            # 预览生产构建产物
```

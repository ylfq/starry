# `@starry/studio`（繁星 · Starry）

繁星（Starry）WebGPU 程序化纹理节点编辑器主体应用。作为 Monorepo 的组合根（Composition Root），负责将 WGSL 数学类型规则、全量着色器节点库与 WebGPU/TSL 实时渲染管线装配到两个通用内核子包 `@starry/type-solver` 与 `@starry/node-canvas` 上。

## 领域装配架构

本应用的核心设计是把**领域规则与通用引擎彻底解耦**，所有 WGSL/WebGPU 适配逻辑集中在 `src/adapters/` 与装配外壳组件中：

1. **WGSL 类型规则适配（`src/adapters/wgslTypeDomain.ts`）**：
   - 向 `@starry/type-solver` 载入 19 种具体 `MathType`（`f32/i32/u32/bool` 标量、2~4 维向量与 `mat2/mat3/mat4` 方阵）。
   - 注册类 TS 泛型语法（`Dim`、`GenDim`、`Int`、`Signed`、`Num`、`Scalar`、`vec<N, T>`、`gen<N, T>`、`mat<N>`、`Tuple<N, Elem>`）。
   - 预编译 `19 × 19` 隐式转换矩阵（允许标量扩展与数值类型互转，禁止矩阵隐式转换、向量缩窄及 `bool` 数值互转）、`aggregateDistance` 偏好距离表与平局权重表。
   - 挂载严格 WGSL 全标量输入守卫（可接受向量的端口均连入标量时，强制将输出维度锁定为标量）、历史存档兼容的 `signatureId` 规则与中文冲突诊断。
2. **WGSL 画布视觉与交互适配（`src/adapters/wgslCanvasAdapter.ts`）**：
   - 向 `@starry/node-canvas` 注入预冻结的 19 色端口视觉样式（`PortTypes.ts`）、按节点签名缓存的 `NodeRenderMeta`（含业务节点宽度规则）、端口泛型约束悬浮提示与节点库拖放载荷解析。
3. **WebGPU 与领域 UI 插槽装配（`src/components/GraphCanvas.vue`）**：
   - 挂载 `@starry/node-canvas` 的 `<GraphCanvas>`，在 `#node-preview` 插槽挂接 `useGPUThumbnails`（绑定共享 `GPUService`、视口外跳过渲染与 150ms DPR 自适应），在 `#output-meta` 展示数学公式与 GPU 标量实时读数，在 `#param-field` 挂载 `NodeParamField`（颜色选择器、向量/矩阵 `TupleField` 弹窗与 `DrivenValues` 连线驱动态）。

## 节点扩展方式

新增节点位于 `src/graph/nodes/`，按复杂度选用对应工厂并注册到目录即可自动接入类型求解、画布渲染、属性栏与 WGSL 编译：

- **单态具体节点**：调用 `defineNode({ kind, inputs, output, params, compile })`，省略 `types` 时由 `SignatureBuilder` 自动合成单条具体 `TypeScheme`。
- **多态 WGSL 数学节点**：调用 `defineTypedMathNode({ kind, types: ['<N extends GenDim, T extends Num>(...): ...'], nativeScalarInputs, params, wgsl })`，自动按需单态化、按实际有效入参复用 `wgslFn` 并在支持原生向量-标量运算时保留标量形参。
- **自定义多态节点**：调用 `defineNode({ types, idStyle: 'pivot', overloadable: true, signatureSelectable: true, monomorph(...) { ... } })`，适用于多输出拆分（`splitOutput`）、2D/3D 噪声（`defineNoiseNode`）或不同签名对应不同参数集合的变换节点。

## 目录索引

```text
src/
├── adapters/                     # ⭐ 领域规则装配层（wgslTypeDomain / wgslCanvasAdapter）
├── math/                         # 19 种 WGSL 数学类型、通道工具、正交特征与偏好距离
├── graph/
│   ├── GraphTypes.ts             # 节点、端口、参数与编译契约
│   ├── GraphInference.ts         # 整图推断、参数跨签名迁移、连线校验、断线修剪、兼容查询
│   ├── GraphTopology.ts          # 薄封装 @starry/node-canvas/core 注入类型与时间谓词
│   ├── NodeDefinitionFactory.ts  # 委托 @starry/type-solver 的按需单态化节点定义工厂
│   ├── NodeCatalog.ts            # 全局节点注册目录与签名格式化查询
│   ├── compile/                  # 逆向 DAG 表达式编译与强类型 NodeInputs（自动插入 ops.cast）
│   └── nodes/                    # 全量节点库（inputs / colors / components / transform / noise / math）
├── gpu/                          # WebGPU 渲染管线（GPUContext / UniformStore / ExpressionBuilder / ProgramCache / Readout / TextureExporter）
├── editor/                       # 文档编解码、旧版迁移、撤销栈、VectorControlModel、DrivenValues、useGPUThumbnails
├── showcase/                     # 内置程序化材质预设案例库
├── components/                   # 工作室面板与领域控件（GraphCanvas 外壳、NodeInspector、MathLibrary、TupleField 等）
└── styles/                       # 工作区布局、控件与响应式样式
```

## 开发与构建命令

在仓库根目录或本目录均可运行：

```sh
# 从仓库根目录启动开发服务器
pnpm dev

# 全仓类型检查（type-solver -> node-canvas -> studio）与生产构建
pnpm build

# 预览生产构建产物（输出至 apps/studio/dist）
pnpm preview
```

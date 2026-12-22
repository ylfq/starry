# `src/graph` —— 节点图内核、聚合子图、多后端编译抽象与 168 内建节点库

本模块定义繁星（Starry）的完整领域图模型、WGSL 多态推断桥接、自定义纯运算聚合节点、多后端着色器抽象与全部 168 个内建节点。本目录**完全不依赖 WebGPU/Three.js、编辑器状态或 Vue 组件**（由 `check:boundaries` 强制禁止依赖 `gpu` / `editor` / `components` / `showcase`）。

---

## 核心基础文件（顶层）

| 文件 | 职责 |
| :--- | :--- |
| `GraphTypes.ts` | 节点（`GNode`）、连线（`Edge`）、图（`Graph`）、端口、参数规格、签名（`NodeSignature`）与节点定义（`NodeDefinition`）的统一类型契约。 |
| `NodeTaxonomy.ts` | **全量节点分类与颜色规范单一事实源**：将 168 个节点划分为 6 大顶层领域（`接口`/`空间`/`运算`/`纹理`/`材质`/`自定义`）与 21 个正交子分类，同时维护聚合节点纯运算白名单（`ALLOWED_AGGREGATE_BUILTIN_KINDS`）、星河锚点分类及宽卡片规则。 |
| `SignatureBuilder.ts` | 将单态节点的端口与参数自动合成为单条具体 `TypeScheme`，并基于 `wgslSolver` 封装 `SignatureStore` 供单态/多态节点统一查询。 |
| `NodeDefinitionFactory.ts` | `defineNode(...)` 统一节点工厂：委托 `@starry/type-solver` 的 `createPolymorphicCache` 实现按需懒单态化，并用 `NodeTaxonomy.canonicalNodeGroup` 权威赋值节点分组。 |
| `NodeCatalog.ts` | 全局节点目录注册表（合并 168 个内建节点与当前作用域内的动态自定义聚合节点），提供 `definitionOf`、`nodeSignature`、`makeNode`、`formatSignature`、`nodeStructuralStamp` 等查询与工厂函数。 |
| `NodeSubtitles.ts` | 为画布卡片与检索索引生成节点紧凑副标题（如当前绑定 Uniform 名、聚合节点英文副标、数学运算符符号等）。 |
| `GraphTopology.ts` | 薄封装 `@starry/node-canvas/core` 的邻接索引与遍历函数，注入节点图类型、`spatial` 空间依赖与 `animated` 时间依赖谓词。 |
| `GraphInference.ts` | 桥接 `wgslSolver` 执行整图前向推断（`resolveGraph` / `resolveGraphDetailed`）、跨签名参数迁移（`adaptParamsForSignature`）、连线尝试与冲突诊断（`tryConnectEdges`）、失效断线修剪（`pruneInvalidEdges`）及拖线兼容端口查询（`compatiblePortsFor`）。 |
| `MaterialDefs.ts` | 材质级 `Uniform`（23 个 Three.js 内置 + 自定义 19 种类型）与 `Attribute`（10 个内置网格顶点属性 + 自定义 12 种类型）的数据模型、保留名表与跨类型默认值迁移工具。 |
| `ParamSpecs.ts` & `ParamFormat.ts` | 参数规格构造器（`rangeParam`/`colorParam`/`vectorParam`/`matrixParam`/`enumParam`/`booleanParam`/`assetParam`）、严格值校验（`isValidParamValue`）与紧凑格式化展示。 |
| `ShaderIdent.ts` | 统一的着色器/TSL 合法标识符清洗与防重名生成工具（被 `MaterialDefs`、`aggregates`、`TslCodePrinter` 共用）。 |
| `DefaultGraphs.ts` | 新建常规单目标 PBR 与多渲染目标 MRT 工作台的默认起步节点图构造器。 |

---

## 三大子目录架构

### 1. `aggregates/` —— 自定义纯运算聚合节点子系统
| 文件 | 职责 |
| :--- | :--- |
| `AggregateModel.ts` | 定义 `AggregateNodeDef`、`AggregatePortDef`、`AggregatePreviewSource`、节点 kind 编解码（`agg:<id>`）、端口键清洗、默认起步子图构造与深拷贝工具。 |
| `AggregateValidation.ts` | 聚合节点纯运算白名单检查（`isAllowedInAggregate`）、嵌套依赖传递收集（`collectTransitiveAggregateIds`）、新增嵌套成环预判（`wouldAggregateCreateCycle`）与整组 DAG 三色 DFS 无环校验（`validateAggregateDag`）。 |
| `AggregateRegistry.ts` | 管理全局运行时与完全隔离校验作用域（`withIsolatedAggregates` / `withScopedAggregates` / `withAggregateInterface`）内的动态聚合节点定义生成、独立测试台输入映射以及在编译期递归内联展开聚合子图。 |

### 2. `compile/` —— 统一多后端着色器编译抽象
这套抽象让**同一套 168 个节点 `compile(...)` 函数**同时驱动实时 WebGPU 渲染（`gpu/shading/ExpressionBuilder.ts`）与 TypeScript TSL 源码打印导出（`gpu/export/tsl/TslCodePrinter.ts`）：

| 文件 | 职责 |
| :--- | :--- |
| `ShaderOperations.ts` | 泛型后端接口 `ShaderOps<T>`（运行时 `T = Three.js Node`，代码导出 `T = string`），涵盖标量/向量/矩阵构造、类型转换、四则/内置/自定义 WGSL 函数、内建几何量、Uniform/Attribute/Varying、贴图采样与 6 大材质模型着色请求。 |
| `NativeIntrinsics.ts` | 将 104 个数学/组件节点（82 个直接 1:1 `DIRECT_TSL_INTRINSICS` 映射 + 20 个特化分支如除零保护 `remainder`、参数重排 `select`、整型 `dot`、标量短路 `all`/`any` + `combine`/`combineMatrix`）直接编译为原生 TSL 表达式，免去多余 `wgslFn` 包装。 |
| `NodeInputs.ts` | 面向节点 `compile` 的强类型输入读取器，按输入端口期望类型自动插入 `ops.cast` 并透传未连线参数默认值。 |
| `VaryingOptions.ts` | WGSL 跨阶段 `Varying` 插值/采样修饰符唯一规整规则（整数属性强制 `flat`），保证实时渲染与导出 TSL 零漂移。 |
| `index.ts` | 逆向 DAG 表达式编译会话（`createCompileSession`）：带节点输出记忆化缓存、共享公共子表达式 `ops.let` 绑定与聚合子图隔离求值。 |

### 3. `nodes/` —— 168 个内建节点库（12 个分类目录）

| 目录 | 包含节点与设计特点 |
| :--- | :--- |
| `inputs/` | `uv`、`time`、`value`、`wgsl.value`（多态类型常量）、`uniform`（动态读取材质级 Uniform）。 |
| `geometry/` | `position`、`normal`、`tangent`、`vertexColor`、`vertexIndex`、`cameraInfo`、`frontFacing`、`fresnel`、`attribute`、`varying`（顶点到片元插值桥接）。 |
| `space/` | `spaceTransforms.ts`（`localToWorld`、`worldToLocal`、`localToView`、`worldToView`、`viewToWorld` 共 5 节点）、`toClipSpace`、`tangentTransform` 与矩阵变换辅助 `helpers.ts`。 |
| `transform/` | `transform`（2D/3D 坐标矩阵变换）与 `transformMatrix`（按 T × R × S 构造 `mat3`/`mat4`）。 |
| `components/` | `combine`、`split`、`combineMatrix`、`splitMatrix`（基于变长 `Tuple<N, Elem>` 的全多态拆合节点）。 |
| `math/` | 11 个按运算域归类的模块（`arithmetic`、`trig`、`exponential`、`interpolation`、`rounding`、`logic`、`conversion`、`bitwise`、`packing`、`vector`、`matrix`）+ `mapRange.ts` + `TypedMathNodeFactory.ts` + `MathNodeMetadata.ts`（统一公式/中文名/检索词）。 |
| `noise/` | `standardNoises.ts`（`whiteNoise`、`valueNoise`、`perlinNoise`、`simplexNoise`）、`voronoi.ts`（多输出 F1/F2/Edge/ID）、`NoiseNodeFactory.ts` 及纯 WGSL 2D/3D 噪声原语（`NoiseWgslPrimitives`/`2D`/`3D`）。 |
| `colors/` | `mix`、`multiply`、`ramp`（三段色带）、`hsv`（色相/饱和度/明度调节）。 |
| `texture/` | `imageTexture`（内置与本地上传位图采样）、`heightToNormal`、`normalBlend`（RNM 算法）、`parallaxUV`、`triplanar`（三平面坐标与权重混合双节点）。 |
| `materials/` | 6 大 Three.js 对应材质节点（`basicMaterial`、`lambertMaterial`、`phongMaterial`、`toonMaterial`、`standardMaterial`、`physicalMaterial`）与共享端口/参数辅助 `shared.ts`。 |
| `outputs/` | `materialOutput`（常规单目标）、`mrtOutput`（4 路 G-Buffer/AOV）、`vertexOutput`（顶点置换与法线输出）、`aggregateAnchors.ts`（聚合输入/输出锚点）及 `shared.ts`。 |

---

## 新增内建节点规范

1. 在 `nodes/<分类>/` 中使用对应工厂定义节点：
   - **单态节点**：`defineNode({ kind, label, en, color, inputs, output, params, compile })`；
   - **多态数学节点**：`defineTypedMathNode({ kind, types, nativeScalarInputs, params, wgsl? })`——**凡是命中 `NativeIntrinsics.ts` 的节点均不要填写 `wgsl` 字段**，仅无原生 TSL 对应项的底层运算提供 `wgsl` 片段；
   - **2D/3D 噪声节点**：`defineNoiseNode(...)`。
2. 在分类 `index.ts` 中导出并在 `nodes/index.ts` 注册。
3. 在 `NodeTaxonomy.ts` 的 `NODE_CATEGORIES` 中登记所属领域与子分类（**不要**在单节点定义中写冗余 `group` 字段），纯运算节点需确认是否纳入聚合白名单。

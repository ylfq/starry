# `@starry/type-solver`

零运行时依赖、零领域假设的通用有限域多轴位掩码类型求解子包。面向节点图、数据流管线、着色器图（WGSL/GLSL）、音频 DSP 或可视化脚本场景，提供类 TypeScript 泛型签名解析、输入驱动前向求解、增量兼容端口探测与按需懒单态化缓存。

---

## 设计原则与依赖边界

- **零运行时依赖**：纯 TypeScript 实现，严禁导入 `vue`、`three`、`@starry/node-canvas`、`@starry/studio` 或浏览器 DOM API（由仓库根 [`scripts/check-boundaries.mjs`](../../scripts/check-boundaries.mjs) 与 CI 自动强制守卫）。
- **零领域硬编码**：不内置 WGSL 向量维度、标量族、转换罚分或中文诊断；全部领域知识通过 `TypeDomainSpec<TConcrete>` 注入，在 `compileDomain(spec)` 启动期一次性预编译为只读 TypedArray 查找表。
- **热路径零堆分配**：具体类型被编码为连续整数 `TypeId (0..K-1)`，变量环境 `VarEnv` 使用定长 `Int32Array`，隐式转换矩阵与距离矩阵全部平铺为一维 `Uint8Array` / `Float64Array` / `Float32Array`。

---

## 内部五大子模块详解

### 1. `src/ast/` —— 通用多轴类型 AST 与格式化
| 文件 | 职责与核心数据结构 |
| :--- | :--- |
| `TypeAst.ts` | 定义 `TypeId`、`AxisExpr`（常量/掩码/泛型槽位）、`TypeExpr`（`product` / `union` / `tuple` / `void`）、`GenericClause`、`TypeScheme`、`VarEnv`（`Int32Array`）及位掩码工具（`indexToBit`、`singleBitIndex`、`maskToIndices`、`cloneEnv`）。 |
| `TypeFormat.ts` | 通用签名与约束格式化器（`formatAxisExpr`、`formatTypeExpr`、`formatClause`、`formatScheme`、`describeTypeExpr`），通过领域回调格式化产品类型与轴集合别名，供编辑器悬浮提示与签名面板展示。 |

### 2. `src/domain/` —— 领域规则契约与预编译查找表
| 文件 | 职责与核心数据结构 |
| :--- | :--- |
| `TypeDomainSpec.ts` | 声明宿主注入领域规则的完整契约：1..5 条正交离散轴（每轴 ≤ 31 取值）、语法构造器（`bare` / `shorthand` / `generic`）、具体类型编解码、隐式转换评估（`ConversionEval`）、偏好距离与平局权重、变长 `Tuple` 策略、位标门控后置守卫（`postUnifyGuard`）与本地化诊断构建器。 |
| `CompiledDomain.ts` | `compileDomain(spec)` 在启动期执行 $K \times K$ 扫描，产出只读 `CompiledDomain`：包含 `idToType` / `typeToId`、`packedToId`（5 轴位打包整数键）、`convStatus`（`0` 禁止 / `1` 隐式合法 / `2` 精确匹配）、`convPenalty`、`distanceLut`、`tieBreakLut` 以及每个具体类型预缓存的前向隐式可达 `implicitExprById`。 |

### 3. `src/dsl/` —— 类 TS 泛型签名词法与语法解析器
| 文件 | 职责与核心数据结构 |
| :--- | :--- |
| `SignatureLexer.ts` | 将签名字符串切分为标识符、数字、尖括号、冒号、管道符、展开符（`...`）与标点 Token 流。 |
| `SignatureParser.ts` | 领域驱动递归下降解析器，支持 `<N extends GenDim, T extends Num>(a: T \| gen<N, T>, b: ...): gen<N, T>`、变长元组 `...Tuple<N, Elem>`、多输出命名元组 `(r: f32, g: f32)` 与 `void`。按 `WeakMap<CompiledDomain, Map<string, GenericClause>>` 记忆化缓存，解析期同步调用 `classifyClauseFlags` 预标后置守卫位标。 |

### 4. `src/engine/` —— 位掩码合一、前向求解与增量兼容探测
| 文件 | 职责与核心算法 |
| :--- | :--- |
| `BitmaskUnifier.ts` | 实现多轴位掩码双向合一（`unifyTypeExprs`）：同族产品类型按轴求位与交集，异族报 `SHAPE_MISMATCH`；支持联合类型多分支并集合并、变长元组端口按索引收窄（`resolveClausePort`）及按轴最尖锐错误保留。 |
| `ClauseInstantiator.ts` | 根据具体绑定求值类型表达式（`evaluateTypeExpr` / `evaluateTypeExprId`）、展开变长端口（`instantiateClausePorts`）、位掩码 DFS 枚举全部合法具体绑定（`enumerateClauseBindings`）、计算默认绑定、主类型 `pivot` 与持久化兼容 `signatureId`。 |
| `CandidateScorer.ts` | 基于预编译 LUT 对候选绑定执行三层词典序评分：转换罚分和 → 偏好主类型距离与精确命中奖惩 → 子句序号与静态平局权重。 |
| `Diagnostics.ts` | 定义求解输入节点/边（`SolverNode` / `SolverEdge`）、求解结果（`SolveResult` / `SolvedNode`）、存活子句（`AliveClause`）与结构化冲突诊断构建器（支持环路、重复输入、缺失输出与类型不兼容精准定位）。 |
| `GraphTypeSolver.ts` | 按 Kahn 拓扑序执行纯前向整图求解（`solveGraphTypes`）：拆分单节点求解步骤（入边隐式合一 → 命中位标时触发 `postUnifyGuard` → 候选评分选优 → 输出发射），天然检测环路与重复输入且不产生反向约束抖动。 |
| `IncrementalCompat.ts` | 拖线起线时实时计算全部兼容异性端口（`findCompatiblePorts`）：① $O(V+E)$ 祖先/后代可达性剪枝可能成环的节点；② 固定端口走 $O(1)$ `convStatus` 查表快路径；③ 多态节点仅沿下游受影响子图局部重算，若输出类型与原图一致即提前剪枝返回。 |

### 5. `src/registry/` —— 按需懒单态化双索引缓存
| 文件 | 职责与核心算法 |
| :--- | :--- |
| `PolymorphicRegistry.ts` | `createPolymorphicCache` 不在启动期展开庞大笛卡尔重载表，而是按 `bindingCacheKey` 与持久化 `signatureId` 双索引按需构造并缓存具体签名对象，仅在需要完整签名下拉列表时惰性枚举。 |

---

## 快速上手（自定义非 WGSL 领域示例）

```ts
import { createTypeSolver, type TypeDomainSpec } from '@starry/type-solver'

type DataType = 'num' | 'str' | 'img'
const TYPES: readonly DataType[] = ['num', 'str', 'img']

const dataflowDomain: TypeDomainSpec<DataType> = {
  id: 'dataflow',
  defaultFallbackAxis: 0,
  bareValueAxis: 0,
  bareValueCtor: 'atom',
  axes: [
    {
      name: 'prim',
      values: TYPES,
      keywords: { num: 1, str: 2, img: 4 },
      aliases: { Any: 7 },
      defaultMask: 7,
    },
  ],
  constructors: [
    { name: 'atom', family: 0, fixedGuards: [7], fixedAxisValues: [-1], syntax: 'bare', unionPriority: 0 },
  ],
  concreteTypes: TYPES,
  encodeConcrete: t => ({ family: 0, axisValues: [TYPES.indexOf(t)] }),
  decodeConcrete: (_family, [idx]) => TYPES[idx!]!,
  evaluateConversion: (from, to) =>
    from === to
      ? { ok: true, exact: true, penalty: 0 }
      : from === 'num' && to === 'str'
        ? { ok: true, exact: false, penalty: 100 }
        : { ok: false, exact: false, penalty: Number.POSITIVE_INFINITY },
  buildImplicitExpr: t => ({
    kind: 'product',
    ctor: 'atom',
    family: 0,
    axes: [{ kind: 'axisMask', axis: 0, mask: t === 'num' ? 3 : t === 'str' ? 2 : 4 }],
    guards: [7],
  }),
  formatConcrete: t => t,
  formatProductExpr: expr => {
    const a = expr.axes[0]!
    return a.kind === 'axisConst' ? TYPES[a.valueIndex]! : a.kind === 'axisVar' ? a.name : 'Any'
  },
}

const solver = createTypeSolver(dataflowDomain)

const result = solver.solve(
  [
    { id: 'src', scheme: solver.parseScheme(['(): num']), overloadable: false },
    { id: 'pass', scheme: solver.parseScheme(['<T extends Any>(a: T): T']), overloadable: true },
    { id: 'sink', scheme: solver.parseScheme(['(a: str): void']), overloadable: false },
  ],
  [
    { from: 'src', to: 'pass', input: 'a' },
    { from: 'pass', to: 'sink', input: 'a' },
  ],
)
```

---

## 核心 API 速查

| API | 作用 |
| :--- | :--- |
| `createTypeSolver(spec)` | 预编译领域规则并返回绑定该领域的求解门面 `TypeSolverInstance` |
| `compileDomain(spec)` | 将 `TypeDomainSpec` 预编译为只读 `CompiledDomain` 查找表 |
| `solver.parseScheme(sources, preferredFirst?)` | 解析 1..N 条类 TS 泛型签名字符串并缓存为 `TypeScheme` |
| `solver.solve(nodes, edges)` | 按 Kahn 拓扑序执行纯前向整图求解，检测环路、重复输入与类型冲突 |
| `solver.findCompatiblePorts(nodes, edges, pending, candidates)` | 拖线起线时实时计算全部合法异性端口集合（含环检与增量加速） |
| `solver.canImplicitlyConvert(from, to)` | 查预编译 LUT $O(1)$ 判定两具体类型是否允许隐式转换 |
| `solver.createPolymorphicCache(scheme, factory, idStyle?)` | 构建按需单态化与 `bindingCacheKey`/`signatureId` 双索引缓存 |
| `solver.formatClause` / `formatScheme` / `formatTypeExpr` / `describeTypeExpr` | 格式化泛型/收窄后类型签名并生成悬浮约束说明 |

---

## 目录结构

```text
src/
├── index.ts                      # 统一导出与 createTypeSolver 工厂门面
├── ast/
│   ├── TypeAst.ts                # 通用位掩码工具、多轴 AST、紧凑 VarEnv、ConcreteBindings
│   └── TypeFormat.ts             # 泛型签名、环境收敛文本与悬浮约束描述格式化器
├── domain/
│   ├── TypeDomainSpec.ts         # 领域规则声明契约（轴、构造器、转换、守卫、诊断）
│   └── CompiledDomain.ts         # 预编译 TypedArray 查找表与 O(1) 转换查询
├── dsl/
│   ├── SignatureLexer.ts         # 通用签名词法分析器
│   └── SignatureParser.ts        # 领域驱动递归下降语法解析器与 WeakMap 子句缓存
├── engine/
│   ├── BitmaskUnifier.ts         # 多轴位掩码双向合一、union 并集合并与 Tuple 变长解析
│   ├── ClauseInstantiator.ts     # 单态化求值、端口展开、DFS 枚举、pivot 与 signatureId
│   ├── CandidateScorer.ts        # 基于预编译 LUT 的三层词典序候选评分
│   ├── Diagnostics.ts            # 求解输入输出类型定义与结构化冲突诊断构建器
│   ├── GraphTypeSolver.ts        # Kahn 拓扑序纯前向求解与单节点求解内核
│   └── IncrementalCompat.ts      # 环路预剪枝、O(1) 快路径与下游子图增量兼容探测
└── registry/
    └── PolymorphicRegistry.ts    # 按需单态化与双索引缓存器
```

## 独立检查命令

```sh
pnpm exec tsc -b packages/type-solver
```

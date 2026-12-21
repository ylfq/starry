# `@starry/type-solver`

零运行时依赖、零领域假设的通用有限域多轴位掩码类型求解引擎。面向节点图、数据流管线、着色器图（WGSL/GLSL）、音频 DSP 或可视化脚本场景，提供类 TypeScript 泛型签名解析、输入驱动前向求解、增量兼容端口探测与按需懒单态化缓存。

## 核心特性

- **通用多轴位掩码代数**：将任意领域的有限类型系统分解为「类型族 `family` + 1..5 条正交离散轴（每轴 ≤ 31 个取值）」，类型合一退化为常数时间按位与（`&`）运算。
- **零堆分配热路径（预编译 LUT）**：启动期通过 `compileDomain(spec)` 一次性将所有具体类型编码为连续整数 `TypeId (0..K-1)`，预编译隐式转换状态/罚分表（`Uint8Array` / `Float64Array`）、偏好结构距离表（`Uint8Array`）、静态平局表（`Float32Array`）以及前向隐式可达表达式。
- **紧凑数组变量域**：`VarEnv` 使用按槽位索引的 `Int32Array`，替代 `Map<string, number>` 消除热路径哈希与对象分配。
- **领域驱动签名 DSL**：解析 `<Params>(inputs): output` 类 TS 冒号签名，支持 `extends` 约束、联合类型（`|`）、变长元组端口（`...Tuple<N, Elem>`）、多输出命名元组与 `void`，子句按领域 `WeakMap` 记忆化缓存。
- **位标门控的后置语义守卫**：支持在解析期为子句打位标（`classifyClauseFlags`），求解时仅对命中标记的子句执行领域专属约束（如 WGSL 全标量输入守卫），普通子句零额外开销。
- **增量拖线兼容探测**：`findCompatiblePorts` 先以 $O(V+E)$ 祖先/后代可达性剪枝成环节点，再对固定端口走 $O(1)$ 转换矩阵查表，对多态节点仅沿下游拓扑子图局部重算并在输出未变时提前返回。
- **按需懒单态化双索引缓存**：`createPolymorphicCache` 不在启动期展开笛卡尔重载表，按 `bindingCacheKey` 与持久化 `signatureId` 双索引缓存具体签名。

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
        : { ok: false, exact: false, penalty: Number.POSITIVE_INFINITY, failure: 'SCALAR_MISMATCH' },
  buildImplicitExpr: t => ({
    kind: 'product',
    ctor: 'atom',
    family: 0,
    axes: [{ kind: 'axisMask', axis: 0, mask: t === 'num' ? 3 : t === 'str' ? 2 : 4 }],
    guards: [7],
  }),
  buildExactExpr: t => {
    const idx = TYPES.indexOf(t)
    return {
      kind: 'product',
      ctor: 'atom',
      family: 0,
      axes: [{ kind: 'axisConst', axis: 0, valueIndex: idx, bit: 1 << idx }],
      guards: [7],
    }
  },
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

## 依赖边界

- **运行时依赖**：无（纯 TypeScript，不依赖任何 UI 框架、着色器语言或图形 API）。
- **独立类型检查**：`pnpm exec tsc -b packages/type-solver`。

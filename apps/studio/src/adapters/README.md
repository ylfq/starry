# `src/adapters` —— WGSL 领域规则装配层

本模块是通用内核子包（`@starry/type-solver`、`@starry/node-canvas`）与繁星 WGSL/WebGPU 业务世界之间的**唯一规则装配层**。本目录严禁反向依赖 `editor/` 或 `components/`（由 `check:boundaries` 强制守卫）。

---

## 模块文件清单

| 文件 | 职责与关键实现 |
| :--- | :--- |
| `wgslTypeDomain.ts` | 向 `@starry/type-solver` 注入完整 WGSL 类型系统规则并导出全局预编译单例 `wgslSolver`（启动期一次性编译 `19 × 19` 转换/距离 LUT）：<br/>• 2 条离散轴：`WGSL_AXIS_DIM`（`1..4`，别名 `Dim` / `GenDim`）与 `WGSL_AXIS_SCALAR`（`f32/i32/u32/bool`，别名 `Int` / `Signed` / `Num` / `Scalar`）；<br/>• 10 个构造器（`scalar` / `gen` / `vec` / `vec2..4` / `mat` / `mat2..4`）；<br/>• 隐式转换代价矩阵（精确 `0`、标量扩维 `+100`、数值族转换 `+10000`、窄化 `+100000`；方阵禁转、向量禁缩维、`bool` 禁与数值互转）；<br/>• WGSL 全标量输入守卫（`postUnifyGuard`）：当所有可接受向量的端口均连入标量时，强制将 `gen<N, T>` 输出维度收敛为标量；<br/>• 变长 `Tuple` 端口映射（输入 `a..d`，向量输出 `x..w`，矩阵列输出 `c0..c3`）。 |
| `wgslCanvasAdapter.ts` | 工厂函数 `createWgslCanvasAdapter(...)` 向 `@starry/node-canvas` 注入画布表现规则：<br/>• 预冻结 19 种 `PortVisualStyle` 常量表，保证渲染热路径零分配；<br/>• 按结构指纹缓存 `NodeRenderMeta`（上限 512 自动淘汰）；<br/>• 针对 `physicalMaterial` 按已启用的物理扩展层及已连线端口动态折叠未启用端口；<br/>• 针对 `uniform` / `attribute` / `aggregateInput` 注入 `portless` 无端口内联选择器行；<br/>• 挂载泛型端口悬浮约束提示（`resolvePortHint`）与节点库拖放适配器（`wgslDragDropAdapter`）。 |
| `PortTypes.ts` | 19 种 WGSL 端口的视觉规范单一数据源（主题色、中文名、短徽章、WGSL 着色器名）以及供材质配置与聚合面板复用的分组下拉选项常量（`WGSL_ALL_TYPE_SELECT_GROUPS`、`WGSL_ATTRIBUTE_TYPE_SELECT_GROUPS`）。 |
| `PortDescriptions.ts` | 为画布悬浮提示与属性检查器解析每个输入/输出端口的上下文语义说明（覆盖内置节点自定义文案、已绑定 Uniform/Attribute 描述、聚合端口自定义说明及通用回退说明）。 |
| `NodeDragTransfer.ts` | 封装节点库向画布拖拽时的共享响应式载荷（`draggedNode`）与原生 `DataTransfer` 序列化/反序列化，绕过浏览器 `dragover` 阶段读取剪贴板受限的问题。 |

---

## 依赖边界

- **允许依赖**：`@starry/type-solver`、`@starry/node-canvas`、`src/math`、`src/graph`。
- **严禁依赖**：`src/editor`、`src/components`、`src/gpu`（渲染实现）。

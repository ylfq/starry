# `src/math` —— WGSL 数学类型基座

本模块是 `@starry/studio` 最底层的纯数据与数学契约层，**零外部运行时依赖**，且被 [`scripts/check-boundaries.mjs`](../../../../scripts/check-boundaries.mjs) 强制禁止依赖 `graph`、`gpu`、`editor`、`components` 或 `showcase`。

---

## 模块文件清单

| 文件 | 职责 |
| :--- | :--- |
| `MathTypes.ts` | 定义 19 种具体 WGSL 端口类型（`MathType`）、内部名与 WGSL 类型名双向映射、通道数与标量族查询、矩阵阶数、单位矩阵与分量合法性校验/规范化工具，以及可复用的 `WgslHelper` / `MathSpec` 契约。 |
| `TypeTraits.ts` | 将每个 `MathType` 拆解为三条正交特征 `(shape, width, scalar)`，并提供 `makeMathType` 与 `aggregateDistance`（用于多态候选评分中的偏好结构距离预编译表）。 |
| `index.ts` | 统一重导出公共类型与工具函数。 |

---

## 19 种具体 WGSL 端口类型映射

内部持久化标识在文档与节点签名中保持稳定（其中 `uv` 表示 `vec2<f32>`，`color` 表示 `vec3<f32>`）：

| 形状（`shape`） | `f32`（`scalar`） | `i32`（`int`） | `u32`（`uint`） | `bool` |
| :--- | :--- | :--- | :--- | :--- |
| 标量（`width = 1`） | `scalar` | `int` | `uint` | `bool` |
| 二维向量（`width = 2`） | `uv`（`vec2<f32>`） | `ivec2` | `uvec2` | `bvec2` |
| 三维向量（`width = 3`） | `color`（`vec3<f32>`） | `ivec3` | `uvec3` | `bvec3` |
| 四维向量（`width = 4`） | `vec4`（`vec4<f32>`） | `ivec4` | `uvec4` | `bvec4` |
| 浮点方阵（列主序） | `mat2`（4 通道）/ `mat3`（9 通道）/ `mat4`（16 通道） | — | — | — |

---

## 核心辅助能力

- **通道查询**：`isScalarType`、`matrixSize`、`laneCount`（标量 1 / 向量 $N$ / 方阵 $N^2$）、`laneType`、`typeName`（生成标准 WGSL 类型名如 `mat3x3<f32>`）。
- **分量校验与规整**：`validLane` / `normalizeLane`（保证 `f32` 为有限单精度、`i32` 落于 `[-2^31, 2^31-1]`、`u32` 落于 `[0, 2^32-1]`、`bool` 为 `0 | 1`），`matrixIdentity` 按列主序生成单位方阵默认参数。
- **结构距离**：`aggregateDistance(a, b)` 基于 `(shape, width, scalar)` 正交差值返回离散偏好距离，供 `adapters/wgslTypeDomain.ts` 在启动期预编译 `19 × 19` 距离查表。

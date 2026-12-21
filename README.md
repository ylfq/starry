# 繁星（Starry）

[![CI](https://github.com/ylfq/starry/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ylfq/starry/actions/workflows/ci.yml)
[![Deploy to GitHub Pages](https://github.com/ylfq/starry/actions/workflows/deploy-pages.yml/badge.svg?branch=main)](https://github.com/ylfq/starry/actions/workflows/deploy-pages.yml)

繁星（Starry）是一个基于 Vue 3、Three.js TSL 与 WebGPU 的程序化纹理节点编辑器。从「琥珀流纹」开始，调整噪声和颜色，即可在平面或球体上实时预览结果。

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

## 编辑第一张纹理

1. 初始节点图由 **UV 坐标 → 流纹噪声 → 颜色渐变 → 纹理输出** 组成。选中「流纹噪声」，在右侧调节「扭曲强度」。选中「颜色渐变」，修改暗部、中间色和高光。
2. 在左侧节点库中点击或直接将「细胞纹理」「柏林噪声」「单纯形噪声」「山脊噪声」「裂纹噪声」「白噪声」等节点拖入画布即可创建节点。把它的输出端口拖到「颜色渐变」的「系数」输入，即可用新的纹理替换流纹。也可以依次点击两个端口完成连接。双击连线可断开连接。
3. 切换到球体预览，拖动球体观察纹理。页面还提供分形噪声、波纹、棋盘格，以及颜色混合和正片叠底节点。
4. 点击右上角「导出」，选择 256、512、1024 或 2048 像素，保存方形 PNG。即使正在预览球体，导出文件也只包含输出节点的平面纹理。

拖动节点可调整布局。用滚轮缩放，按住空格拖动可平移画布。按 `F` 显示整张图，按 `/` 搜索节点，按 `?` 查看快捷键。使用 `Ctrl/Cmd + Z` 撤销，使用 `Ctrl/Cmd + Shift + Z` 重做。

## 在画布上编辑和预览

节点上的每个参数都有输入端口。你可以直接编辑行内的数值或色块，也可以连入其他节点的输出。例如，将「时间」接入「UV 坐标」的「旋转角度」即可让纹理旋转。连接期间手动值会保留，断开连线后继续生效。悬停输入或输出端口，或按 Tab 聚焦端口，可查看标量（`float`）、二维坐标（`vec2`）或 RGB 颜色（`vec3`）的类型提示。

点击节点标题上的眼睛，便可独立打开或关闭该节点上方的方形预览。纹理与噪声生成节点默认开启，其他节点默认关闭。节点缩略图直接由共享 WebGPU 渲染器绘制到各自的 `CanvasTarget`，根据画布缩放与屏幕像素比自动调整清晰度，并对视口外节点跳过绘制。

端口按数据类型着色。标量（`float`）为青绿，UV 坐标（`vec2`）为紫色，RGB 颜色（`vec3`）为橙色。拖线时跟随起始端口的颜色。同类型连接保持单色，标量接入颜色输入时，连线从青绿渐变到橙色，表示标量会作为灰度使用。

## 组合与拆分向量

左侧「组合与拆分」提供 Vec2、Vec3 和 Vec4 的快捷节点。「选择向量类型」还可以添加整数、无符号整数和布尔向量的对应节点。

例如，要交换一张纹理的红、蓝通道，把「颜色渐变」的输出接到「拆分 Vec3」的向量输入。把拆分节点的 **Z → X、Y → Y、X → Z** 分别连到「组合 Vec3」，再将组合结果接到「纹理输出」。每个分量都能独立使用，也能同时驱动多个输入。组合节点上未连接的分量可以直接填写。

## 用时间驱动波纹

选择「流光波纹」预设即可看到一个可编辑的动画。它把「时间」接到「乘法」的 A 输入，把 B 设为 2，再把乘积接到「波纹」的「相位」。默认每秒推进 2 弧度。把 B 改成负数，波纹会反向流动，设为 0 则静止。

在「材质预览」下方可以播放、暂停、归零，也可以在秒数字段输入时间来定位一帧。时间节点输出 **播放秒数 × 播放速率 + 时间偏移**。播放期间，右侧材质预览、动画节点缩略图与标量实时读数同步按帧率更新。PNG 导出保存当前帧，导出的节点图保存动画连接和参数，重新打开时从零开始。浏览器启用减少动态效果时，动画默认暂停。

## 使用 WGSL 运算库

打开左侧「基础运算 → WGSL 运算库」，按 WGSL 函数名（如 `smoothstep`）、运算符（如 `>>`）、中文名或类型搜索。「参数签名」指定节点的默认类型。侧栏的十个常用运算也支持自动推断。

例如，将「UV 坐标」接入「小数部分」时，`fract` 会对两个分量分别取小数，输入和输出都变为 `vec2<f32>`，可直接接到纹理节点的坐标端口。接入 RGB 颜色时，输入和输出都变为 `vec3<f32>`。`length` 等运算接收向量后仍输出标量。

连线时，编辑器会同时检查上游和下游端口，并在「节点属性」中显示当前签名。默认签名满足连线要求时优先使用它。若没有兼容的重载，原有连线会保留。断开所有连线后，节点恢复默认签名。各签名单独保存编辑过的参数。

- 函数库覆盖 [WGSL 数值内建函数](https://www.w3.org/TR/WGSL/#numeric-builtin-functions)，包含三角、指数、取整、插值、位操作、向量几何和矩阵运算。还提供比较、逻辑、条件选择、构造、类型转换及数据打包与解包。
- 端口支持 `f32`、`i32`、`u32`、`bool`、对应的二至四维向量，以及从两列两行到四列四行的九种浮点矩阵。点击向量或矩阵参数可编辑各分量，矩阵按列排列。连线需匹配类型，浮点标量可直接作为灰度连接到 RGB 输入。
- `frexp` 和 `modf` 的两个返回字段可分别选择。库中提供半精度量化与打包，原生 `f16` 端口、片元导数、纹理采样、原子与工作组操作不在基础运算库中。

## 保存与恢复

当前节点图会自动保存在本浏览器的本地存储中。清除站点数据前，或需要在另一台设备继续编辑时，请从「导出」中选择「导出节点图」，保存 `.starry.json` 文件（同时向后兼容导入旧版 `.strata.json`）。点击顶部项目名称，选择「打开节点图」即可恢复参数、布局和连线。

## 代码结构

仓库采用 pnpm workspace 对称 Monorepo 组织，拆分为两个零领域耦合的通用子包与一个载入 WGSL/WebGPU 适配的编辑器主体：

- [`packages/type-solver`](./packages/type-solver/README.md)（`@starry/type-solver`）：零运行时依赖的通用有限域多轴位掩码类型求解包。包含领域规则预编译查找表（`CompiledDomain`）、可配置类 TS 泛型签名解析器（`SignatureParser`）、位掩码合一器（`BitmaskUnifier`）、Kahn 拓扑前向求解器（`GraphTypeSolver`）、下游子图增量兼容端口探测器（`IncrementalCompat`）以及按需单态化双索引缓存（`PolymorphicRegistry`）。
- [`packages/node-canvas`](./packages/node-canvas/README.md)（`@starry/node-canvas`）：仅依赖 Vue 3 的通用节点图核心与画布渲染子包。`core/` 提供零 Vue 依赖的图模型、拓扑索引、贝塞尔连线与布局引擎；画布组件（`GraphCanvas`、`CanvasNodeCard`、`CanvasWireLayer`、`CanvasToolbar`、`ScrubNumberField`）通过 `CanvasAdapter` 与具名插槽接入宿主领域表现。
- [`apps/studio`](./apps/studio/README.md)（`@starry/studio`）：繁星（Starry）编辑器主体。
  - `src/adapters/`：`wgslTypeDomain.ts` 向 `@starry/type-solver` 载入 19 种 WGSL 数学类型、隐式转换矩阵、全标量输入守卫与中文诊断；`wgslCanvasAdapter.ts` 向 `@starry/node-canvas` 载入 19 色端口样式、布局宽度与泛型悬浮提示。
  - `src/math/`：定义 WGSL 数值类型、通道工具与正交特征距离。
  - `src/graph/`：管理 WGSL 节点契约、多态工厂（`NodeDefinitionFactory`、`TypedMathNodeFactory`、`NoiseNodeFactory`）、全量运算/噪声/变换节点库、图推断桥接（`GraphInference`）与 `compile/` 着色器编译。
  - `src/gpu/`：提供全局唯一的 WebGPU 服务（`GPUContext`、`UniformStore`、`ExpressionBuilder`、`MathOps`、`ProgramCache`、`ReadoutKernel`、`TextureExporter`、`GPUService`）。
  - `src/editor/` & `src/components/`：管理文档校验与旧版迁移、撤销重做、属性检查器、WGSL 运算库弹窗、GPU 缩略图（`useGPUThumbnails`）、实时预览与 Showcase 案例库。

## 构建与预览

主预览、节点缩略图、标量读数和导出纹理均由同一棵 `buildLanes` 表达式树在 GPU 上求值：参数改动只更新共享 uniform，无关分支改动不会触发缩略图重编译，空闲时不运行帧循环。

```sh
pnpm build
pnpm preview
```

`pnpm build` 检查 Vue 和 TypeScript 类型并将生产构建写入 `dist`；`pnpm preview` 启动本地生产预览服务。

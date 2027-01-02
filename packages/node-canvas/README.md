# `@starry/node-canvas`

零领域假设的通用节点图核心与 Vue 3 可视化画布渲染子包。不包含任何 WGSL、Three.js 或 WebGPU 逻辑，宿主编辑器通过 `CanvasAdapter` 与具名插槽注入端口配色、节点宽度、预览表面、内联参数控件与领域装饰。

---

## 双入口导出与边界约束

| 入口 | 依赖边界 | 导出内容 |
| :--- | :--- | :--- |
| `@starry/node-canvas/core` | **零框架、零 DOM 依赖**（纯 TS，可运行于 Node/Worker） | `GraphModel`、`GraphTopology`（邻接索引、祖先/下游遍历、子图缓存键）、`WirePath`（三次贝塞尔路径）、`DotGrid`（自适应点阵倍频纯数学算法）、`LayoutEngine`（卡片尺寸与端口世界锚点） |
| `@starry/node-canvas` | 仅 `peerDependencies: vue ^3.5`（严禁依赖 `three` / `@starry/type-solver` / `@starry/studio`） | 重导出全部 `core`，并包含 `CanvasAdapter` 契约、`GraphCanvas`、`CanvasNodeCard`、`CanvasWireLayer`、`CanvasToolbar`、`ScrubNumberField`、`vPortTip`、`vTip`、`tooltipCoordinator` 及全部画布交互 composables |

全部依赖隔离与 `core/` 零 DOM 规则由仓库根 [`scripts/check-boundaries.mjs`](../../scripts/check-boundaries.mjs) 自动门禁检查。

---

## 内部五大子模块详解

### 1. `src/core/` —— 无头纯逻辑内核（Headless Core）
| 文件 | 职责与核心算法 |
| :--- | :--- |
| `GraphModel.ts` | 定义通用最小图数据契约：`BaseGraphNode`、`BaseGraphEdge`、`BaseGraph`、`PortRef`、`ConnectOutcome`。 |
| `GraphTopology.ts` | 构建双向邻接表 `indexGraphAdjacency`；提供祖先/下游遍历（`collectAncestors` / `collectAffectedDescendants`）、谓词匹配（`hasMatchingAncestor`）与拓扑子图缓存键计算（`computeSubgraphKey`）。 |
| `LayoutEngine.ts` | 定义卡片布局常量 `DEFAULT_LAYOUT_METRICS`，按输出/输入行数量计算卡片高度（`cardHeightFromCounts`）、端口世界坐标锚点（`computePortAnchor`）与顶部预览框世界位置（`previewBoxPosition`）。 |
| `WirePath.ts` | 仅根据两端口坐标计算三次贝塞尔连线（`wirePath`）和裁剪包围盒（`wireBounds`）。水平控制柄长度只取决于水平跨距，保持同列正向分支的上下顺序。 |
| `DotGrid.ts` | 纯数学自适应点阵倍频计算（`resolveDotGridOctave`、`resolveDotGridLayers`、`computeDotGridRange`），随画布缩放平滑切换主/副两级网格间距与透明度，不触碰任何 DOM / Canvas API。 |

### 2. `src/adapter/` —— 宿主领域适配契约
| 文件 | 职责与核心接口 |
| :--- | :--- |
| `CanvasAdapter.ts` | 定义 `CanvasAdapter<TNode>`（`resolveNodeMeta` / `resolvePortStyle` / `resolvePortHint` / 可选 `dragDrop`）、`NodeRenderMeta`、`PortVisualStyle`、`RenderInputPort`（含 `portless` 无端口内联选择器支持）、`RenderOutputPort` 与 `CanvasDragDropAdapter`。 |

### 3. `src/composables/` —— 画布交互与渲染辅助组合式函数
| 文件 | 职责与交互行为 |
| :--- | :--- |
| `useViewport.ts` | 指针锚定滚轮缩放、中键/空格/抓手平移、`Shift + 滚轮` 水平平移、`ResizeObserver` 容器适配、`fit()` 居中（计入卡片、展开预览区与曲线包围盒），暴露 `isRectVisible(rect, margin)` 与 `previewPosition(node)` 供外部缩略图视口裁剪。 |
| `useCanvasDrag.ts` | 单选、`Shift` 加选/反选、空白区域框选、多选成组拖拽（拖拽帧仅更新局部临时偏移、释放后一次性提交坐标）、键盘方向键微移（`Shift` 加速）及宏观看图模式左键平移（`panOnDrag`）。 |
| `useCanvasWiring.ts` | 点击或拖线配对状态机、实时兼容端口高亮与不兼容置灰、悬空虚线预览、双击/右键/`Delete` 断线及错误诊断浮条展示。 |
| `useCanvasDrop.ts` | 通用外部节点库拖放到画布时的幽灵预览卡片跟随与世界坐标落点换算。 |
| `WireConnections.ts` | 构造画布双向连接索引（`indexConnections`）并计算每条 SVG 连线的几何路径与跨类型线性渐变颜色对（`describeWires`）。 |
| `useDotGrid.ts` | 调用无头 `core/DotGrid.ts` 算法，在 DPR 自适应 2D Canvas 上高效绘制自适应双层点阵背景。 |

### 4. `src/directives/` —— 统一全局悬浮提示协调器与指令
| 文件 | 职责与特性 |
| :--- | :--- |
| `tooltipCoordinator.ts` | 统一悬浮提示调度内核：全局互斥单例、预热快速切换、65ms 相邻跨缝桥接滑移、原地柔和淡出、四向自动翻转避让与精确箭头偏移；提供 `configureTooltipClipSelectors(...)` 供宿主注入业务滚动容器裁剪选择器（保持子包零宿主类名耦合），并提供 `suspendTooltips()` / `suppressHoverUntilMove()` / `dismissActiveTooltip()`。 |
| `vPortTip.ts` | 基于 `createTooltipDirective` 封装的端口悬浮提示指令，展示端口名称、类型徽章、泛型约束与中文说明。 |
| `vTip.ts` | 基于 `createTooltipDirective` 封装的通用 UI 悬浮提示指令，支持标题、正文、快捷键提示与四向首选定位。 |

### 5. `src/components/` —— 通用画布 UI 组件
| 文件 | 职责与特性 |
| :--- | :--- |
| `GraphCanvas.vue` | 通用主画布容器，装配视口、拖拽、连线、拖放与点阵背景，通过具名插槽接入宿主预览与内联参数控件。 |
| `CanvasNodeCard.vue` | 通用节点卡片框架（标题栏、强调色、展开预览开关、输出端口行、输入端口行与无端口选择器行）。 |
| `CanvasWireLayer.vue` | SVG 连线与跨类型 `<linearGradient>` 渲染层，带宽命中热区与悬空拖线虚线预览。 |
| `CanvasToolbar.vue` | 底部画布控制工具栏（缩放、适配、工具切换）与连线冲突错误浮条。 |
| `CanvasIcon.vue` | 内置 8 个画布控制线性 SVG 图标，不依赖外部图标库。 |
| `ScrubNumberField.vue` | Blender 风格水平拖拽数值控件（`Shift` 10× 精细微调、单击或直接键入数字进入文本直编、有界填充进度条，支持 `float` / `int` / `uint` / `bool` 模式及自定义 `format` / `sanitize`）。 |

---

## 宿主集成指南

### 1. 配置滚动裁剪容器并实现 `CanvasAdapter`

建议按 `typeId` 预冻结 `PortVisualStyle`，并按节点结构指纹缓存 `NodeRenderMeta`，保证高频拖拽帧零额外对象分配：

```ts
import { configureTooltipClipSelectors, type CanvasAdapter } from '@starry/node-canvas'

configureTooltipClipSelectors(['.graph-surface', '.library-scroll', '.inspector-scroll'])

export const myAdapter: CanvasAdapter<MyNode> = {
  resolveNodeMeta(node) {
    return {
      title: node.label,
      subtitle: node.en,
      accentColor: '#7ec4a8',
      width: 200,
      inputs: node.inputs.map(p => ({ key: p.key, label: p.label, typeId: p.type, hasParam: p.editable })),
      outputs: node.outputs.map(p => ({ key: p.key, label: p.label, typeId: p.type })),
      previewEnabled: node.preview,
    }
  },
  resolvePortStyle(typeId) {
    return PORT_STYLES[typeId] ?? { color: '#a5c4df', name: typeId, badge: typeId }
  },
  resolvePortHint() {
    return null
  },
}
```

### 2. 挂载 `<GraphCanvas>` 与具名插槽

```vue
<GraphCanvas
  ref="canvasRef"
  :graph="graph"
  :adapter="myAdapter"
  :selected="selectedId"
  :selected-ids="selectedIds"
  :connect="tryConnect"
  :compatible-ports="findCompatiblePorts"
  @select="onSelect"
  @select-many="onSelectMany"
  @move="onMove"
  @move-many="onMoveMany"
  @disconnect="onDisconnect"
  @toggle-preview="onTogglePreview"
  @drop-node="onDropNode"
  @viewport-change="onViewportChange"
>
  <template #node-preview="{ node, position, size, moving, beginDrag }">
    <canvas :style="{ left: position.x + 'px', top: position.y + 'px', width: size + 'px', height: size + 'px' }" @pointerdown.stop="beginDrag($event)" />
  </template>
  <template #node-icon="{ icon, size }"><MyIcon :name="icon" :size="size" /></template>
  <template #ghost-icon="{ icon, size }"><MyIcon :name="icon" :size="size" /></template>
  <template #output-meta="{ node, port }"><span>{{ node.formula }}</span></template>
  <template #param-field="{ node, port, connected, source }">
    <MyParamField :node="node" :port="port" :connected="connected" :source="source" />
  </template>
</GraphCanvas>
```

### 3. `<GraphCanvas>` 暴露能力（`defineExpose`）

- `fit(animate?)` 自适应缩放并居中整张节点图（计入卡片、展开预览区与实际 SVG 曲线包围盒）。显式调用此方法或点击工具栏的适应画布按钮时，组件会先发出 `fit` 事件，便于宿主关闭叠加视图。
- `centerPoint()`：返回当前视口中心的世界坐标。
- `previewPosition(node)`：返回指定节点上方预览框的世界坐标。
- `isRectVisible(rect, margin?)`：判断世界坐标矩形是否处于当前可视区域内。
- 响应式只读状态：`bounds`、`offset`、`zoom`。

---

## 目录结构

```text
src/
├── index.ts                      # 完整包入口（导出 core + 适配器契约 + composables + 指令 + 组件）
├── core/                         # Headless 纯逻辑入口（@starry/node-canvas/core，零 Vue / DOM 依赖）
│   ├── index.ts
│   ├── GraphModel.ts             # BaseGraphNode / BaseGraphEdge / BaseGraph / PortRef
│   ├── GraphTopology.ts          # 双向邻接索引、祖先/下游遍历、子图缓存键
│   ├── WirePath.ts               # 三次贝塞尔曲线路径计算
│   ├── DotGrid.ts                # 自适应双层点阵倍频纯数学计算
│   └── LayoutEngine.ts           # 可配置卡片尺寸与端口世界锚点计算
├── adapter/
│   └── CanvasAdapter.ts          # 宿主领域适配契约（NodeRenderMeta / PortVisualStyle / DragDrop）
├── composables/
│   ├── WireConnections.ts        # 双向连接索引与 SVG 路径/跨类型渐变描述
│   ├── useViewport.ts            # 视口缩放/平移/fit/可见性裁剪
│   ├── useCanvasDrag.ts          # 平移/成组拖拽/框选/快捷键状态机
│   ├── useCanvasWiring.ts        # 起线/配对/兼容高亮/错误提示状态机
│   ├── useCanvasDrop.ts          # 通用外部节点库拖放幽灵预览
│   └── useDotGrid.ts             # Canvas 2D 自适应点阵背景绘制包装
├── directives/
│   ├── tooltipCoordinator.ts     # 统一悬浮提示定位、互斥与可注入裁剪协调器
│   ├── vPortTip.ts               # 单浮层全局端口提示指令
│   └── vTip.ts                   # 通用 UI 悬浮提示指令（支持快捷说明与多向定位）
└── components/
    ├── GraphCanvas.vue           # 通用主画布容器
    ├── CanvasNodeCard.vue        # 通用节点卡片框架
    ├── CanvasWireLayer.vue       # SVG 连线与线性渐变层
    ├── CanvasToolbar.vue         # 底部工具栏与连线提示浮条
    ├── CanvasIcon.vue            # 内置 8 个画布控制内联 SVG 图标
    └── ScrubNumberField.vue      # 通用拖拽/编辑数值控件
```

## 独立检查命令

```sh
pnpm exec vue-tsc -b packages/node-canvas
```

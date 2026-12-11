# `@starry/node-canvas`

零领域假设的通用节点图核心与 Vue 3 可视化画布渲染子包。不包含任何 WGSL、Three.js 或 WebGPU 逻辑，宿主编辑器通过 `CanvasAdapter` 与具名插槽注入端口配色、节点宽度、预览表面、内联参数控件与领域装饰。

## 双入口导出

| 入口 | 依赖 | 内容 |
| :--- | :--- | :--- |
| `@starry/node-canvas/core` | **零框架依赖**（纯 TS） | `GraphModel`、`GraphTopology`（邻接索引、祖先/下游遍历、子图缓存键）、`WirePath`（三次贝塞尔路径）、`LayoutEngine`（卡片几何与端口锚点） |
| `@starry/node-canvas` | `peerDependencies: vue ^3.5` | 重导出全部 `core`，并包含 `CanvasAdapter` 协议、`GraphCanvas`、`CanvasNodeCard`、`CanvasWireLayer`、`CanvasToolbar`、`ScrubNumberField`、`vPortTip` 及画布交互 composables |

## 核心交互能力

- **视口导航（`useViewport`）**：指针锚定滚轮缩放、中键/空格/抓手工具平移、`Shift + 滚轮` 平移、`ResizeObserver` 自适应与 `fit()` 居中，并暴露 `isRectVisible(rect, margin)` 与 `previewPosition(node)` 供外部缩略图按视口裁剪。
- **拖拽与选择（`useCanvasDrag`）**：单选、`Shift` 加选/反选、空白区域框选、多选成组拖拽（拖拽期间仅更新局部偏移，释放后一次性提交坐标）、键盘方向键微移（`Shift` 加速）。
- **连线状态机（`useCanvasWiring` + `CanvasWireLayer`）**：点击或拖线配对、实时兼容端口高亮与不兼容端口置灰、悬空虚线预览、跨类型 SVG 线性渐变连线、宽命中热区、双击/右键/`Delete` 断线及错误诊断浮条。
- **端口悬浮提示（`vPortTip`）**：全画布共享单个全局浮层 DOM，`WeakMap` 管理元数据避免卸载泄漏，同时支持鼠标悬停与 `Tab` 键盘聚焦。
- **通用拖拽数值控件（`ScrubNumberField`）**：Blender 风格水平拖拽调参（按住 `Shift` 10× 精细微调）、单击或键入数字进入文本编辑、有界填充进度条，支持 `float` / `int` / `uint` / `bool` 模式及自定义 `format` / `sanitize`。

## 宿主集成指南

### 1. 实现 `CanvasAdapter`

建议按 `typeId` 预冻结 `PortVisualStyle`，并按 `(kind, signature, previewEnabled)` 缓存 `NodeRenderMeta`，保证画布在高频渲染与拖拽帧中零额外对象分配：

```ts
import type { CanvasAdapter } from '@starry/node-canvas'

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
  resolvePortHint(node, direction, portKey) {
    return null // 可选：返回泛型约束或附加类型说明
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
  <!-- 节点上方自定义预览区（例如 WebGPU 缩略图、图像或图表） -->
  <template #node-preview="{ node, position, size, moving, beginDrag }">
    <canvas :style="{ left: position.x + 'px', top: position.y + 'px', width: size + 'px', height: size + 'px' }" @pointerdown.stop="beginDrag($event)" />
  </template>

  <!-- 节点标题栏图标与外部拖放幽灵图标 -->
  <template #node-icon="{ icon, size }"><MyIcon :name="icon" :size="size" /></template>
  <template #ghost-icon="{ icon, size }"><MyIcon :name="icon" :size="size" /></template>

  <!-- 输出端口行附加信息（如公式或实时读数） -->
  <template #output-meta="{ node, port }"><span>{{ node.formula }}</span></template>

  <!-- 输入端口行内联参数控件 -->
  <template #param-field="{ node, port, connected, source }">
    <MyParamField :node="node" :port="port" :connected="connected" :source="source" />
  </template>
</GraphCanvas>
```

### 3. `<GraphCanvas>` 暴露方法（`defineExpose`）

- `fit()`：自适应缩放并居中整张节点图（计入卡片、展开预览区与实际 SVG 曲线包围盒）。
- `centerPoint()`：返回当前视口中心的世界坐标。
- `previewPosition(node)`：返回指定节点上方预览框的世界坐标。
- `isRectVisible(rect, margin?)`：判断世界坐标矩形是否处于当前可视区域内。
- 响应式只读状态：`bounds`、`offset`、`zoom`。

## 目录结构

```text
src/
├── index.ts                      # 完整包入口（导出 core + 适配器契约 + composables + 组件）
├── core/                         # Headless 纯逻辑入口（@starry/node-canvas/core）
│   ├── index.ts
│   ├── GraphModel.ts             # BaseGraphNode / BaseGraphEdge / BaseGraph / PortRef
│   ├── GraphTopology.ts          # 双向邻接索引、祖先/下游遍历、子图缓存键
│   ├── WirePath.ts               # 三次贝塞尔曲线路径计算
│   └── LayoutEngine.ts           # 可配置卡片尺寸与端口世界锚点计算
├── adapter/
│   └── CanvasAdapter.ts          # 宿主领域适配契约（NodeRenderMeta / PortVisualStyle / DragDrop）
├── composables/
│   ├── WireConnections.ts        # 双向连接索引与 SVG 路径/跨类型渐变描述
│   ├── useViewport.ts            # 视口缩放/平移/fit/可见性裁剪
│   ├── useCanvasDrag.ts          # 平移/成组拖拽/框选/快捷键状态机
│   ├── useCanvasWiring.ts        # 起线/配对/兼容高亮/错误提示状态机
│   └── useCanvasDrop.ts          # 通用外部节点库拖放幽灵预览
├── directives/
│   └── vPortTip.ts               # 单浮层全局端口提示指令
└── components/
    ├── GraphCanvas.vue           # 通用主画布容器
    ├── CanvasNodeCard.vue        # 通用节点卡片框架
    ├── CanvasWireLayer.vue       # SVG 连线与线性渐变层
    ├── CanvasToolbar.vue         # 底部工具栏与连线提示浮条
    ├── CanvasIcon.vue            # 内置 8 个画布控制内联 SVG 图标
    └── ScrubNumberField.vue      # 通用拖拽/编辑数值控件
```

## 依赖边界

- **对等依赖**：仅 `vue ^3.5.0`（`@starry/node-canvas/core` 零依赖）。
- **独立类型检查**：`pnpm exec vue-tsc -b packages/node-canvas`。

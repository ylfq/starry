# `src/components` 与 `src/styles` —— 工作室 UI 组件树与四层级联样式体系

组件树按 **7 个业务功能域**分组组织，严格遵循两条通信边界：
1. **`components/common/` 通用基础控件**：保持 **100% 纯 `props` / `emits`**，零业务上下文耦合，可在任意面板或弹窗中独立复用；
2. **业务面板（`shell/`、`library/`、`preview/`、`inspector/`）**：通过 `useEditorContext()`（[`editorContext.ts`](../editor/state/editorContext.ts)）直接订阅编辑器状态与指令，消除 `App.vue` 深层 prop 透传与事件中转链。

---

## 组件树七大业务分组详解

### 1. `common/` —— 零业务耦合通用基础控件（纯 `props` / `emits`）
| 组件 / 文件 | 职责 |
| :--- | :--- |
| `Icon.vue` & `iconPaths.ts` | 统一线性 SVG 图标组件与精简图标路径表（纯渲染逻辑与路径数据解耦）。 |
| `StudioSelect.vue` | 自定义无障碍下拉选择器（支持分组 `<optgroup>`、快捷键导航、弹出时自动调用 `suspendTooltips()` 避免悬停浮层冲突）。 |
| `ScrubNumberField.vue` | 面向工作室视觉风格的 `@starry/node-canvas` `ScrubNumberField` 薄样式包装。 |
| `TupleField.vue` | 2~4 维向量与 2×2/3×3/4×4 列主序方阵弹窗编辑控件。 |
| `TypedValueEditor.vue` | 覆盖全部 19 种 WGSL 类型的通用值编辑器（标量拖拽、布尔开关、向量/矩阵分页编辑器，被 `MaterialDefsPanel` 与 `AggregateInterfaceEditor` 复用）。 |
| `PlaybackTransportBar.vue` | 通用动画播放/暂停、时间轴定位与秒数读数控制条（供主预览面板与案例大弹窗共用）。 |
| `EnvIntensityControl.vue` | HDR IBL 环境光强度调节滑块与快捷重置控件。 |

### 2. `shell/` —— 应用顶栏、工作区标题、模态弹窗与异常兜底
| 组件 | 职责 |
| :--- | :--- |
| `StudioTopbar.vue` | 顶部主导航栏（工作台/案例库切换、撤销/重做、项目重命名、文件导入导出与帮助入口）。 |
| `WorkspaceHeader.vue` | 画布顶部工作区上下文栏（管线模式徽章、自定义节点钻取面包屑导航与快速返回上层）。 |
| `StudioDialogs.vue` | 统一 `<dialog>` 模态框管理器：项目重命名、新建着色器/MRT/自定义节点、高分辨率 PNG / 单 Pass MRT `.zip` / TSL `.ts` / `.starry.json` 导入导出以及快捷键帮助。 |
| `GpuRecoveryOverlay.vue` | WebGPU 显卡重置/设备丢失自动恢复期间的状态遮罩层。 |
| `UnsupportedPage.vue` | 浏览器不支持 WebGPU 或处于非安全 HTTP 上下文时的引导降级页（由 `main.ts` 直接挂载）。 |

### 3. `canvas/` —— 领域节点画布装配与星河宏观视界
| 组件 | 职责 |
| :--- | :--- |
| `GraphCanvas.vue` | 挂载 `@starry/node-canvas` `<GraphCanvas>` 的领域装配外壳：挂接 `createWgslCanvasAdapter`、`useGPUThumbnails`（`#node-preview` 插槽）、GPU 标量读数（`#output-meta`）、内联参数控件（`#param-field`）及 `useGalaxyTransition` 星河过渡交互。 |
| `NodeParamField.vue` | 节点卡片输入端口行内联控件分发器（颜色拾取、向量/矩阵 `TupleField`、材质定义与聚合输入下拉、已连线 `DrivenValues` 驱动态只读预览）。 |
| `StarryGalaxyOverlay.vue` | 挂接 `gpu/galaxy/GalaxyGpuRenderer` 的星河宏观叠加画布与悬浮 HUD（星体标签、节点类型筛选与点击聚焦返回）。 |

### 4. `library/` —— 左侧节点库与全文检索
| 组件 | 职责 |
| :--- | :--- |
| `NodeLibrary.vue` | 左侧节点检索与领域导航栏（6 大顶层领域垂直轨、二级分类胶囊、最近使用、按着色器/聚合模式自动过滤及局部作用域搜索输入框 `.lib-search-field`）。 |
| `NodeLibraryCategoryGroup.vue` | 可折叠节点子分类渲染单元（统一承载双列运算符网格 `grid` 与单列详细列表 `list`，支持点击添加与拖拽到画布）。 |

### 5. `preview/` —— 实时 3D/2D 渲染预览与多目标检查
| 组件 | 职责 |
| :--- | :--- |
| `MaterialPreviewPanel.vue` | 右侧顶部主预览面板：支持 6 种 PBR 几何体与 2 种聚合测试几何体切换、自适应 SSAA / 固定分辨率切换、MRT 通道（Target 0..3 与 2×2 四宫格）切换、HDR 环境光调节、动画控制条与展开大图模式。 |
| `TexturePreview.vue` | 绑定 `GPUService` 主预览画布、DPR 监听（`useDevicePixelRatio`）、3D 轨道拖拽缩放（`useSphereRotation`）与自适应分辨率度量回传。 |

### 6. `inspector/` —— 右侧属性检查器、材质配置与聚合节点编辑器
| 组件 | 职责 |
| :--- | :--- |
| `NodeInspector.vue` | 选中节点详情面板（节点描述、泛型签名、参数分组折叠、材质级 Uniform/Attribute 绑定、MRT/顶点输出连线摘要与快速操作）。 |
| `InspectorSignatureControls.vue` | 多态重载节点与 `signatureSelectable` 节点的具体签名切换下拉控件。 |
| `InspectorParamItem.vue` | 单个节点参数行渲染器（支持数值、色板、向量/矩阵、开关、枚举、物理层开关及通过 `loadImageAssetFile` 上传本地位图资产）。 |
| `MaterialDefsPanel.vue` | 材质级自定义与内置 `Uniform`（23 内置 + 自定义 19 类型）与 `Attribute`（10 内置 + 自定义 12 类型）管理面板，支持一键在画布生成引用节点。 |
| `MaterialDefSelect.vue` | 供卡片内联与检查器共用的 Uniform / Attribute 分组引用下拉器。 |
| `AggregatePanel.vue` | 自定义纯运算节点管理顶层容器，根据当前是否处于钻取编辑态切换接口编辑或聚合库浏览。 |
| `AggregateInterfaceEditor.vue` | 聚合节点元信息（名称/英文/主题色/说明）与多输入/多输出端口接口编辑器（支持测试台输入源与默认值编辑）。 |
| `AggregateLibraryBrowser.vue` | 当前项目聚合节点列表与浏览器个人自定义节点库浏览器（新建、钻取编辑、生成实例、复制、存库与导入导出 `.custom-node.starry.json`）。 |

### 7. `showcase/` —— 15 案例实时 WebGPU 渲染画廊
| 组件 | 职责 |
| :--- | :--- |
| `ShowcaseGallery.vue` | 案例库主视图：吸顶分类与关键词检索栏、全局/单卡封面几何切换、挂载 `ShowcaseRenderer` 与 `useShowcaseGrid` 可见性裁剪。 |
| `ShowcaseCard.vue` | 单个 1:1 高清案例卡片（静置单帧定格、悬停激活实时动画与 3D 旋转、单卡封面几何切换与一键打开至工作台）。 |
| `ShowcaseInspectModal.vue` | 案例大尺寸全功能检视弹窗（6 种几何体旋转缩放、HDR 强度、动画播放条、图拓扑统计与直接载入工作台）。 |

---

## `src/styles/` 四层级联全局样式架构

所有全局样式统一经 [`src/style.css`](../style.css) 按固定级联顺序引入，避免跨文件选择器覆盖与优先级漂移：

| 加载顺序 | 文件 | 职责 |
| :--- | :--- | :--- |
| 1 | `styles/tokens.css` | 设计令牌（深空色板、圆角、阴影、字体栈、层次 `z-index` 变量）、CSS Reset 与滚动条基础样式。 |
| 2 | `styles/controls.css` | 全局复用表单/按钮/徽章/切换胶囊/滑块/输入框通用交互控件样式。 |
| 3 | `styles/overlays.css` | 模态 `<dialog>` 弹窗、底部 Toast 通知条、`v-tip` / `v-port-tip` 悬浮提示浮层与箭头样式。 |
| 4 | `styles/layout.css` | 工作台三栏主骨架布局、顶部栏、侧栏折叠过渡、移动端响应式断点与 `prefers-reduced-motion` 无障碍降级规则（始终置于最末保证最高级联优先级）。 |

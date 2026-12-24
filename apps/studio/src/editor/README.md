# `src/editor` —— 编辑器业务逻辑、发布版文档契约与响应式状态切片

本模块承接工作台的全部应用层业务状态与领域交互逻辑，按 **8 个清晰业务子域**组织。核心编辑状态通过业务命令切片拆分，并由根外壳经强类型 `editorContextKey` 注入给各业务面板。

---

## 八大子目录全景详解

### 1. `document/` —— 发布版 `0.1.0` 文档编解码、版本规整与严格校验
| 文件 | 职责与核心规则 |
| :--- | :--- |
| `DocumentLimits.ts` | 全仓文档上限单一真源：`MAX_GRAPH_NODES`、`MAX_GRAPH_EDGES`、`MAX_MATERIAL_DEFS`、`MAX_AGGREGATES`（64）、`MAX_AGGREGATE_PORTS`、`MAX_DOCUMENT_ASSETS`（32）、`MAX_IMPORT_FILE_BYTES`（16 MB）、`MAX_IMAGE_DATA_URL_CHARS`。 |
| `VersionMigration.ts` | 定义发布版 schema 标识 `DOCUMENT_SCHEMA_VERSION = '0.1.0'`，**仅保留对已发布版本的兼容**（当前 `'0.1.0'` 及 `0.1.0` 初版数字标记 `3`），对不兼容/开发期历史/未知版本号明确返回 `unsupportedVersion: true` 拒绝加载；同时负责安全字段规整与 `formatVersionLabel`。 |
| `DocumentValidator.ts` | 纯只读、零副作用的严格校验器：在 `withIsolatedAggregates` 隔离作用域内逐节点校验 ID 唯一性、节点类型受支持性、坐标、签名、参数类型/范围与重载覆盖，交叉校验 `Uniform`/`Attribute`/`imageTexture`/`aggregateInput` 引用完整性、聚合 DAG 无环性及全图 WGSL 类型求解。**任何一项失败均拒绝加载并给出精确定位到节点/字段的中文诊断**。 |
| `DocumentCodec.ts` | 文档、独立自定义节点 `.custom-node.starry.json` 与个人聚合库的统一序列化/反序列化门面；加载通过全部校验后才将内嵌贴图载荷转存至 IndexedDB `AssetBlobStore`；导出跨设备单文件时从 IndexedDB 还原 Base64 DataURL。 |
| `AggregateLibraryStore.ts` | 浏览器本地个人自定义节点库持久化（存储带 `{ version: '0.1.0', aggregates }` 封装，同时兼容升级 `0.1.0` 初版裸数组格式）。 |
| `useDocument.ts` | 管理工作台当前文档快照、`localStorage` 自动保存（节流写盘）与事务化撤销/重做历史栈（合并连续拖拽/调参事务）。 |

### 2. `state/` —— 按业务域拆分的编辑器命令切片与上下文注入
| 文件 | 职责 |
| :--- | :--- |
| `useGraphEditor.ts` | 组合式薄门面：串联 `useDocument`、`useAggregateNavigation`、`useMaterialDefsCommands`、`useAggregateCommands` 与 `useGraphCommands`，对外暴露统一编辑器 API。 |
| `useGraphCommands.ts` | 节点增删改移、多选、连线/断线、参数与重载签名编辑、本地贴图资产上传与未使用资产回收、整图纯计算投影 `resolved`（零全局副作用）。 |
| `useAggregateNavigation.ts` | 钻取编辑栈（着色器主图 ↔ 任意嵌套层级聚合子图）、面包屑路径与全局运行时聚合注册表同步。 |
| `useAggregateCommands.ts` | 自定义聚合节点 CRUD、复制、输入/输出端口增删改排、跨文档所有实例同步迁移及个人聚合库保存/导入。 |
| `useMaterialDefsCommands.ts` | 材质级自定义 `Uniform` / `Attribute` CRUD、防重名生成与画布引用节点签名同步。 |
| `useGpuGraphSync.ts` | 单向响应式桥接器：按严格先后顺序将聚合上下文、活动输出端口、贴图资产、材质定义、已求解节点图、增量参数、选中态、环境光强度与时钟同步至共享 `GPUService`。 |
| `editorContext.ts` | 定义强类型 `InjectionKey<EditorContext>`（`editorContextKey`）与 `useEditorContext()`，分组为 `editor`、`shell`、`preview`、`actions` 四个业务域。 |
| `useStudioPreferences.ts` | 持久化工作台用户偏好（HDR 环境光强度、预览分辨率模式、导出分辨率）。 |
| `useStudioView.ts` | 管理「工作台 (`studio`) / 案例库 (`showcase`)」顶层视图切换与地址栏同步。 |
| `useStudioShortcuts.ts` | 集中处理工作台全局快捷键（`/` / `A` 搜索、`F` 适配、`G` 星河、`[`/`]` 折栏、`Ctrl/Cmd+Z` 撤销重做、`Delete` 删除、`?` 帮助）。 |
| `useToast.ts` | 轻量底部通知提示条队列与定时自动消失控制。 |
| `helpers.ts` | 状态切片共享辅助（短 UID、锁定签名切换、递归收集主图与重载参数中的已引用贴图 ID、未使用资产修剪）。 |

### 3. `preview/` —— 自适应 SSAA、3D 轨道旋转与缩略图调度
| 文件 | 职责 |
| :--- | :--- |
| `AdaptiveResolution.ts` | 结合容器物理像素、DPR、帧耗时遥测与双档超采样倍率，动态计算偶数对齐（`snapEvenPixel`）的渲染分辨率与 SSAA 提示文案。 |
| `PreviewShapes.ts` | 定义 6 种 PBR 3D 预览几何体与 2 种聚合节点测试几何体选项及类型守卫 `isPreviewMode`。 |
| `useDevicePixelRatio.ts` | 统一监听屏幕缩放/跨显示器迁移引起的 `window.devicePixelRatio` 变化（被主预览、缩略图与案例网格共用）。 |
| `useGPUThumbnails.ts` | 将画布内各节点缩略图 Canvas 绑定至共享 `GPUService`，执行视口裁剪、150ms DPR 防抖与读数/编译状态订阅。 |
| `usePlayback.ts` | 驱动全局动画秒表（仅在工作台存在时间/动画节点时活跃，无动画节点时零 rAF 空转）。 |
| `useSphereRotation.ts` | 3D 预览几何体惯性拖拽旋转、滚轮缩放与相机重置交互状态机。 |

### 4. `inspector/`、`library/`、`showcase/`、`canvas/` 与 `utils/`
| 子目录 | 文件与职责 |
| :--- | :--- |
| `inspector/` | `DrivenValues.ts`（解析被上游连线驱动端口的实时 GPU 读数与十六进制色块展示）、`VectorControlModel.ts`（向量/矩阵分量拖拽控件元数据与步长模型）。 |
| `library/` | `NodeSearchIndex.ts`（启动期一次性构建 168 节点中英文名/签名/运算符符号检索语料，支持精确运算符优先匹配与按着色器/聚合模式过滤）。 |
| `showcase/` | `useShowcaseCoverModes.ts`（案例库全局与单卡封面几何覆盖状态及 `localStorage` 持久化）、`useShowcaseGrid.ts`（`IntersectionObserver` 可见性裁剪与案例网格渲染尺寸自适应）。 |
| `canvas/` | `useGalaxyTransition.ts` 管理星图切换、首帧淡入与缩略图挂起，`galaxyLabels.ts` 在屏幕空间为节点名称选择位置，避开星体、其他标签与工具栏。 |
| `utils/` | `ui.ts`（`axisLabel`、`blurOnEnter`）、`color.ts`（`rgbToHex`、`rgbLanesToHex`）、`imageAssetLoader.ts`（本地图片文件校验、解码尺寸提取与 `TextureAssetRecord` 封装）。 |

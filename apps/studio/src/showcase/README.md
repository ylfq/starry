# `src/showcase` —— 15 个内置实时 WebGPU 案例库与声明式构图器

本模块作为独立顶层案例目录，位于 `graph/` 之上、`gpu/` 与 `editor/` 之下，既为案例库画廊提供 15 个高水准程序化材质与自定义节点演示案例，也作为端到端校验基准（全部 15 个案例均需严格通过 `DocumentValidator` 全节点检查与原生 TSL 代码导出）。

---

## 模块文件清单

| 文件 | 职责 |
| :--- | :--- |
| `index.ts` | 案例分类定义（`showcaseCategories`）、全部 15 个案例元数据目录（`showcaseCases`）、`ShowcaseId` 联合类型与查询工厂（`isShowcaseId` / `showcaseInfo` / `showcaseDocument`）。 |
| `GraphBuilder.ts` | 声明式节点图构造 DSL（`GraphBuilder`）：提供链式节点创建、自动默认参数填充、简洁连线、聚合节点锚点构造（`aggInput` / `aggOutput`）以及多材质/MRT 输出装配，显著降低复杂示例图的维护成本。 |
| `MaterialCases.ts` | 3 个高阶 PBR / MRT 材质案例（熔脉黑曜玄武岩、锻造大马士革钢、冰翠羊脂清漆玉）。 |
| `FluidCases.ts` | 4 个流体噪声与三维焦散/液态膜案例（极光域扭曲、熔岩裂晶、虹彩液态膜、深海焦散光网）。 |
| `OpticalCases.ts` | 4 个极坐标对称与光学干涉案例（星云漩涡、霓虹万花筒、量子干涉波、等离子反应堆）。 |
| `ClassicCases.ts` | 4 个纯运算自定义聚合节点入门模板（琥珀单纯形、冰川晶胞、靛蓝晶脉、流光柏林）。 |

---

## 全部 15 个内置案例清单

| 编号 | ID | 中文名 | 分类 | 默认封面几何 | 动态 | 核心展示特性 |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| `PBR—001` | `molten-obsidian` | 熔脉黑曜玄武岩 | PBR 物理材质 | `sphere` | 是 | Standard + Phong 双材质混编、4 路 MRT、顶点法线置换 |
| `PBR—002` | `damascus-steel` | 锻造大马士革钢 | PBR 物理材质 | `box` | 否 | Physical + Standard 混编、三维折叠锻纹、各向异性高光 |
| `PBR—003` | `celadon-jade` | 冰翠羊脂清漆玉 | PBR 物理材质 | `crystal` | 否 | Physical 体积透射、清漆釉面、三维单纯形云絮 |
| `FX—001` | `aurora-warp` | 极光域扭曲 | 流体与噪声 | `plane` | 是 | 自定义节点、双层 3D 单纯形域扭曲 + 3D 柏林极光场 |
| `FX—002` | `chromatic-vortex` | 星云漩涡 | 极坐标与光影 | `plane` | 是 | 自定义节点、无缝极坐标对数旋臂与吸积盘 |
| `FX—003` | `molten-caustics` | 熔岩裂晶 | 流体与噪声 | `crystal` | 是 | 三维局部坐标解理裂隙、清漆物理材质、RNM 双层法线 |
| `FX—004` | `iridescent-silk` | 虹彩液态膜 | 流体与噪声 | `cloth` | 是 | 自定义节点、三层 3D 噪声级联扭曲与余弦 RGB 薄膜干涉 |
| `FX—005` | `cyber-kaleidoscope` | 霓虹万花筒 | 极坐标与光影 | `plane` | 是 | 自定义节点、八重极坐标镜像折叠与径向谐波共振 |
| `FX—006` | `quantum-ripples` | 量子干涉波 | 极坐标与光影 | `plane` | 是 | 自定义节点、双利萨如轨道相干波源干涉条纹 |
| `FX—007` | `ocean-caustics` | 深海焦散光网 | 流体与噪声 | `cloth` | 是 | 自定义节点、双层反向漂移 3D Voronoi 水底焦散耀斑 |
| `FX—008` | `plasma-reactor` | 等离子反应堆 | 极坐标与光影 | `plane` | 是 | 自定义节点、三维电弧日冕噪声与心率脉动能量核 |
| `NODE—001` | `amber` | 琥珀单纯形 | 自定义节点模板 | `sphere` | 否 | 基础 3D 单纯形自定义节点双输出颜色与高度驱动 3D PBR |
| `NODE—002` | `glacier` | 冰川晶胞 | 自定义节点模板 | `crystal` | 否 | 3D Voronoi F1 冰晶自定义节点无缝包裹切面晶体 |
| `NODE—003` | `indigo` | 靛蓝晶脉 | 自定义节点模板 | `plane` | 否 | Voronoi `F2 - F1` 脉络自定义节点 + 法线浮雕 |
| `NODE—004` | `pulse` | 流光柏林 | 自定义节点模板 | `torus` | 是 | 外部时间驱动的 3D 柏林动态自定义节点环结模板 |

---

## 新增内置案例步骤

1. 在对应分类文件（`MaterialCases.ts` / `FluidCases.ts` / `OpticalCases.ts` / `ClassicCases.ts`）中使用 `GraphBuilder` 构造 `ShowcasePayload`（包含 `graph` 及可选 `aggregates` / `uniforms` / `attributes`）。
2. 在 `index.ts` 的 `showcaseDefinitions` 数组中注册元数据（编号 `code`、中文/英文标题、分类、是否 `animated`、默认 `coverMode`、主题色与说明），`ShowcaseId` 会自动推导更新。
3. 验证新案例可通过 `DocumentValidator.validateDocumentStrict` 严格全节点校验，并能正常在案例库渲染与导出 TSL 代码。

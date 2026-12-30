/**
 * 文档编辑、持久化与严格校验共享的容量与体积上限常量（单一真源）。
 * 节点图本身不设节点与连线数量上限，由导入文件体积上限（16 MB）与视口裁剪渲染兜底。
 */

/** 单份文档或个人自定义节点库允许的最大自定义聚合节点数量。 */
export const MAX_AGGREGATES = 64
/** 单个自定义聚合节点的单侧（输入或输出）最大端口数量。 */
export const MAX_AGGREGATE_PORTS = 16
/** 单份文档允许的最大材质级 `Uniform` / `Attribute` 定义数量。 */
export const MAX_MATERIAL_DEFS = 64
/** 单份文档允许的最大位图贴图资产数量。 */
export const MAX_DOCUMENT_ASSETS = 32
/** 单个 3D 场景允许保存的最大贴图资产数量（含多模型内置贴图与场景覆盖贴图）。 */
export const MAX_SCENE_ASSETS = 128
/** 导入 JSON / 贴图文件的最大原始字节上限（16 MB）。 */
export const MAX_IMPORT_FILE_BYTES = 16_000_000
/** 单张贴图上传文件的最大原始字节上限（16 MiB）。 */
export const MAX_IMAGE_FILE_BYTES = 16 * 1024 * 1024
/** 单张内嵌 Base64 贴图 DataURL 允许的最大字符长度。 */
export const MAX_IMAGE_DATA_URL_CHARS = 12_000_000

/**
 * 文档编辑、持久化与严格校验共享的容量与体积上限常量（单一真源）。
 * 保证编辑期拦截上限与导入/恢复校验上限完全一致，杜绝编辑合法但刷新后被校验拒绝的不一致问题。
 */

/** 单张节点图允许的最大节点数。 */
export const MAX_GRAPH_NODES = 256
/** 单张节点图允许的最大连线数。 */
export const MAX_GRAPH_EDGES = 1024
/** 单份文档或个人自定义节点库允许的最大自定义聚合节点数量。 */
export const MAX_AGGREGATES = 64
/** 单个自定义聚合节点的单侧（输入或输出）最大端口数量。 */
export const MAX_AGGREGATE_PORTS = 16
/** 单份文档允许的最大材质级 `Uniform` / `Attribute` 定义数量。 */
export const MAX_MATERIAL_DEFS = 64
/** 单份文档允许的最大位图贴图资产数量。 */
export const MAX_DOCUMENT_ASSETS = 32
/** 导入 JSON / 贴图文件的最大原始字节上限（16 MB）。 */
export const MAX_IMPORT_FILE_BYTES = 16_000_000
/** 单张贴图上传文件的最大原始字节上限（16 MiB）。 */
export const MAX_IMAGE_FILE_BYTES = 16 * 1024 * 1024
/** 单张内嵌 Base64 贴图 DataURL 允许的最大字符长度。 */
export const MAX_IMAGE_DATA_URL_CHARS = 12_000_000

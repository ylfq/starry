/**
 * 编辑器与渲染器共享的节点图公共入口。
 * 约定：`src/graph/` 内部子模块应直接引用兄弟文件，避免经过本入口导致循环依赖。
 */

export type {
  Edge,
  GNode,
  Graph,
  InputPort,
  Kind,
  MonomorphFactory,
  NodeCompileContext,
  NodeCompiler,
  NodeDefinition,
  NodeLibraryMeta,
  NodeSignature,
  OutputPort,
  Param,
  Params,
  ParamValue,
  PortType,
  RangeParam,
  ColorParam,
  TupleParam,
} from './GraphTypes'
export {
  cloneParamValue,
  colorParam,
  rangeParam,
  scalarParam,
  tupleParam,
  type ParamSpec,
} from './ParamSpecs'
export { buildNodeSignature, type MonomorphSpec } from './SignatureBuilder'
export { defineNode, type NodeSpec } from './NodeDefinitionFactory'
export {
  catalog,
  defaultGraph,
  defaultParams,
  defaultsOf,
  definitionOf,
  findSignatureByInputs,
  formatGenericSignature,
  formatSignature,
  hasSignature,
  inputsOf,
  isKind,
  isPreviewEnabled,
  makeNode,
  nodeDefinitions,
  nodeEn,
  nodeKinds,
  nodeLabel,
  nodeSignature,
  outputPorts,
  outputsOf,
  outputTypeOf,
  paramsOf,
  portAcceptsType,
  portTypeExprOf,
  signatureOf,
  signaturePivot,
} from './NodeCatalog'
export {
  adaptParamsForSignature,
  canConnect,
  compatiblePortsFor,
  compatibleSignatures,
  connectedEdges,
  pruneInvalidEdges,
  resolveGraph,
  resolveGraphDetailed,
  tryConnectEdges,
  type ConnectResult,
  type ResolveGraphResult,
} from './GraphInference'
export {
  affectedDescendants,
  ancestors,
  indexGraph,
  indexResolvedGraph,
  subgraphKey,
  usesTime,
  usesTimeFromIndex,
  type GraphIndex,
} from './GraphTopology'
export { compileGraph } from './compile'
export type { ComponentKey, NodeOutput, ShaderOps, SplitOutput } from './compile/ShaderOperations'
export type { TypeDiagnostic } from '@starry/type-solver'

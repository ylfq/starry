/**
 * Three.js TSL 着色器表达式适配器。
 * 将节点图无关的 `ShaderOps<Node>` 映射到 TSL 原语、隐式类型转换与共享 `UniformStore`。
 */

import {
  abs,
  add,
  bool,
  bvec2,
  bvec3,
  bvec4,
  cos,
  div,
  element,
  float,
  floor,
  fract,
  int,
  ivec2,
  ivec3,
  ivec4,
  mat2,
  mat3,
  mat4,
  max,
  min,
  mul,
  pow,
  sin,
  split,
  sqrt,
  sub,
  uint,
  uvec2,
  uvec3,
  uvec4,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { VarNode, type Node } from 'three/webgpu'
import { compileGraph, type Graph, type GraphIndex, type ShaderOps } from '../graph'
import {
  laneCount,
  laneType,
  matrixSize,
  type MathType,
  type MatrixType,
  type ScalarType,
  type VectorType,
} from '../math'
import { gpuMath } from './MathOps'
import type { UniformStore } from './UniformStore'

type NodeCtor = (...args: Node[]) => Node

/** 按具体 `VectorType` 索引的 TSL 向量构造器表。 */
const vectorCtors: Record<VectorType, NodeCtor> = {
  uv: vec2 as unknown as NodeCtor,
  color: vec3 as unknown as NodeCtor,
  vec4: vec4 as unknown as NodeCtor,
  ivec2: ivec2 as unknown as NodeCtor,
  ivec3: ivec3 as unknown as NodeCtor,
  ivec4: ivec4 as unknown as NodeCtor,
  uvec2: uvec2 as unknown as NodeCtor,
  uvec3: uvec3 as unknown as NodeCtor,
  uvec4: uvec4 as unknown as NodeCtor,
  bvec2: bvec2 as unknown as NodeCtor,
  bvec3: bvec3 as unknown as NodeCtor,
  bvec4: bvec4 as unknown as NodeCtor,
}

/** 按具体 `MatrixType` 索引的 TSL 方阵构造器表。 */
const matrixCtors: Record<MatrixType, NodeCtor> = {
  mat2: mat2 as unknown as NodeCtor,
  mat3: mat3 as unknown as NodeCtor,
  mat4: mat4 as unknown as NodeCtor,
}

const matColumn = element as unknown as (matrix: Node, index: Node) => Node
const asNode = (v: Node | number): Node => (typeof v === 'number' ? float(v) : v)
const binary = (op: (a: Node, b: Node) => Node) => (a: Node | number, b: Node | number) => op(asNode(a), asNode(b))
const unary = (op: (a: Node) => Node) => (a: Node | number) => op(asNode(a))

/** 生成指定标量族的 TSL 零值常量节点。 */
function zeroScalar(family: ScalarType): Node {
  switch (family) {
    case 'int':
      return int(0)
    case 'uint':
      return uint(0)
    case 'bool':
      return bool(false)
    default:
      return float(0)
  }
}

/** 按标量类型索引的 TSL 标量显式转换表。 */
const scalarCasts: Record<ScalarType, (node: Node) => Node> = {
  scalar: float as unknown as (node: Node) => Node,
  int: int as unknown as (node: Node) => Node,
  uint: uint as unknown as (node: Node) => Node,
  bool: bool as unknown as (node: Node) => Node,
}

/** 将 TSL 标量节点显式转换到目标标量族。 */
function castScalar(value: Node, to: ScalarType): Node {
  return scalarCasts[to](value)
}

/** 按隐式转换规则生成合法 WGSL 转换节点（支持 `gen<1> -> gen<N>` 扩展与 `f32 / i32 / u32` 互转）。 */
function castValue(value: Node, from: MathType, to: MathType): Node {
  if (from === to) return value
  const fromWidth = laneCount(from)
  const toWidth = laneCount(to)
  const fromScalar = laneType(from)
  const toScalar = laneType(to)
  if (fromWidth === 1 && toWidth === 1) return castScalar(value, toScalar)
  if (fromWidth === 1 && toWidth >= 2) {
    const lane = fromScalar === toScalar ? value : castScalar(value, toScalar)
    return vectorCtors[to as VectorType](lane)
  }
  if (fromWidth === toWidth && toWidth >= 2 && !matrixSize(from) && !matrixSize(to)) {
    return vectorCtors[to as VectorType](value)
  }
  return value
}

/** 生成任意具体 `MathType` 对应的 TSL 零值（标量、全零向量或全零方阵）。 */
function zeroValue(type: MathType): Node {
  const mSize = matrixSize(type)
  if (mSize) return matrixCtors[type as MatrixType](...Array<Node>(mSize * mSize).fill(float(0)))
  if (laneCount(type) === 1) return zeroScalar(laneType(type))
  return vectorCtors[type as VectorType](zeroScalar(laneType(type)))
}

/** 以任意目标节点（及可选输出端口）为终点构建共享 TSL 表达式节点。 */
export function buildExpression(
  source: Graph | GraphIndex,
  targetId: string,
  store: UniformStore,
  coord: Node<'vec2'>,
  seconds: Node<'float'>,
  usedUniforms?: Set<string>,
  targetOutput?: string,
): Node {
  const ops: ShaderOps<Node> = {
    n: v => float(v),
    zero: zeroValue,
    let: value => new VarNode(value, null, true),
    cast: castValue,
    vec: (type, ...args) => vectorCtors[type](...args),
    mat: (type, ...args) => matrixCtors[type](...args),
    comp: (vector, key) => split(vector, key),
    col: (matrix, index) => matColumn(matrix, uint(index)),
    add: binary(add as unknown as (a: Node, b: Node) => Node),
    sub: binary(sub as unknown as (a: Node, b: Node) => Node),
    mul: binary(mul as unknown as (a: Node, b: Node) => Node),
    div: binary(div as unknown as (a: Node, b: Node) => Node),
    min: binary(min as unknown as (a: Node, b: Node) => Node),
    max: binary(max as unknown as (a: Node, b: Node) => Node),
    pow: binary(pow as unknown as (a: Node, b: Node) => Node),
    fract: unary(fract as unknown as (a: Node) => Node),
    floor: unary(floor as unknown as (a: Node) => Node),
    abs: unary(abs as unknown as (a: Node) => Node),
    sin: unary(sin as unknown as (a: Node) => Node),
    cos: unary(cos as unknown as (a: Node) => Node),
    sqrt: unary(sqrt as unknown as (a: Node) => Node),
    math: (spec, args) => gpuMath(spec, args),
    param: (id, key, value, channel, valueType = 'scalar') =>
      store.acquire(id, key, value, channel, valueType, usedUniforms),
  }
  return compileGraph(source, targetId, ops, coord, seconds, targetOutput)
}

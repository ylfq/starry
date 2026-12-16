import type { NodeDefinition } from '../../GraphTypes'
import { localToViewNode } from './localToView'
import { localToWorldNode } from './localToWorld'
import { tangentTransformNode } from './tangentTransform'
import { toClipSpaceNode } from './toClipSpace'
import { viewToWorldNode } from './viewToWorld'
import { worldToLocalNode } from './worldToLocal'
import { worldToViewNode } from './worldToView'

export {
  localToViewNode,
  localToWorldNode,
  tangentTransformNode,
  toClipSpaceNode,
  viewToWorldNode,
  worldToLocalNode,
  worldToViewNode,
}

export const spaceNodes: readonly NodeDefinition[] = [
  localToWorldNode,
  worldToLocalNode,
  localToViewNode,
  worldToViewNode,
  viewToWorldNode,
  toClipSpaceNode,
  tangentTransformNode,
]

/**
 * 编辑器响应式状态向共享 WebGPU `GPUService` 同步的桥接组合式函数。
 * 统一编排聚合上下文、输出端口、贴图资产、材质 Uniform/Attribute、已求解节点图、
 * 增量参数同步、选中态、检视通道、环境光强度与动画时钟。
 */

import { watch, type ComputedRef, type Ref } from 'vue'
import type { GPUService, PreviewChannel, ToneMappingMode } from '../../gpu'
import type { AggregateNodeDef, Graph } from '../../graph'
import type { DocumentState } from '../document/DocumentCodec'

/** 编辑器向 WebGPU 渲染服务单向同步所需的全部响应式数据源与服务实例。 */
export interface GpuGraphSyncDeps {
  readonly gpu: GPUService
  readonly doc: Ref<DocumentState>
  readonly availableAggregates: ComputedRef<readonly AggregateNodeDef[]>
  readonly activeAggregateId: ComputedRef<string | null>
  readonly activeAggregate: ComputedRef<AggregateNodeDef | null>
  readonly registryTick: Ref<number>
  readonly resolved: ComputedRef<Graph>
  readonly selected: Ref<string>
  readonly previewChannel: Ref<PreviewChannel>
  readonly aggregateOutputPort: Ref<string>
  readonly envIntensity: Ref<number>
  readonly toneMapping: Ref<ToneMappingMode>
  readonly exposure: Ref<number>
  readonly seconds: Ref<number>
}

/** 挂载所有编辑器 → WebGPU 渲染服务的响应式同步监听器。 */
export function useGpuGraphSync({
  gpu,
  doc,
  availableAggregates,
  activeAggregateId,
  activeAggregate,
  registryTick,
  resolved,
  selected,
  previewChannel,
  aggregateOutputPort,
  envIntensity,
  toneMapping,
  exposure,
  seconds,
}: GpuGraphSyncDeps): void {
  // 同步自定义聚合节点上下文（必须在 setGraph 之前，确保 GPU 编译读取到最新的聚合子图与活动接口）
  watch(
    [availableAggregates, activeAggregateId, registryTick],
    ([aggs, activeId]) => {
      gpu.setAggregates(aggs, activeId, resolved.value)
    },
    { immediate: true, deep: true },
  )

  watch(
    () => activeAggregate.value?.outputs,
    outputs => {
      if (!outputs || outputs.length === 0) {
        aggregateOutputPort.value = ''
        gpu.setAggregateOutputPort('')
        return
      }
      if (!outputs.some(p => p.key === aggregateOutputPort.value)) {
        aggregateOutputPort.value = outputs[0]!.key
      }
      gpu.setAggregateOutputPort(aggregateOutputPort.value)
    },
    { immediate: true, deep: true },
  )

  watch(aggregateOutputPort, key => {
    gpu.setAggregateOutputPort(key)
  })

  watch(
    () => doc.value.assets,
    next => gpu.setAssets(next),
    { immediate: true, deep: true },
  )

  watch(
    [() => doc.value.uniforms, () => doc.value.attributes],
    ([u, a]) => gpu.setMaterialDefs(u, a),
    { immediate: true, deep: true },
  )

  watch(resolved, next => gpu.setGraph(next), { immediate: true })

  // 仅在原地编辑参数（未触发整图对象重建）时执行增量参数同步
  let lastParamsGraph = resolved.value
  watch(
    () => resolved.value.nodes.map(node => [node.params, node.previewShape]),
    () => {
      if (resolved.value !== lastParamsGraph) {
        lastParamsGraph = resolved.value
        return
      }
      gpu.syncParams(resolved.value)
    },
    { deep: true },
  )

  watch(selected, id => gpu.setSelected(id), { immediate: true })
  watch(previewChannel, ch => gpu.setPreviewChannel(ch), { immediate: true })
  watch(envIntensity, val => gpu.setEnvIntensity(val), { immediate: true })
  watch(toneMapping, mode => gpu.setToneMapping(mode), { immediate: true })
  watch(exposure, val => gpu.setExposure(val), { immediate: true })
  watch(seconds, t => gpu.setSeconds(t), { immediate: true })
}

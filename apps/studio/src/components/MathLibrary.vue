<script setup lang="ts">
/**
 * WGSL 运算库弹窗组件。
 * 支持按符号、中文名、WGSL 函数名或分类检索全部聚合运算节点，并展示其泛型签名与各端口类型约束。
 */

import { computed, nextTick, ref, watch } from 'vue'
import { definitionOf, type Kind } from '../graph'
import { wgslSolver } from '../adapters/wgslTypeDomain'
import { mathGroups, mathItems, matchesMath, type MathItem } from '../editor/MathLibraryCatalog'
import { portConstraintText, typeExprColor } from '../editor/TypeExprColor'
import Icon from './Icon.vue'

const emit = defineEmits<{ add: [kind: Kind] }>()

const dialog = ref<HTMLDialogElement>()
const search = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const queryText = ref('')
const group = ref('')
const chosenKind = ref<Kind | ''>('')

const commonOrder = ['+', '-', '*', '/', '%', 'abs', 'clamp', 'mix', 'smoothstep', 'dot', 'normalize']

const items = computed(() => {
  const filtered = mathItems.filter(
    item => (!group.value || item.group === group.value) && matchesMath(item, queryText.value),
  )
  const term = queryText.value.trim().toLowerCase()
  function rank(item: MathItem): number {
    if (item.name.toLowerCase() === term) return -1
    const index = commonOrder.indexOf(item.name)
    return index < 0 ? commonOrder.length : index
  }
  return [...filtered].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
})

const selected = computed(() => items.value.find(item => item.kind === chosenKind.value))

watch(
  items,
  rows => {
    if (!rows.some(item => item.kind === chosenKind.value)) chosenKind.value = rows[0]?.kind ?? ''
    if (list.value) list.value.scrollTop = 0
  },
  { immediate: true },
)

/** 打开运算库弹窗并预填搜索词、分类或默认定位的节点类型。 */
async function open(query = '', preferred = '', category = ''): Promise<void> {
  queryText.value = query
  group.value = category
  dialog.value?.showModal()
  await nextTick()
  const match = preferred
    ? items.value.find(item => item.name === preferred || item.kind === preferred)
    : items.value[0]
  chosenKind.value = match?.kind ?? items.value[0]?.kind ?? ''
  search.value?.focus()
  search.value?.select()
}

function add(): void {
  if (!selected.value) return
  emit('add', selected.value.kind)
  dialog.value?.close()
}

defineExpose({ open })
</script>

<template>
  <dialog
    ref="dialog"
    class="math-dialog"
    aria-label="WGSL 运算库"
    @click="$event.target === dialog && dialog?.close()"
    @keydown.stop
  >
    <header>
      <div>
        <div class="eyebrow mint">SHADER MATH</div>
        <h2>WGSL 运算库</h2>
      </div>
      <button class="icon-button" aria-label="关闭运算库" @click="dialog?.close()"><Icon name="close" /></button>
    </header>
    <div class="math-filters">
      <label class="math-search">
        <Icon name="search" :size="15" />
        <input ref="search" v-model="queryText" placeholder="搜索函数、运算符或类型…" aria-label="搜索 WGSL 运算" />
      </label>
      <select v-model="group" aria-label="运算分类">
        <option value="">全部分类</option>
        <option v-for="g in mathGroups" :key="g">{{ g }}</option>
      </select>
    </div>
    <div class="math-split">
      <div ref="list" class="math-operations" role="group" aria-label="运算列表">
        <button
          v-for="item in items"
          :key="item.key"
          :data-family="item.name"
          :class="{ chosen: chosenKind === item.kind }"
          :aria-pressed="chosenKind === item.kind"
          @click="chosenKind = item.kind"
        >
          <span>
            {{ item.name }}
            <em>{{ item.label }}</em>
          </span>
          <small>›</small>
        </button>
        <p v-if="!items.length">没有匹配的运算。</p>
      </div>
      <div v-if="selected" class="math-detail">
        <span class="eyebrow">{{ selected.group }}</span>
        <h3>{{ selected.name }}</h3>
        <strong>{{ selected.label }}</strong>
        <div class="generic-badge" :class="{ multiline: selected.clauses.length > 1 }">
          <span>{{ selected.polymorphic ? '泛型签名' : '签名' }}</span>
          <div class="clause-list">
            <code v-for="(clause, idx) in selected.clauses" :key="idx">{{ clause }}</code>
          </div>
        </div>
        <p v-if="definitionOf(selected.kind).description">{{ definitionOf(selected.kind).description }}</p>
        <p v-if="selected.polymorphic" class="infer-note">接入输入端口后自动前向推断具体 WGSL 类型，无需手动选择重载。</p>
        <div class="io-list">
          <div v-for="(port, index) in selected.inputs" :key="port.key ?? 'in-' + index">
            <i :style="{ background: typeExprColor(port.type) }" />
            <span>{{ port.label }}{{ port.variadic ? ' (×N)' : '' }}</span>
            <code :title="portConstraintText(port.type, port.clause)">{{ wgslSolver.formatTypeExpr(port.type) }}</code>
          </div>
          <div
            v-for="(port, index) in selected.outputs"
            :key="port.key ?? 'out-' + index"
            :class="{ 'io-result': index === 0 }"
          >
            <i :style="{ background: typeExprColor(port.type) }" />
            <span>{{ port.key ? '输出 ' + port.label : port.label }}{{ port.variadic ? ' (×N)' : '' }}</span>
            <code :title="portConstraintText(port.type, port.clause)">{{ wgslSolver.formatTypeExpr(port.type) }}</code>
          </div>
        </div>
      </div>
    </div>
    <footer>
      <small>{{ items.length }} 个匹配项</small>
      <button class="primary" :disabled="!selected" @click="add">
        <Icon name="plus" :size="14" />
        添加节点
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.math-dialog {
  width: min(650px, calc(100vw - 24px));
  max-height: 90dvh;
  overflow: auto;
  padding: 0;
  background: #202523;
  color: #e3eae4;
  border: 1px solid #435046;
  border-radius: 10px;
  box-shadow: 0 20px 80px #0008;
}
.math-dialog::backdrop {
  background: #080c0bcc;
}
.math-dialog > header,
.math-dialog footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 17px 20px;
}
.math-dialog h2 {
  margin-top: 5px;
  font-size: 20px;
}
.math-filters {
  display: flex;
  gap: 8px;
  padding: 0 20px 14px;
}
.math-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 9px;
  flex: 1;
  min-width: 0;
  background: #151a17;
  border: 1px solid #444d46;
  border-radius: 5px;
  color: #b8c6ba;
}
.math-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: none;
  outline: 0;
  padding: 8px 0;
  color: inherit;
  font-size: 12px;
}
.math-search:focus-within {
  outline: 1px solid var(--mint);
}
select {
  font-size: 12px;
  color: #d2ddd5;
  padding: 5px;
  border: 1px solid #455047;
  border-radius: 4px;
  background: #242c26;
  max-width: 100%;
}
.math-split {
  display: grid;
  grid-template-columns: minmax(125px, 0.8fr) minmax(0, 1.2fr);
  height: clamp(210px, 44dvh, 370px);
  border-block: 1px solid #354039;
}
.math-operations,
.math-detail {
  min-width: 0;
  overflow: auto;
}
.math-operations {
  padding: 6px;
  background: #1a1f1c;
  border-right: 1px solid #354039;
}
.math-operations button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  width: 100%;
  text-align: left;
  padding: 7px 9px;
  border-radius: 4px;
  font: 12px var(--mono);
  overflow-wrap: anywhere;
}
.math-operations button > span {
  display: grid;
  gap: 3px;
}
.math-operations em {
  font:
    10px/1.25 system-ui,
    sans-serif;
  color: #a7b6a9;
}
.math-operations small,
.math-dialog footer small {
  font: 10px var(--mono);
  color: #a4b5a8;
}
.math-operations button:hover,
.math-operations .chosen {
  background: #304036;
  color: #c3efce;
}
.math-operations p,
.math-detail p {
  color: #afbab1;
  font-size: 12px;
  padding: 8px 0;
  line-height: 1.6;
}
.math-detail {
  padding: 18px;
}
.math-detail h3 {
  margin: 6px 0 5px;
  font: 600 19px var(--mono);
  overflow-wrap: anywhere;
}
.math-detail strong {
  font-size: 12px;
  color: #c3d1c6;
}
.generic-badge {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
  padding: 7px 10px;
  border-radius: 5px;
  background: #17211d;
  border: 1px solid #355043;
  font-size: 11px;
  color: #9cb9a9;
}
.generic-badge.multiline {
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
}
.generic-badge > span {
  white-space: nowrap;
  flex-shrink: 0;
}
.clause-list {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.generic-badge code {
  font: 11px/1.4 var(--mono);
  color: var(--mint);
  text-align: right;
  overflow-wrap: anywhere;
}
.generic-badge.multiline code {
  text-align: left;
}
.infer-note {
  margin-top: 0;
  padding-top: 2px;
  color: #8fa196;
  font-size: 11px;
}
.io-list {
  margin-top: 10px;
}
.io-list > div {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11px;
  padding: 5px 1px;
  color: #c8d2c9;
}
.io-list i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.io-list code {
  margin-left: auto;
  font: 10.5px var(--mono);
  color: #a6b9aa;
}
.io-result {
  border-top: 1px solid #3c463e;
  margin-top: 5px;
  padding-top: 8px;
}
.math-dialog footer button {
  display: flex;
  gap: 5px;
  align-items: center;
  padding: 7px 13px;
  font-size: 12px;
}
.math-dialog footer {
  padding: 12px 20px;
}
@media (max-width: 460px) {
  .math-detail {
    padding: 12px 10px;
  }
  .math-split {
    grid-template-columns: minmax(100px, 0.75fr) minmax(0, 1.25fr);
  }
  .math-filters {
    padding-inline: 12px;
  }
  .math-filters > select {
    max-width: 103px;
  }
}
</style>

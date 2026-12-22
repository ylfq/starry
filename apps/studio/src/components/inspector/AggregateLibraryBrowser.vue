<script setup lang="ts">
/**
 * 自定义聚合节点项目列表与浏览器个人库管理视图（模式 B）。
 * 负责在着色器模式下新建、导入、添加、钻取编辑、复制、导出与收藏自定义聚合节点。
 */

import { computed, ref } from 'vue'
import { aggregateKindOf } from '../../graph'
import { useEditorContext } from '../../editor/state/editorContext'
import Icon from '../common/Icon.vue'

const { editor, actions } = useEditorContext()

const importInput = ref<HTMLInputElement>()
const showProjectAggs = ref(true)
const showLibrary = ref(true)
const foldedAggCards = ref<Set<string>>(new Set())

const rootAggregateId = computed(() =>
  editor.docMode.value === 'aggregate' ? editor.doc.value.rootAggregateId : undefined,
)

const aggRefCounts = computed(() => {
  const counts = new Map<string, number>()
  const nodes = editor.graph.value.nodes
  for (const agg of editor.docAggregates.value) {
    const targetKind = aggregateKindOf(agg.id)
    let count = 0
    for (const n of nodes) {
      if (n.kind === targetKind) count++
    }
    counts.set(agg.id, count)
  }
  return counts
})

const librarySavedIds = computed(() => new Set(editor.libraryAggregates.value.map(a => a.id)))

function isAggCardFolded(scope: 'doc' | 'lib', id: string): boolean {
  return foldedAggCards.value.has(`${scope}:${id}`)
}

function toggleAggCardFold(scope: 'doc' | 'lib', id: string): void {
  const key = `${scope}:${id}`
  const next = new Set(foldedAggCards.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  foldedAggCards.value = next
}

function onImportFileChange(event: Event): void {
  const input = event.currentTarget
  if (!(input instanceof HTMLInputElement)) return
  const file = input.files?.[0]
  if (file) void actions.importAggregateJson(file)
  input.value = ''
}
</script>

<template>
  <p class="schema-intro">
    自定义节点仅包含无外部依赖的纯运算子图，通过专属 <code>自定义输入 / 自定义输出</code> 暴露端口，可在任意着色器中复用。
  </p>

  <div class="agg-toolbar">
    <button type="button" class="agg-primary-btn" @click="actions.createAggregate()">
      <Icon name="plus" :size="13" />
      <span>新建自定义节点</span>
    </button>
    <button
      v-tip="'从本地导入 .starry.json 自定义节点文件'"
      type="button"
      class="agg-secondary-btn"
      @click="importInput?.click()"
    >
      <Icon name="import" :size="13" />
      <span>导入</span>
    </button>
    <input
      ref="importInput"
      hidden
      type="file"
      accept=".json,application/json"
      @change="onImportFileChange"
    />
  </div>

  <!-- 当前项目中的自定义节点 -->
  <div class="def-block">
    <div class="def-block-head">
      <button
        type="button"
        class="def-block-toggle"
        :aria-expanded="showProjectAggs"
        @click="showProjectAggs = !showProjectAggs"
      >
        <Icon name="chevron" :size="12" class="sec-caret" :class="{ folded: !showProjectAggs }" />
        <Icon name="aggregate" :size="14" />
        <strong>当前项目自定义节点</strong>
        <span class="def-count">{{ editor.docAggregates.value.length }} 个</span>
      </button>
    </div>

    <template v-if="showProjectAggs">
      <p v-if="editor.docAggregates.value.length === 0" class="empty-port-hint">
        当前项目尚未定义自定义节点；点击上方「新建自定义节点」或从下方个人库添加。
      </p>

      <div v-else class="def-card-list">
        <div
          v-for="agg in editor.docAggregates.value"
          :key="agg.id"
          class="def-card agg-item-card"
          :class="{ folded: isAggCardFolded('doc', agg.id) }"
        >
          <button
            type="button"
            class="agg-item-head agg-item-head-btn"
            :aria-expanded="!isAggCardFolded('doc', agg.id)"
            @click="toggleAggCardFold('doc', agg.id)"
          >
            <Icon
              name="chevron"
              :size="11"
              class="sec-caret"
              :class="{ folded: isAggCardFolded('doc', agg.id) }"
            />
            <span class="agg-color-bar" :style="{ background: agg.color ?? '#38bdf8' }" />
            <div class="agg-item-titles">
              <strong>{{ agg.name }}</strong>
              <small>{{ agg.inputs.length }} 入 · {{ agg.outputs.length }} 出</small>
            </div>
            <span class="ref-pill" :class="{ active: (aggRefCounts.get(agg.id) ?? 0) > 0 }">
              {{ aggRefCounts.get(agg.id) ?? 0 }} 引用
            </span>
          </button>

          <template v-if="!isAggCardFolded('doc', agg.id)">
            <p v-if="agg.description" class="agg-item-desc">{{ agg.description }}</p>

            <div class="agg-item-actions">
              <button
                v-tip="'添加到当前画布'"
                type="button"
                class="agg-mini-btn primary"
                @click="actions.spawnAggregate(agg.id)"
              >
                <Icon name="plus" :size="11" />
                <span>添加</span>
              </button>
              <button
                v-tip="'进入内部纯运算子图编辑'"
                type="button"
                class="agg-mini-btn"
                @click="actions.enterAggregate(agg.id)"
              >
                <Icon name="edit" :size="11" />
                <span>编辑</span>
              </button>
              <button
                v-tip="librarySavedIds.has(agg.id) ? '同步更新至个人自定义节点库' : '存入个人自定义节点库'"
                type="button"
                class="def-icon-btn"
                :class="{ saved: librarySavedIds.has(agg.id) }"
                aria-label="存入个人自定义节点库"
                @click="actions.saveAggregateToLibrary(agg.id)"
              >
                <Icon name="bookmark" :size="11" />
              </button>
              <button
                v-tip="'复制自定义节点'"
                type="button"
                class="def-icon-btn"
                aria-label="复制自定义节点"
                @click="actions.duplicateAggregate(agg.id)"
              >
                <Icon name="copy" :size="11" />
              </button>
              <button
                v-tip="'导出自定义节点 (.starry.json)'"
                type="button"
                class="def-icon-btn"
                aria-label="导出自定义节点"
                @click="actions.exportAggregateJson(agg.id)"
              >
                <Icon name="export" :size="11" />
              </button>
              <button
                v-if="agg.id !== rootAggregateId"
                v-tip="'从当前项目删除'"
                type="button"
                class="def-icon-btn danger"
                aria-label="删除自定义节点"
                @click="actions.deleteAggregate(agg.id)"
              >
                <Icon name="trash" :size="11" />
              </button>
            </div>
          </template>
        </div>
      </div>
    </template>
  </div>

  <!-- 浏览器个人自定义节点库 -->
  <div class="def-block">
    <button
      type="button"
      class="builtin-toggle"
      :aria-expanded="showLibrary"
      @click="showLibrary = !showLibrary"
    >
      <Icon name="chevron" :size="12" class="builtin-caret" :class="{ folded: !showLibrary }" />
      <span>个人自定义节点库（本地复用）</span>
      <small>{{ editor.libraryAggregates.value.length }} 项</small>
    </button>

    <template v-if="showLibrary">
      <p v-if="editor.libraryAggregates.value.length === 0" class="empty-port-hint">
        暂无已收藏自定义节点；点击任意自定义节点的书签图标即可保存到本地跨项目复用。
      </p>
      <div v-else class="def-card-list">
        <div
          v-for="agg in editor.libraryAggregates.value"
          :key="'lib-' + agg.id"
          class="def-card agg-item-card"
          :class="{ folded: isAggCardFolded('lib', agg.id) }"
        >
          <button
            type="button"
            class="agg-item-head agg-item-head-btn"
            :aria-expanded="!isAggCardFolded('lib', agg.id)"
            @click="toggleAggCardFold('lib', agg.id)"
          >
            <Icon
              name="chevron"
              :size="11"
              class="sec-caret"
              :class="{ folded: isAggCardFolded('lib', agg.id) }"
            />
            <span class="agg-color-bar" :style="{ background: agg.color ?? '#38bdf8' }" />
            <div class="agg-item-titles">
              <strong>{{ agg.name }}</strong>
              <small>{{ agg.inputs.length }} 入 · {{ agg.outputs.length }} 出</small>
            </div>
          </button>
          <template v-if="!isAggCardFolded('lib', agg.id)">
            <p v-if="agg.description" class="agg-item-desc">{{ agg.description }}</p>
            <div class="agg-item-actions">
              <button
                v-tip="'导入并添加到当前画布'"
                type="button"
                class="agg-mini-btn primary"
                @click="actions.spawnAggregate(agg.id)"
              >
                <Icon name="plus" :size="11" />
                <span>使用</span>
              </button>
              <button
                v-tip="'引入当前项目并进入编辑'"
                type="button"
                class="agg-mini-btn"
                @click="actions.enterAggregate(agg.id)"
              >
                <Icon name="edit" :size="11" />
                <span>编辑</span>
              </button>
              <button
                v-tip="'从个人自定义节点库移除（不影响已引用的项目副本）'"
                type="button"
                class="def-icon-btn danger"
                aria-label="从个人自定义节点库移除"
                @click="actions.deleteLibraryAggregate(agg.id)"
              >
                <Icon name="trash" :size="11" />
              </button>
            </div>
          </template>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.schema-intro {
  margin-top: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--text-2);
}
.schema-intro code {
  padding: 1px 5px;
  border-radius: 3px;
  background: #080c14;
  border: 1px solid var(--border);
  color: var(--accent-strong);
  font: 10.5px var(--mono);
}
.agg-toolbar {
  display: flex;
  gap: 6px;
  margin-top: 9px;
}
.agg-primary-btn {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 28px;
  border-radius: var(--radius-xs);
  background: var(--accent-bg);
  border: 1px solid rgba(56, 232, 255, 0.36);
  color: #dcf9ff;
  font-size: 11.5px;
  font-weight: 600;
}
.agg-primary-btn:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.agg-secondary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-xs);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11.5px;
}
.agg-secondary-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-1);
}
.agg-item-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.agg-color-bar {
  width: 4px;
  height: 26px;
  border-radius: 2px;
  flex-shrink: 0;
}
.agg-item-titles {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.agg-item-titles strong {
  font-size: 12px;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agg-item-titles small {
  font: 10px var(--mono);
  color: var(--text-3);
}
.agg-item-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-2);
}
.agg-item-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}
.agg-mini-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 4px;
  background: var(--raised);
  border: 1px solid var(--border);
  color: var(--text-2);
  font-size: 11px;
}
.agg-mini-btn:hover {
  border-color: var(--border-strong);
  color: var(--text-1);
}
.agg-mini-btn.primary {
  background: var(--accent-bg);
  border-color: rgba(56, 232, 255, 0.3);
  color: #d6f9ff;
}
.agg-mini-btn.primary:hover {
  background: var(--accent-bg-strong);
  border-color: var(--accent-border);
  color: #ffffff;
}
.agg-item-head-btn {
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.agg-item-head-btn:hover .sec-caret {
  color: var(--text-1);
}
</style>

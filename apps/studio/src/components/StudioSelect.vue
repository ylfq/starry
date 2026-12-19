<script lang="ts">
/**
 * 繁星（Starry）统一自定义下拉选择器（替代原生 `<select>`）。
 *
 * 设计要点：
 * - 严格契合深空黑曜石 + 青色微光极简风格，零 `backdrop-filter` 避免 WebGPU 预览画布模糊回读；
 * - 通过 `<Teleport>` 挂载至 `document.body` 或当前打开的原生 `<dialog open>` 顶层，既不被画布缩放/裁剪遮挡，也能正确浮于模态对话框之上；
 * - 打开期间自动挂起全局悬停提示（`suspendTooltips`）并互斥关闭其他下拉浮层，支持完整键盘导航与可选搜索筛选。
 */

/** 下拉单选项规格。 */
export interface StudioSelectOption {
  readonly value: string
  readonly label: string
  /** 可选右侧等宽徽章（如 WGSL 类型 `vec3<f32>` 或单位 `px`）。 */
  readonly badge?: string | undefined
  /** 可选次级说明文案（在下拉菜单中第二行弱化展示）。 */
  readonly description?: string | undefined
  /** 可选前置类型色点（如端口/数据类型配色）。 */
  readonly dotColor?: string | undefined
  /** 是否禁用该选项（例如连线约束下不兼容的函数重载）。 */
  readonly disabled?: boolean | undefined
}

/** 下拉分组规格。 */
export interface StudioSelectGroup {
  readonly label: string
  readonly options: readonly StudioSelectOption[]
}

let activeSelectCloser: (() => void) | null = null
let nextSelectId = 0
</script>

<script setup lang="ts">
import { suspendTooltips } from '@starry/node-canvas'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Icon from './Icon.vue'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    modelValue: string
    options?: readonly StudioSelectOption[] | undefined
    groups?: readonly StudioSelectGroup[] | undefined
    placeholder?: string
    ariaLabel?: string | undefined
    size?: 'xs' | 'sm' | 'md'
    mono?: boolean
    warning?: boolean
    disabled?: boolean
    searchable?: boolean
    searchPlaceholder?: string
    align?: 'left' | 'right'
    menuMinWidth?: number | undefined
    menuMaxWidth?: number
    showTriggerBadge?: boolean
  }>(),
  {
    placeholder: '请选择',
    size: 'sm',
    mono: false,
    warning: false,
    disabled: false,
    searchable: false,
    searchPlaceholder: '搜索选项…',
    align: 'left',
    menuMaxWidth: 340,
    showTriggerBadge: true,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  change: [value: string]
}>()

const menuId = `starry-select-menu-${++nextSelectId}`

const triggerRef = ref<HTMLButtonElement>()
const menuRef = ref<HTMLElement>()
const listRef = ref<HTMLElement>()
const searchInputRef = ref<HTMLInputElement>()

const isOpen = ref(false)
const searchQuery = ref('')
const highlightedValue = ref<string | null>(null)
const teleportTarget = ref<HTMLElement | string>('body')
const placement = ref<'bottom' | 'top'>('bottom')
const menuStyle = ref<Record<string, string>>({})
const listMaxHeight = ref('260px')

let releaseTooltipSuspend: (() => void) | null = null
let placeRaf = 0

/** 合并平铺与分组数据源为统一结构。 */
const normalizedGroups = computed<readonly StudioSelectGroup[]>(() => {
  const result: StudioSelectGroup[] = []
  if (props.options && props.options.length > 0) {
    result.push({ label: '', options: props.options })
  }
  if (props.groups && props.groups.length > 0) {
    for (const grp of props.groups) {
      if (grp.options.length > 0) result.push(grp)
    }
  }
  return result
})

const allOptions = computed<readonly StudioSelectOption[]>(() =>
  normalizedGroups.value.flatMap(grp => grp.options),
)

const selectedOption = computed<StudioSelectOption | undefined>(() =>
  allOptions.value.find(opt => opt.value === props.modelValue),
)

const filteredGroups = computed<readonly StudioSelectGroup[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q) return normalizedGroups.value
  const out: StudioSelectGroup[] = []
  for (const grp of normalizedGroups.value) {
    const groupHit = grp.label.toLowerCase().includes(q)
    const matched = groupHit
      ? grp.options
      : grp.options.filter(
          opt =>
            opt.label.toLowerCase().includes(q) ||
            (opt.badge && opt.badge.toLowerCase().includes(q)) ||
            (opt.description && opt.description.toLowerCase().includes(q)) ||
            opt.value.toLowerCase().includes(q),
        )
    if (matched.length > 0) out.push({ label: grp.label, options: matched })
  }
  return out
})

const enabledVisibleOptions = computed<readonly StudioSelectOption[]>(() =>
  filteredGroups.value.flatMap(grp => grp.options.filter(opt => !opt.disabled)),
)

const hasVisibleOptions = computed(() =>
  filteredGroups.value.some(grp => grp.options.length > 0),
)

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

function updateMenuPosition(): void {
  placeRaf = 0
  const trigger = triggerRef.value
  if (!isOpen.value || !trigger || !trigger.isConnected) {
    closeMenu(false)
    return
  }

  const rect = trigger.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const margin = 8
  const gap = 4

  if (rect.width === 0 && rect.height === 0) {
    closeMenu(false)
    return
  }

  const maxAllowedWidth = Math.max(120, Math.min(props.menuMaxWidth, vw - margin * 2))
  const minW = props.menuMinWidth ?? 0
  const width = Math.round(clamp(Math.max(rect.width, minW), 96, maxAllowedWidth))

  const spaceBelow = Math.max(0, vh - rect.bottom - margin - gap)
  const spaceAbove = Math.max(0, rect.top - margin - gap)
  const searchExtra = props.searchable ? 40 : 0
  const preferBottom = spaceBelow >= 176 + searchExtra || spaceBelow >= spaceAbove
  const resolvedPlacement: 'bottom' | 'top' = preferBottom ? 'bottom' : 'top'
  placement.value = resolvedPlacement

  const availVertical = resolvedPlacement === 'bottom' ? spaceBelow : spaceAbove
  const computedListMax = Math.max(96, Math.min(280, Math.floor(availVertical - searchExtra - 10)))
  listMaxHeight.value = `${computedListMax}px`

  const rawLeft = props.align === 'right' ? rect.right - width : rect.left
  const left = Math.round(clamp(rawLeft, margin, vw - width - margin))

  const nextStyle: Record<string, string> = {
    left: `${left}px`,
    width: `${width}px`,
  }
  if (resolvedPlacement === 'bottom') {
    nextStyle.top = `${Math.round(rect.bottom + gap)}px`
  } else {
    nextStyle.bottom = `${Math.round(vh - rect.top + gap)}px`
  }
  menuStyle.value = nextStyle
}

function schedulePosition(): void {
  if (!placeRaf) placeRaf = requestAnimationFrame(updateMenuPosition)
}

function scrollHighlightedIntoView(block: ScrollLogicalPosition = 'nearest'): void {
  const list = listRef.value
  const val = highlightedValue.value
  if (!list || val === null) return
  const target = list.querySelector<HTMLElement>('[data-highlighted="true"]')
  target?.scrollIntoView({ block })
}

function detachGlobalListeners(): void {
  window.removeEventListener('pointerdown', onWindowPointerDown, true)
  window.removeEventListener('keydown', onWindowKeydown, true)
  window.removeEventListener('resize', schedulePosition)
  window.removeEventListener('scroll', onWindowScroll, true)
  window.removeEventListener('wheel', onWindowWheel, true)
  if (placeRaf) {
    cancelAnimationFrame(placeRaf)
    placeRaf = 0
  }
}

function closeMenu(restoreFocus = false): void {
  if (!isOpen.value) return
  isOpen.value = false
  searchQuery.value = ''
  detachGlobalListeners()
  if (activeSelectCloser === closeFromCoordinator) {
    activeSelectCloser = null
  }
  if (releaseTooltipSuspend) {
    releaseTooltipSuspend()
    releaseTooltipSuspend = null
  }
  if (restoreFocus) {
    triggerRef.value?.focus()
  }
}

function closeFromCoordinator(): void {
  closeMenu(false)
}

async function openMenu(): Promise<void> {
  if (props.disabled || isOpen.value) return
  if (activeSelectCloser && activeSelectCloser !== closeFromCoordinator) {
    activeSelectCloser()
  }
  activeSelectCloser = closeFromCoordinator
  releaseTooltipSuspend = suspendTooltips()

  const trigger = triggerRef.value
  teleportTarget.value = trigger?.closest<HTMLElement>('dialog[open]') ?? document.body
  searchQuery.value = ''
  isOpen.value = true

  const currentOpt = enabledVisibleOptions.value.find(opt => opt.value === props.modelValue)
  highlightedValue.value = currentOpt?.value ?? enabledVisibleOptions.value[0]?.value ?? null
  updateMenuPosition()

  window.addEventListener('pointerdown', onWindowPointerDown, true)
  window.addEventListener('keydown', onWindowKeydown, true)
  window.addEventListener('resize', schedulePosition)
  window.addEventListener('scroll', onWindowScroll, true)
  window.addEventListener('wheel', onWindowWheel, { capture: true, passive: true })

  await nextTick()
  updateMenuPosition()
  scrollHighlightedIntoView('center')
  if (props.searchable) {
    searchInputRef.value?.focus({ preventScroll: true })
  }
}

function toggleMenu(): void {
  if (isOpen.value) closeMenu(true)
  else void openMenu()
}

function selectOption(opt: StudioSelectOption): void {
  if (opt.disabled) return
  const changed = opt.value !== props.modelValue
  closeMenu(true)
  if (changed) {
    emit('update:modelValue', opt.value)
    emit('change', opt.value)
  }
}

function moveHighlight(delta: number): void {
  const list = enabledVisibleOptions.value
  if (list.length === 0) {
    highlightedValue.value = null
    return
  }
  const idx = list.findIndex(opt => opt.value === highlightedValue.value)
  const nextIdx = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : (idx + delta + list.length) % list.length
  highlightedValue.value = list[nextIdx]!.value
  void nextTick(() => scrollHighlightedIntoView('nearest'))
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (props.disabled) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
    if (!isOpen.value) {
      event.preventDefault()
      event.stopPropagation()
      void openMenu()
    }
  }
}

function onWindowPointerDown(event: PointerEvent): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (triggerRef.value?.contains(target) || menuRef.value?.contains(target)) return
  closeMenu(false)
}

function onWindowScroll(event: Event): void {
  const target = event.target
  if (target instanceof Node && menuRef.value?.contains(target)) return
  schedulePosition()
}

function onWindowWheel(event: WheelEvent): void {
  const target = event.target
  if (target instanceof Node && menuRef.value?.contains(target)) return
  closeMenu(false)
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (!isOpen.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeMenu(true)
    return
  }
  if (event.key === 'Tab') {
    closeMenu(false)
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    moveHighlight(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    moveHighlight(-1)
    return
  }
  if (event.key === 'Home') {
    if (props.searchable && document.activeElement === searchInputRef.value) return
    event.preventDefault()
    event.stopPropagation()
    const first = enabledVisibleOptions.value[0]
    if (first) {
      highlightedValue.value = first.value
      void nextTick(() => scrollHighlightedIntoView('nearest'))
    }
    return
  }
  if (event.key === 'End') {
    if (props.searchable && document.activeElement === searchInputRef.value) return
    event.preventDefault()
    event.stopPropagation()
    const last = enabledVisibleOptions.value[enabledVisibleOptions.value.length - 1]
    if (last) {
      highlightedValue.value = last.value
      void nextTick(() => scrollHighlightedIntoView('nearest'))
    }
    return
  }
  if (event.key === 'Enter' || (event.key === ' ' && !(props.searchable && document.activeElement === searchInputRef.value))) {
    event.preventDefault()
    event.stopPropagation()
    const current = enabledVisibleOptions.value.find(opt => opt.value === highlightedValue.value)
    if (current) selectOption(current)
  }
}

watch(searchQuery, () => {
  if (!isOpen.value) return
  const list = enabledVisibleOptions.value
  if (!list.some(opt => opt.value === highlightedValue.value)) {
    highlightedValue.value = list[0]?.value ?? null
  }
})

watch(
  () => props.disabled,
  disabled => {
    if (disabled && isOpen.value) closeMenu(false)
  },
)

onBeforeUnmount(() => {
  closeMenu(false)
})
</script>

<template>
  <button
    ref="triggerRef"
    v-bind="$attrs"
    type="button"
    class="studio-select-trigger"
    :class="[`is-${size}`, { 'is-open': isOpen, 'is-mono': mono, 'is-warning': warning, 'is-placeholder': !selectedOption }]"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="isOpen"
    :aria-controls="isOpen ? menuId : undefined"
    :aria-label="ariaLabel"
    :disabled="disabled"
    @click="toggleMenu"
    @keydown="onTriggerKeydown"
  >
    <i
      v-if="selectedOption?.dotColor"
      class="studio-select-dot"
      :style="{ background: selectedOption.dotColor }"
      aria-hidden="true"
    />
    <span class="studio-select-value">
      {{ selectedOption ? selectedOption.label : placeholder }}
    </span>
    <span
      v-if="showTriggerBadge && selectedOption?.badge"
      class="studio-select-trigger-badge"
      :style="selectedOption.dotColor ? { '--opt-accent': selectedOption.dotColor } : undefined"
    >
      {{ selectedOption.badge }}
    </span>
    <Icon name="chevron" :size="size === 'xs' ? 10 : 11" class="studio-select-caret" />
  </button>

  <Teleport :to="teleportTarget">
    <div
      v-if="isOpen"
      :id="menuId"
      ref="menuRef"
      class="studio-select-menu"
      :data-placement="placement"
      :style="menuStyle"
      role="listbox"
      :aria-label="ariaLabel"
      @pointerdown.stop
      @mousedown.stop
      @click.stop
      @dblclick.stop
      @wheel.stop
    >
      <div v-if="searchable" class="studio-select-search">
        <Icon name="search" :size="12" />
        <input
          ref="searchInputRef"
          v-model="searchQuery"
          type="text"
          :placeholder="searchPlaceholder"
          aria-label="筛选下拉选项"
          spellcheck="false"
          autocomplete="off"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="studio-select-search-clear"
          aria-label="清空筛选"
          @click="searchQuery = ''"
        >
          <Icon name="close" :size="11" />
        </button>
      </div>

      <div ref="listRef" class="studio-select-list" :style="{ maxHeight: listMaxHeight }">
        <template v-if="hasVisibleOptions">
          <div
            v-for="(grp, gIdx) in filteredGroups"
            :key="grp.label || `grp-${gIdx}`"
            class="studio-select-group"
            :class="{ 'has-divider': gIdx > 0 }"
          >
            <div v-if="grp.label" class="studio-select-group-label">{{ grp.label }}</div>
            <button
              v-for="opt in grp.options"
              :key="opt.value"
              type="button"
              role="option"
              class="studio-select-option"
              :class="{
                'is-selected': opt.value === modelValue,
                'is-highlighted': opt.value === highlightedValue && !opt.disabled,
                'is-disabled': opt.disabled,
                'is-mono': mono,
              }"
              :aria-selected="opt.value === modelValue"
              :aria-disabled="opt.disabled || undefined"
              :disabled="opt.disabled"
              :data-highlighted="opt.value === highlightedValue && !opt.disabled ? 'true' : undefined"
              @pointermove="!opt.disabled && (highlightedValue = opt.value)"
              @click="selectOption(opt)"
            >
              <span class="studio-select-opt-main">
                <i
                  v-if="opt.dotColor"
                  class="studio-select-dot"
                  :style="{ background: opt.dotColor }"
                  aria-hidden="true"
                />
                <span class="studio-select-opt-label">{{ opt.label }}</span>
                <span
                  v-if="opt.badge"
                  class="studio-select-opt-badge"
                  :style="opt.dotColor ? { '--opt-accent': opt.dotColor } : undefined"
                >
                  {{ opt.badge }}
                </span>
                <Icon
                  v-if="opt.value === modelValue"
                  name="check"
                  :size="11.5"
                  class="studio-select-opt-check"
                />
              </span>
              <span v-if="opt.description" class="studio-select-opt-desc">{{ opt.description }}</span>
            </button>
          </div>
        </template>
        <div v-else class="studio-select-empty">没有匹配的选项</div>
      </div>
    </div>
  </Teleport>
</template>

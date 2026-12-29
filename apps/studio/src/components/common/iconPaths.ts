/**
 * 统一内联 SVG 线性图标的 24×24 矢量路径注册表。
 * 涵盖全部节点类型图标与工作室 UI 交互图标，未命中名称时由 `Icon.vue` 回退至 `nodes`。
 */

const splitPath =
  '<path d="M5.5 12H19M9 12c3.5 0 2.5-7 6.5-7H19M9 12c3.5 0 2.5 7 6.5 7H19"/><rect x="2.5" y="10.5" width="3" height="3" rx=".6"/><g fill="currentColor" stroke="none"><circle cx="20" cy="5" r="1.8"/><circle cx="20" cy="12" r="1.8"/><circle cx="20" cy="19" r="1.8"/></g>'

/** 按图标名称索引的 SVG 内部路径表。 */
export const ICON_PATHS: Readonly<Record<string, string>> = {
  // 节点类型与运算符号
  split: splitPath,
  combine: '<g transform="translate(24 0) scale(-1 1)">' + splitPath + '</g>',
  math: '<path d="M16 4c-2-2-5-1-6 4L8 18c-.5 2.5-2 3-4 2M6 10h8m1 3 5 7m0-7-5 7"/>',
  time: '<circle cx="12" cy="12" r="8.6"/><path d="M12 6v6l4 2"/>',
  value: '<path d="m8 3-2 18m11-18-2 18M3 9h18M2 15h18"/>',
  add: '<path d="M12 4v16M4 12h16"/>',
  subtract: '<path d="M4 12h16"/>',
  product: '<path d="m6 6 12 12M18 6 6 18"/>',
  divide:
    '<path d="M4 12h16"/><g fill="currentColor" stroke="none"><circle cx="12" cy="6" r="1.6"/><circle cx="12" cy="18" r="1.6"/></g>',
  sin: '<path d="M2 12c4-12 6-12 10 0s6 12 10 0"/>',
  cos: '<path d="M2 5c6 0 5 14 10 14s5-14 10-14"/>',
  abs: '<path d="M3 5v14M7 6l5 12 5-12m4-1v14"/>',
  fract: '<path d="m2 17 6-11v12l7-12v12l7-12"/>',
  min: '<path d="m4 7 8 9 8-9M5 20h14"/>',
  max: '<path d="m4 17 8-9 8 9M5 4h14"/>',
  uv: '<path d="M4 4v16h16M8 4v12h12M4 9h16M13 4v16"/>',
  transformMatrix: '<path d="M6 4H4v16h2M18 4h2v16h-2M8 9h2m4 0h2M8 15h2m4 0h2M12 7v10"/>',
  transform:
    '<path d="M12 3v18M3 12h18m-9-9 3 3m-3-3-3 3m12 6-3-3m3 3-3 3M6 9l-3 3 3 3m3 3 3 3 3-3"/>',
  valueNoise: '<path d="M2 13h3l2-7 4 13 3-15 3 12 2-5h3"/>',
  perlinNoise:
    '<path d="M3 8c4-4 7 4 11 0s4-3 7 0M3 14c3 4 7-4 11 0s4 3 7 0"/><circle cx="7" cy="11" r="1.2" fill="currentColor" stroke="none"/><circle cx="17" cy="11" r="1.2" fill="currentColor" stroke="none"/>',
  simplexNoise: '<path d="m12 3 9 16H3zM7.5 11h9M12 19 7.5 11M12 19l4.5-8"/>',
  voronoiNoise: '<path d="m3 5 5-2 5 5-2 5-6 2-3-4zM13 8l6-4 3 5-2 6-6 2-3-4M5 15l2 5 6 1 1-4M20 15l2 5"/>',
  whiteNoise:
    '<g fill="currentColor" stroke="none"><rect x="4" y="4" width="3" height="3" rx=".5"/><rect x="11" y="4" width="3" height="3" rx=".5"/><rect x="17" y="6" width="3" height="3" rx=".5"/><rect x="7" y="9" width="3" height="3" rx=".5"/><rect x="14" y="10" width="3" height="3" rx=".5"/><rect x="4" y="14" width="3" height="3" rx=".5"/><rect x="10" y="15" width="3" height="3" rx=".5"/><rect x="17" y="14" width="3" height="3" rx=".5"/><rect x="6" y="18" width="2.5" height="2.5" rx=".5"/><rect x="14" y="18" width="2.5" height="2.5" rx=".5"/></g>',
  ramp: '<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M6 9v6m3-7v8m3-8v8m3-8v8m3-8v8" stroke-dasharray="1 2"/>',
  mix: '<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>',
  multiply: '<path d="m6 6 12 12M18 6 6 18"/>',
  materialOutput:
    '<rect x="3.2" y="3.2" width="17.6" height="17.6" rx="3"/><circle cx="12" cy="12" r="5.2"/><circle cx="10.2" cy="10.2" r="1.4" fill="currentColor" stroke="none"/>',
  aggregate:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M8.5 9.5h7M8.5 14.5h7M12 7v10"/><circle cx="3.5" cy="12" r="1.8" fill="currentColor" stroke="none"/><circle cx="20.5" cy="12" r="1.8" fill="currentColor" stroke="none"/>',
  aggregateInput:
    '<rect x="3" y="4.5" width="12.5" height="15" rx="2.5"/><path d="M13 12h8m-3-3 3 3-3 3"/><circle cx="8.5" cy="12" r="1.8" fill="currentColor" stroke="none"/>',
  aggregateOutput:
    '<rect x="8.5" y="4.5" width="12.5" height="15" rx="2.5"/><path d="M3 12h8m-3-3 3 3-3 3"/><circle cx="15.5" cy="12" r="1.8" fill="currentColor" stroke="none"/>',
  mrtOutput:
    '<rect x="3" y="3" width="7.5" height="7.5" rx="1.4"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.4"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.4"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.4"/><circle cx="6.75" cy="6.75" r="1.7" fill="currentColor" stroke="none"/>',
  vertexOutput:
    '<path d="m12 3 8 5-8 5-8-5zm-8 9 8 5 8-5"/><circle cx="12" cy="3" r="1.6" fill="currentColor" stroke="none"/><circle cx="20" cy="8" r="1.6" fill="currentColor" stroke="none"/><circle cx="4" cy="8" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="13" r="1.6" fill="currentColor" stroke="none"/>',
  uniform:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M8.5 9v3.5a3.5 3.5 0 0 0 7 0V9"/>',
  attribute:
    '<path d="m12 3 8.5 5v8L12 21l-8.5-5V8z"/><circle cx="12" cy="3" r="1.7" fill="currentColor" stroke="none"/><circle cx="20.5" cy="8" r="1.7" fill="currentColor" stroke="none"/><circle cx="3.5" cy="8" r="1.7" fill="currentColor" stroke="none"/><path d="M12 12v9M3.5 8 12 12l8.5-4"/>',
  vertexIndex:
    '<circle cx="6.5" cy="7" r="2.2"/><circle cx="17.5" cy="7" r="2.2"/><circle cx="12" cy="17.5" r="2.2"/><path d="M8.5 8.1 15.5 7M7.7 9l3.1 6.5M16.3 9l-3.1 6.5"/>',
  tangent:
    '<path d="M4 18a9 9 0 0 1 16 0"/><path d="M4 11h16m0 0-3-3m3 3-3 3"/><circle cx="12" cy="11" r="2" fill="currentColor" stroke="none"/>',
  varying:
    '<circle cx="5.5" cy="12" r="2.5"/><rect x="16" y="9.5" width="5" height="5" rx="1"/><path d="M8 12h8m-3-3 3 3-3 3" stroke-dasharray="2 1.5"/>',
  cameraInfo:
    '<rect x="2.5" y="7" width="13" height="10" rx="2"/><path d="m15.5 10.5 6-3v9l-6-3z"/><circle cx="9" cy="12" r="2.3"/>',
  viewportInfo:
    '<rect x="3" y="4.5" width="18" height="15" rx="2.2"/><path d="M6.5 9V7.5H8m8 0h1.5V9m0 6v1.5H16m-8 0H6.5V15"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  modelInfo:
    '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/>',
  geometry:
    '<path d="m12 2.8 8.2 4.7v9L12 21.2l-8.2-4.7v-9z"/><path d="M12 2.8v18.4M3.8 7.5 12 12l8.2-4.5M3.8 16.5 12 12l8.2 4.5"/>',
  spaceTransform:
    '<path d="m7 4 4.5 2.6v5.2L7 14.4 2.5 11.8V6.6z"/><circle cx="17.5" cy="16" r="4"/><path d="M12 9h5.5v3m-2.2-1.8 2.2 1.8 2.2-1.8"/>',
  clipSpace:
    '<path d="m4 7 4-3h8l4 3-2.5 13h-11z"/><path d="M8 4l1.5 16M16 4l-1.5 16M5.2 13h13.6"/>',
  tangentSpace:
    '<path d="M5 19V7m0 0-2.5 2.5M5 7l2.5 2.5M5 19h12m0 0-2.5-2.5M17 19l-2.5 2.5M5 19l7-7m0 0h-3m3 0v3"/>',
  basicMaterial: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4" stroke-dasharray="2 2"/>',
  lambertMaterial:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M6.2 8.5H12M5 12h7M6.2 15.5H12"/>',
  phongMaterial:
    '<circle cx="12" cy="12" r="8.5"/><path d="m9.2 6.2.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" fill="currentColor" stroke="none"/>',
  toonMaterial:
    '<circle cx="12" cy="12" r="8.5"/><path d="M9.6 4c-2.4 5-2.4 11 0 16M14.6 4c-1.8 5-1.8 11 0 16"/>',
  standardMaterial:
    '<circle cx="12" cy="12" r="8.8"/><path d="M8.5 7.5a5 5 0 0 1 6.5 1.5M6.2 14.5c3.5 1.6 8.2.8 11.8-2.2"/><circle cx="9.2" cy="9.2" r="1.4" fill="currentColor" stroke="none"/>',
  physicalMaterial:
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5.5" stroke-dasharray="2.4 2"/><path d="M8.2 7.6a5 5 0 0 1 6.8 1"/><circle cx="9.2" cy="9.2" r="1.3" fill="currentColor" stroke="none"/>',
  position: '<path d="M12 3v9m0 0 7.5 4.5M12 12 4.5 16.5"/><circle cx="12" cy="12" r="2.2"/>',
  normal: '<path d="M4 19h16M12 19V5m0 0-4 4m4-4 4 4"/>',
  fresnel:
    '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18" stroke-width="2.6"/><circle cx="12" cy="12" r="4.5" stroke-dasharray="2 2"/>',
  frontFacing: '<path d="M5 6h9v12H5z"/><path d="M14 9h5v9h-5" stroke-dasharray="2 2"/><path d="m8 12 3-2v4z"/>',
  vertexColor:
    '<circle cx="12" cy="7.5" r="4"/><circle cx="8.5" cy="14.5" r="4"/><circle cx="15.5" cy="14.5" r="4"/>',
  mapRange: '<path d="M4 7h6m4 0h6M4 17h3m4 0h9M10 7l-3 10m7-10-3 10"/>',
  hsv: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v8.5l6 6M12 12 5 15.5"/>',
  heightToNormal: '<path d="M3 18c3 0 4-7 9-7s6 7 9 7M12 11V4m0 0-2.5 2.5M12 4l2.5 2.5"/>',
  normalBlend: '<path d="M6 18V8m0 0-2.5 2.5M6 8l2.5 2.5M18 18v-8m0 0-2.5 2.5M18 10l2.5 2.5M4 18h16"/>',
  parallaxUV: '<path d="m4 9 8-4 8 4-8 4z"/><path d="m4 14 8 4 8-4M12 13v5"/>',
  triplanarCoord: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5"/>',
  triplanarBlend: '<circle cx="12" cy="7" r="3.5"/><circle cx="7.5" cy="15.5" r="3.5"/><circle cx="16.5" cy="15.5" r="3.5"/><path d="M12 10.5v2.5m-2.2 1 2.2-1 2.2 1"/>',
  imageTexture: '<rect x="3" y="3" width="18" height="18" rx="2.2"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="m3.5 17 5-5 3.5 3.5 4-5.5 4.5 7"/>',
  // 预览与动画播放控制
  crystal:
    '<path d="m12 2 6.5 4.6v10.8L12 22l-6.5-4.6V6.6z"/><path d="M12 2 9.2 7.2v9.6L12 22m0-20 2.8 5.2v9.6L12 22M5.5 6.6l3.7.6h5.6l3.7-.6M5.5 17.4l3.7-.6h5.6l3.7.6"/>',
  box: '<path d="m12 2.5 8.5 4.8v9.4L12 21.5l-8.5-4.8V7.3zM3.8 7.5 12 12l8.2-4.5M12 12v9.3"/>',
  torus: '<ellipse cx="12" cy="12" rx="9" ry="5.6"/><ellipse cx="12" cy="12" rx="3.8" ry="2.1"/>',
  cloth: '<path d="M3 7c4-2 6 2 9 0s5-2 9 0v10c-4-2-6 2-9 0s-5-2-9 0z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M4.9 4.9l1.8 1.8m10.6 10.6 1.8 1.8M2 12h2.5M19.5 12H22M4.9 19.1l1.8-1.8m10.6-10.6 1.8-1.8"/>',
  layers: '<path d="m12 3 9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-2-12-4 14"/>',
  play: '<path d="m7 4 13 8-13 8z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M8 5v14m8-14v14" stroke-width="3.3"/>',
  rewind: '<path d="M5 5v14m13-14L8 12l10 7z"/>',
  repeat:
    '<path d="m17 2 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  plane: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 15 15 4"/>',
  sphere:
    '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4.5" ry="9" transform="rotate(-35 12 12)"/><path d="M4 15c5 1 12-3 16-6"/>',
  expand: '<path d="M14 3h7v7m0-7-8 8M10 21H3v-7m0 7 8-8"/>',
  // 工作室界面与导航图标
  nodes:
    '<rect x="2.5" y="8.5" width="6" height="6" rx="1.3"/><rect x="16" y="2.5" width="5.5" height="5.5" rx="1.2"/><rect x="16" y="16" width="5.5" height="5.5" rx="1.2"/><path d="M8.5 11.5h2q2 0 2-2V7q0-2 2-2H16M12.5 10v7q0 2 2 2H16"/>',
  library: '<rect x="3" y="4" width="4" height="16" rx="1"/><rect x="9.5" y="4" width="4" height="16" rx="1"/><path d="m16 6 3-1 3 14-3 1z"/>',
  folder:
    '<path d="M3 7V5.5A1.5 1.5 0 0 1 4.5 4H10l2 3h7.5A1.5 1.5 0 0 1 21 8.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
  search: '<circle cx="10" cy="10" r="6.6"/><path d="m15 15 5 5"/>',
  sliders:
    '<path d="M3 6h5m5 0h8M3 12h11m5 0h2M3 18h2m5 0h11"/><circle cx="10" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="7" cy="18" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  undo: '<path d="M8 4 3 9l5 5M4 9h10a6 6 0 0 1 0 12"/>',
  redo: '<path d="m16 4 5 5-5 5m4-5H10a6 6 0 0 0 0 12"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  constellation:
    '<path d="m5 15 4-8 6 9 4-6"/><g fill="currentColor" stroke="none"><circle cx="5" cy="15" r="2"/><circle cx="9" cy="7" r="2.2"/><circle cx="15" cy="16" r="2"/><path d="m19 4 1.1 3.9L24 9l-3.9 1.1L19 14l-1.1-3.9L14 9l3.9-1.1z"/></g>',
  sparkles:
    '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 3v3m-1.5-1.5h3M5 17v4m-2-2h4"/>',
  'arrow-up-right': '<path d="M7 17 17 7M9 7h8v8"/>',
  export: '<path d="M12 15V3m-4 4 4-4 4 4M4 14v5a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-5"/>',
  keyboard:
    '<rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M5 9h1m2 0h1m2 0h1m2 0h1m2 0h1M5 12h1m2 0h1m2 0h1m2 0h1m2 0h1M8 15h8"/>',
  reset: '<path d="M3.5 10A8.5 8.5 0 1 1 5 17m-1.5-7V4m0 6h6"/>',
  activity: '<path d="M2 12h5l2-6 5 12 2-6h6"/>',
  link: '<path d="m10 14 4-4m-5 1 3-3m-5 4-2 2a3.5 3.5 0 0 0 5 5l3-3m-2-8 3-3a3.5 3.5 0 0 1 5 5l-2 2"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 3v8m4-8v8"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m4 17 5-5 3 3 4-6 5 8"/>',
  json: '<path d="M9 3H7c-2 0-2 2-2 3v3c0 2-1 3-3 3 2 0 3 1 3 3v3c0 2 0 3 2 3h2m6-18h2c2 0 2 2 2 3v3c0 2 1 3 3 3-2 0-3 1-3 3v3c0 2 0 3-2 3h-2"/>',
  'panel-left': '<rect x="3" y="4" width="18" height="16" rx="2.2"/><path d="M9 4v16"/>',
  'panel-right': '<rect x="3" y="4" width="18" height="16" rx="2.2"/><path d="M15 4v16"/>',
  fold: '<path d="m7 15 5-5 5 5M7 9l5 5 5-5"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/>',
  io: '<circle cx="6" cy="12" r="2.6"/><path d="M8.6 12H19m-3.6-3.6L19 12l-3.6 3.6"/><path d="M12.5 5.5h5A2.5 2.5 0 0 1 20 8M12.5 18.5h5a2.5 2.5 0 0 0 2.5-2.5"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M5.5 15.5H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8.5a2 2 0 0 1 2 2v.5"/>',
  bookmark: '<path d="M6 3.5h12a1 1 0 0 1 1 1v16l-7-4.5-7 4.5v-16a1 1 0 0 1 1-1z"/>',
  edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3zM13.5 6.5l4 4"/>',
  'arrow-left': '<path d="M19 12H5m6-6-6 6 6 6"/>',
  'arrow-up': '<path d="M12 18V6m-5 5 5-5 5 5"/>',
  'arrow-down': '<path d="M12 6v12m-5-5 5 5 5-5"/>',
  import: '<path d="M12 3v12m-4-4 4 4 4-4M4 14v5a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-5"/>',
  mcp: '<circle cx="5.5" cy="12" r="2.5"/><circle cx="18.5" cy="6.5" r="2.2"/><circle cx="18.5" cy="17.5" r="2.2"/><path d="M8 11.2 16.4 7.4M8 12.8l8.4 3.8M18.5 8.7v6.6"/>',
  reroute: '<path d="M3 12h5.5M15.5 12H21"/><circle cx="12" cy="12" r="3.5"/>',
  frame: '<rect x="3" y="4" width="18" height="16" rx="2.5" stroke-dasharray="3.2 2"/><path d="M3 9h18M7 6.5h5"/>',
  scene: '<path d="m12 3 8.5 4.8v8.4L12 21l-8.5-4.8V7.8z"/><path d="M3.5 7.8 12 12.5l8.5-4.7M12 12.5V21"/>',
  projects: '<rect x="3" y="4" width="7.5" height="7" rx="1.5"/><rect x="13.5" y="4" width="7.5" height="7" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="6.5" rx="1.5"/>',
  warning: '<path d="m12 3.5 9 16H3zM12 10v4"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  'eye-off': '<path d="M3 3l18 18M10.6 6.2A9.8 9.8 0 0 1 12 6c6 0 9.5 6 9.5 6a16.8 16.8 0 0 1-3.3 4.1M6.3 7.7A16.5 16.5 0 0 0 2.5 12s3.5 6 9.5 6a9.6 9.6 0 0 0 4.3-1"/>',
  upload: '<path d="M12 15V4m-4 4 4-4 4 4M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4"/>',
}

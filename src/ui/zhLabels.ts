// SPDX-License-Identifier: AGPL-3.0-only
// UI-layer Traditional Chinese (Taiwan engineering terminology) translation
// helpers for labels and dynamic strings originating from src/core/.

import type { SigmaPreset } from '../core/types'

const ELEMENT_NOUN_ZH: Record<string, string> = {
  plane: '平面',
  cylinder: '圓柱',
  cone: '圓錐',
  sphere: '球體',
  circle: '圓',
  line: '直線',
  point: '點',
  slot: '腰形孔',
  torus: '圓環面',
}

export function zhElementNoun(noun: string): string {
  return ELEMENT_NOUN_ZH[noun.toLowerCase()] ?? noun
}

export function zhElementLabel(label: string): string {
  return ELEMENT_NOUN_ZH[label.toLowerCase()] ?? label
}

const METHOD_LABEL_ZH: Record<string, string> = {
  'Fit to scan': '從掃描件擬合',
  'Picked on scan': '掃描件點選',
  'Click on scan': '點擊掃描件',
  'Centre of a feature': '特徵中心',
  'Center of a feature': '特徵中心',
  'Three-plane intersection': '三平面交點',
  'Line-line intersection': '兩直線交點',
  'Line-plane intersection': '線面交點',
  'Projected onto a plane': '投影至平面',
  'Project onto a plane': '投影至平面',
  'Midpoint': '中點',
  'Mid-point': '中點',
  'Mid-plane': '中分面',
  'Midplane': '中分面',
  'Offset plane': '偏移平面',
  'Symmetry plane': '對稱平面',
  'Through three points': '三點定面',
  'Three points': '三點定面',
  'Plane-plane intersection': '兩平面交線',
  'Two points': '兩點連線',
  'Axis of a feature': '特徵軸線',
  'Normal to a plane': '平面法線',
  'Best-fit': '最佳擬合',
}

export function zhMethodLabel(label: string): string {
  return METHOD_LABEL_ZH[label] ?? label
}

const METHOD_HINT_ZH: Record<string, string> = {
  'Click on the scan to fit a plane.': '點擊掃描件表面以擬合平面。',
  'Click on the scan to fit a cylinder.': '點擊掃描件表面以擬合圓柱。',
  'Click on the scan to fit a cone.': '點擊掃描件表面以擬合圓錐。',
  'Click on the scan to fit a sphere.': '點擊掃描件表面以擬合球體。',
  'Click on the scan to fit a circle.': '點擊掃描件表面以擬合圓。',
  'Click on the scan to place a point.': '點擊掃描件表面以放置點。',
  'Click points on the scan.': '請在掃描件上點擊取點。',
}

export function zhMethodHint(hint: string): string {
  if (METHOD_HINT_ZH[hint]) return METHOD_HINT_ZH[hint]
  // Fallback for common construction hints
  return hint
    .replace(/^Click on the scan to fit a (\w+)\.?$/i, (_, k) => `點擊掃描件表面以擬合${zhElementNoun(k)}。`)
    .replace(/^Click on the scan to place a (\w+)\.?$/i, (_, k) => `點擊掃描件表面以放置${zhElementNoun(k)}。`)
    .replace(/^Choose /i, '請選擇')
    .replace(/^Pick /i, '請選取')
}

export function zhSlotLabel(label: string): string {
  return label
    .replace(/^Plane(\s+\d+)?$/i, (_, n) => `平面${n ?? ''}`)
    .replace(/^Line(\s+\d+)?$/i, (_, n) => `直線${n ?? ''}`)
    .replace(/^Point(\s+\d+)?$/i, (_, n) => `點${n ?? ''}`)
    .replace(/^Circle(\s+\d+)?$/i, (_, n) => `圓${n ?? ''}`)
    .replace(/^Cylinder(\s+\d+)?$/i, (_, n) => `圓柱${n ?? ''}`)
    .replace(/^Feature(\s+\d+)?$/i, (_, n) => `特徵${n ?? ''}`)
    .replace(/^Axis(\s+\d+)?$/i, (_, n) => `軸線${n ?? ''}`)
    .replace(/^Reference(\s+\d+)?$/i, (_, n) => `基準${n ?? ''}`)
    .replace(/^Target plane$/i, '目標平面')
    .replace(/^First plane$/i, '第一平面')
    .replace(/^Second plane$/i, '第二平面')
    .replace(/^Third plane$/i, '第三平面')
    .replace(/^First line$/i, '第一直線')
    .replace(/^Second line$/i, '第二直線')
    .replace(/^First point$/i, '第一點')
    .replace(/^Second point$/i, '第二點')
}

export function zhParamLabel(label: string): string {
  return label
    .replace(/^Offset$/i, '偏移距離')
    .replace(/^Distance$/i, '距離')
    .replace(/^Angle$/i, '角度')
    .replace(/^Radius$/i, '半徑')
    .replace(/^Diameter$/i, '直徑')
}

export const SIGMA_LABELS_ZH: Record<SigmaPreset, string> = {
  3: '±3σ（99.7%）',
  2: '±2σ（95%）',
  1: '±1σ（68%）',
  0: '全部點',
}

export function zhWorldPlaneName(name: string): string {
  return name.replace(/\b(XY|YZ|XZ)\s+plane\b/i, '$1 平面')
}

/** Translate dynamic fit detail strings from core/summary.ts (e.g.
 *  "12.3 mm patch · flatness 0.04 mm · 1,234 of 1,300 points"). */
export function zhFitDetail(detail: string): string {
  if (!detail) return detail
  return detail
    .replace(/(\S+\s+(?:mm|in))\s+patch\b/g, '$1 區域')
    .replace(/(\S+\s+(?:mm|in))\s+long\b/g, '長 $1')
    .replace(/\bflatness\b/g, '平面度')
    .replace(/\broundness\b/g, '圓度')
    .replace(/\bsphericity\b/g, '球度')
    .replace(/\bstraightness\b/g, '真直度')
    .replace(/\bcircularity\b/g, '真圓度')
    .replace(/\bconicity\b/g, '圓錐度')
    .replace(/\bcylindricity\b/g, '圓柱度')
    .replace(/\bhalf-angle\b/g, '半錐角')
    .replace(/\bapex\b/g, '頂點')
    .replace(/\b([\d,]+)\s+of\s+([\d,]+)\s+points?\b/g, '採用 $1 / $2 點')
    .replace(/\b([\d,]+)\s+points?\b/g, '$1 點')
    .replace(/\bRMS\b/g, '均方根誤差')
}

/** Translate dynamic shadow readout strings from core/section/shadow.ts. */
export function zhShadowText(text: string): string {
  if (!text) return text
  return text
    .replace(/\b(\d+)\s+loops?\b/g, '$1 條閉合輪廓')
    .replace(/\b(\d+)\s+lines?\b/g, '$1 條直線')
    .replace(/\b(\d+)\s+arcs?\b/g, '$1 段圓弧')
    .replace(/\barea\b/gi, '面積')
    .replace(/\bplay\b/gi, '外擴裕度')
    .replace(/\btol\b/gi, '公差')
}

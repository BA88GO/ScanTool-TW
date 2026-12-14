// SPDX-License-Identifier: AGPL-3.0-only
// 將步驟 3「2D 剖面細修畫布（SectionEditorModal）」套用後的 2D 直線、圓弧與歸整圓孔
// 即時反算回 3D 世界座標，並以獨立 Three.js 預覽疊層同步渲染至 3D 主畫面。

import { useEffect, useRef, type RefObject } from 'react'
import * as THREE from 'three'
import type { Section } from '../state/sectionModel'
import { useStore } from '../state/store'
import type { SceneManager } from '../viewer/SceneManager'
import type { SceneLayer, SceneLayerHost } from '../viewer/sceneLayers'
import type { ViewTheme } from '../viewer/viewThemes'
import { arcSweep, type Section2DData } from './sectionGeometry'
import { useWizardSections } from './wizardSectionStore'

const LIGHT_LINE_COLOR = 0x16a34a // 高對比鮮綠（淺色主題）
const DARK_LINE_COLOR = 0x22c55e // 高對比亮綠（深色主題）
const CIRCLE_SEGMENTS = 64

/** 依據剖面原始平面座標系，將 2D 細修座標 (u, v) 反算回 3D 世界座標 */
function map2DTo3D(sec: Section, u: number, v: number, out: number[]): void {
  const [nx, ny, nz] = sec.frame.normal
  const { origin, basisU, basisV } = sec.frame
  if (Math.abs(nz) > 0.99) {
    out.push(u, v, origin[2])
    return
  }
  if (Math.abs(nx) > 0.99) {
    out.push(origin[0], u, v)
    return
  }
  if (Math.abs(ny) > 0.99) {
    out.push(u, origin[1], v)
    return
  }
  out.push(
    origin[0] + u * basisU[0] + v * basisV[0],
    origin[1] + u * basisU[1] + v * basisV[1],
    origin[2] + u * basisU[2] + v * basisV[2],
  )
}

/** 將單一已細修剖面的 2D 實體清單轉為 THREE.LineSegments 頂點陣列（每 6 個數字代表 1 條 3D 線段） */
function buildSectionLinePositions(sec: Section, data: Section2DData): Float32Array {
  const coords: number[] = []
  for (const ent of data.entities) {
    if (ent.kind === 'line') {
      map2DTo3D(sec, ent.x1, ent.y1, coords)
      map2DTo3D(sec, ent.x2, ent.y2, coords)
    } else if (ent.kind === 'circle') {
      const step = (Math.PI * 2) / CIRCLE_SEGMENTS
      for (let i = 0; i < CIRCLE_SEGMENTS; i++) {
        const a0 = i * step
        const a1 = (i + 1) * step
        map2DTo3D(sec, ent.cx + ent.r * Math.cos(a0), ent.cy + ent.r * Math.sin(a0), coords)
        map2DTo3D(sec, ent.cx + ent.r * Math.cos(a1), ent.cy + ent.r * Math.sin(a1), coords)
      }
    } else {
      const sweep = arcSweep(ent)
      const segs = Math.max(8, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * CIRCLE_SEGMENTS))
      const step = sweep / segs
      for (let i = 0; i < segs; i++) {
        const a0 = ent.startAngle + i * step
        const a1 = ent.startAngle + (i + 1) * step
        map2DTo3D(sec, ent.cx + ent.r * Math.cos(a0), ent.cy + ent.r * Math.sin(a0), coords)
        map2DTo3D(sec, ent.cx + ent.r * Math.cos(a1), ent.cy + ent.r * Math.sin(a1), coords)
      }
    }
  }
  return new Float32Array(coords)
}

class EditedSectionOverlayLayer implements SceneLayer {
  readonly id = 'wizard-edited-sections'
  readonly order = 4

  private readonly host: SceneLayerHost
  private readonly group = new THREE.Group()
  private readonly material: THREE.LineBasicMaterial
  private meshes: THREE.LineSegments[] = []

  constructor(host: SceneLayerHost) {
    this.host = host
    this.group.name = 'wizard-edited-sections'
    this.material = new THREE.LineBasicMaterial({
      color: LIGHT_LINE_COLOR,
      depthTest: true,
      depthWrite: false,
      transparent: true,
      opacity: 0.96,
    })
    this.host.scene.add(this.group)
  }

  private clearMeshes(): void {
    for (const m of this.meshes) {
      this.group.remove(m)
      m.geometry.dispose()
    }
    this.meshes = []
  }

  syncSections(
    sections: readonly Section[],
    editedById: Record<number, Section2DData>,
    hiddenEditedIds: Record<number, true>,
  ): void {
    this.clearMeshes()

    for (const sec of sections) {
      const saved = editedById[sec.id]
      if (!saved || !saved.edited) continue
      if (saved.sourceCutKey !== (sec.cutKey ?? '')) continue
      if (hiddenEditedIds[sec.id]) continue
      if (saved.entities.length === 0) continue

      const positions = buildSectionLinePositions(sec, saved)
      if (positions.length === 0) continue

      const geom = new THREE.BufferGeometry()
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      const lineSegs = new THREE.LineSegments(geom, this.material)
      lineSegs.renderOrder = 5
      lineSegs.frustumCulled = false
      this.group.add(lineSegs)
      this.meshes.push(lineSegs)
    }

    this.host.invalidate()
  }

  themeChanged = (theme: ViewTheme): void => {
    const c = new THREE.Color(theme.stage)
    const dark = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.45
    this.material.color.setHex(dark ? DARK_LINE_COLOR : LIGHT_LINE_COLOR)
    this.host.invalidate()
  }

  dispose = (): void => {
    this.clearMeshes()
    this.host.scene.remove(this.group)
    this.material.dispose()
    this.host.invalidate()
  }
}

export function EditedSectionOverlaySync({
  sceneRef,
}: {
  sceneRef: RefObject<SceneManager | null>
}) {
  const layerRef = useRef<EditedSectionOverlayLayer | null>(null)

  const sections = useStore((s) => s.sections)
  const editedById = useWizardSections((s) => s.editedById)
  const hiddenEditedIds = useWizardSections((s) => s.hiddenEditedIds)

  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return
    const layer = new EditedSectionOverlayLayer(scene.layerHost())
    layerRef.current = layer
    const detach = scene.addLayer(layer)
    return () => {
      detach()
      layerRef.current = null
    }
  }, [sceneRef])

  useEffect(() => {
    layerRef.current?.syncSections(sections, editedById, hiddenEditedIds)
  }, [sections, editedById, hiddenEditedIds])

  return null
}

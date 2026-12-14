// SPDX-License-Identifier: AGPL-3.0-only
// 步驟 3「陣列批次剖面」折疊元件：
// 沿目前所選軸向（Z / X / Y）依固定間距或等分刀數批次建立多層 2D 剖面，
// 自動略過 0 線段空切層與 0.05 mm 內重複位置，並於每刀之間讓出主執行緒避免畫面凍結。

import { useEffect, useMemo, useState } from 'react'
import { useLength } from '../app/useUnits'
import { t as tStatic, useT } from '../i18n'
import { useFieldUnits } from '../ui/NumberField'
import { runCommand } from '../commands/registry'
import { useStore } from '../state/store'
import { rawSectionSegmentCount, sectionAxisInfo, type SectionAxis } from './sectionGeometry'

const MAX_BATCH_LAYERS = 30
const MIN_STEP_MM = 0.5
const DUP_TOLERANCE_MM = 0.05

const AXIS_ACROSS: Record<SectionAxis, 'XY' | 'YZ' | 'XZ'> = {
  Z: 'XY',
  X: 'YZ',
  Y: 'XZ',
}

type BatchMode = 'step' | 'count'

export interface BatchSliceFeedback {
  kind: 'ok' | 'err'
  text: string
}

export interface BatchSlicePanelProps {
  axis: SectionAxis
  axisRange: { min: number; max: number }
  hasScan: boolean
  disabled: boolean
  onDeleteSection: (id: number) => void
  onCloseOpenEditors: () => void
  uniqueSectionName: (base: string) => string
  onBusyChange: (busy: boolean) => void
  onFeedback: (fb: BatchSliceFeedback | null) => void
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve())
    } else {
      setTimeout(resolve, 0)
    }
  })
}

function defaultInsetRange(min: number, max: number): { start: number; end: number } {
  const span = max - min
  if (span <= 0) return { start: round3(min), end: round3(max) }
  const pad = span * 0.05
  return { start: round3(min + pad), end: round3(max - pad) }
}

export function BatchSlicePanel({
  axis,
  axisRange,
  hasScan,
  disabled,
  onDeleteSection,
  onCloseOpenEditors,
  uniqueSectionName,
  onBusyChange,
  onFeedback,
}: BatchSlicePanelProps) {
  const { lang, t } = useT()
  const len = useLength()
  const fieldU = useFieldUnits('length', undefined)

  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<BatchMode>('step')
  const [startMm, setStartMm] = useState<number>(() => defaultInsetRange(axisRange.min, axisRange.max).start)
  const [endMm, setEndMm] = useState<number>(() => defaultInsetRange(axisRange.min, axisRange.max).end)
  const [stepMm, setStepMm] = useState<number>(10)
  const [layerCount, setLayerCount] = useState<number>(5)
  const [progress, setProgress] = useState<{ cur: number; total: number } | null>(null)
  const [localResult, setLocalResult] = useState<BatchSliceFeedback | null>(null)

  // 切換軸向或模型包圍盒變動時，自動帶入該軸向 min + 5% 至 max - 5%
  useEffect(() => {
    const { start, end } = defaultInsetRange(axisRange.min, axisRange.max)
    setStartMm(start)
    setEndMm(end)
    setLocalResult(null)
  }, [axis, axisRange.min, axisRange.max])

  const plan = useMemo(() => {
    const lo = Math.min(startMm, endMm)
    const hi = Math.max(startMm, endMm)
    const span = hi - lo

    if (!Number.isFinite(lo) || !Number.isFinite(hi) || span <= 1e-6) {
      return {
        valid: false,
        overLimit: false,
        positions: [] as number[],
        effectiveStep: 0,
        error: t('coord.batch.errSameRange'),
      }
    }

    if (mode === 'step') {
      if (!Number.isFinite(stepMm) || stepMm < MIN_STEP_MM) {
        return {
          valid: false,
          overLimit: false,
          positions: [] as number[],
          effectiveStep: 0,
          error: t('coord.batch.errMinStep', { min: len.fmt(MIN_STEP_MM, 1) }),
        }
      }
      const rawCount = Math.floor(span / stepMm + 1e-6) + 1
      if (rawCount > MAX_BATCH_LAYERS) {
        return {
          valid: false,
          overLimit: true,
          positions: [] as number[],
          effectiveStep: stepMm,
          error: t('coord.batch.errMaxStep', { max: MAX_BATCH_LAYERS, count: rawCount }),
        }
      }
      const positions: number[] = []
      for (let i = 0; i < rawCount; i++) {
        positions.push(round3(lo + i * stepMm))
      }
      return {
        valid: positions.length > 0,
        overLimit: false,
        positions,
        effectiveStep: stepMm,
        error: null as string | null,
      }
    }

    const n = Math.round(layerCount)
    if (!Number.isFinite(n) || n < 2) {
      return {
        valid: false,
        overLimit: false,
        positions: [] as number[],
        effectiveStep: 0,
        error: t('coord.batch.errMinCount'),
      }
    }
    if (n > MAX_BATCH_LAYERS) {
      return {
        valid: false,
        overLimit: true,
        positions: [] as number[],
        effectiveStep: 0,
        error: t('coord.batch.errMaxCount', { max: MAX_BATCH_LAYERS }),
      }
    }
    const effStep = span / (n - 1)
    const positions: number[] = []
    for (let i = 0; i < n; i++) {
      positions.push(round3(lo + i * effStep))
    }
    return {
      valid: true,
      overLimit: false,
      positions,
      effectiveStep: effStep,
      error: null as string | null,
    }
  }, [startMm, endMm, mode, stepMm, layerCount, len, lang])

  const handleResetFullRange = () => {
    setStartMm(round3(axisRange.min))
    setEndMm(round3(axisRange.max))
    setLocalResult(null)
  }

  const handleRunBatch = async () => {
    if (!hasScan || disabled || progress !== null || !plan.valid) return
    const targets = plan.positions
    if (targets.length === 0) return

    setLocalResult(null)
    onFeedback(null)
    onBusyChange(true)
    onCloseOpenEditors()

    let added = 0
    let skippedEmpty = 0
    let skippedDup = 0

    try {
      for (let i = 0; i < targets.length; i++) {
        const pos = targets[i]
        setProgress({ cur: i + 1, total: targets.length })
        await nextFrame()

        // 檢查是否已有同軸向且位置差 < 0.05 mm 的非陰影剖面
        const curSections = useStore.getState().sections
        const isDup = curSections.some((sec) => {
          if (sec.kind === 'shadow') return false
          const info = sectionAxisInfo(sec)
          return info.axis === axis && Math.abs(info.offset - pos) < DUP_TOLERANCE_MM
        })
        if (isDup) {
          skippedDup++
          continue
        }

        const beforeIds = new Set(curSections.map((s) => s.id))
        const secName = uniqueSectionName(`${axis} = ${len.fmt(pos, 1)}`)

        await runCommand('section.cut', {
          across: AXIS_ACROSS[axis],
          offset: pos,
          kind: 'cut',
          name: secName,
        })

        // 檢查剛建立的剖面是否為空切層（0 條有效線段）
        const afterSections = useStore.getState().sections
        const created = afterSections.find((s) => !beforeIds.has(s.id))
        if (created && rawSectionSegmentCount(created) === 0) {
          onDeleteSection(created.id)
          skippedEmpty++
        } else {
          added++
        }
      }

      const skipParts: string[] = []
      if (skippedEmpty > 0)
        skipParts.push(tStatic('coord.batch.skipEmpty', { count: skippedEmpty }))
      if (skippedDup > 0)
        skipParts.push(tStatic('coord.batch.skipDup', { count: skippedDup }))
      const skipSuffix =
        skipParts.length > 0
          ? tStatic('coord.batch.skipSuffix', { items: skipParts.join(tStatic('coord.common.listSep')) })
          : ''
      const fb: BatchSliceFeedback = {
        kind: added > 0 ? 'ok' : 'err',
        text:
          added > 0
            ? tStatic('coord.batch.doneAdded', { count: added, suffix: skipSuffix })
            : tStatic('coord.batch.doneNone', { suffix: skipSuffix || tStatic('coord.batch.noValidCuts') }),
      }
      setLocalResult(fb)
      onFeedback(fb)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const fb: BatchSliceFeedback = {
        kind: 'err',
        text: tStatic('coord.batch.interrupted', { count: added, msg }),
      }
      setLocalResult(fb)
      onFeedback(fb)
    } finally {
      setProgress(null)
      onBusyChange(false)
    }
  }

  const isRunning = progress !== null
  const isLocked = !hasScan || disabled || isRunning

  return (
    <div className="wizard-batchbox" data-test="wizard-batch-slice">
      <button
        type="button"
        className={`wizard-batch-toggle${open ? ' open' : ''}`}
        data-test="wizard-batch-slice-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="wizard-batch-title">{t('coord.batch.title')}</span>
        <span className="wizard-batch-caret" aria-hidden="true">
          {open ? t('coord.common.collapse') : t('coord.common.expand')}
        </span>
      </button>

      {open && (
        <div className="wizard-batch-body" data-test="wizard-batch-slice-body">
          {/* 起訖範圍設定 */}
          <div className="wizard-batch-row-head">
            <span>
              {t('coord.batch.axisRange', { axis, unit: len.word() })}
            </span>
            <button
              type="button"
              className="wizard-linkbtn"
              data-test="wizard-batch-reset-range"
              disabled={isLocked}
              onClick={handleResetFullRange}
            >
              {t('coord.batch.resetFullRange')}
            </button>
          </div>

          <div className="wizard-batch-grid2">
            <label className="wizard-batch-field">
              <span>{t('coord.batch.startPos', { unit: len.word() })}</span>
              <input
                type="number"
                className="wizard-batch-num"
                data-test="wizard-batch-start"
                step={fieldU.step(0.5)}
                disabled={isLocked}
                value={fieldU.text(round3(startMm))}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) setStartMm(round3(fieldU.read(v)))
                }}
              />
            </label>
            <label className="wizard-batch-field">
              <span>{t('coord.batch.endPos', { unit: len.word() })}</span>
              <input
                type="number"
                className="wizard-batch-num"
                data-test="wizard-batch-end"
                step={fieldU.step(0.5)}
                disabled={isLocked}
                value={fieldU.text(round3(endMm))}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) setEndMm(round3(fieldU.read(v)))
                }}
              />
            </label>
          </div>

          {/* 模式切換：固定間距 / 等分刀數 */}
          <div className="wizard-seg2 wizard-batch-mode" role="group" aria-label={t('coord.batch.modeAria')}>
            <button
              type="button"
              className={mode === 'step' ? 'on' : ''}
              data-test="wizard-batch-mode-step"
              disabled={isLocked}
              onClick={() => setMode('step')}
            >
              {t('coord.batch.modeStep')}
            </button>
            <button
              type="button"
              className={mode === 'count' ? 'on' : ''}
              data-test="wizard-batch-mode-count"
              disabled={isLocked}
              onClick={() => setMode('count')}
            >
              {t('coord.batch.modeCount')}
            </button>
          </div>

          {mode === 'step' ? (
            <label className="wizard-batch-inline">
              <span>{t('coord.batch.stepDist', { unit: len.word() })}</span>
              <input
                type="number"
                className="wizard-batch-num"
                data-test="wizard-batch-step"
                min={fieldU.step(MIN_STEP_MM)}
                step={fieldU.step(0.5)}
                disabled={isLocked}
                value={fieldU.text(round3(stepMm))}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) setStepMm(round3(fieldU.read(v)))
                }}
              />
            </label>
          ) : (
            <label className="wizard-batch-inline">
              <span>{t('coord.batch.layerCount', { max: MAX_BATCH_LAYERS })}</span>
              <input
                type="number"
                className="wizard-batch-num"
                data-test="wizard-batch-count"
                min={2}
                max={MAX_BATCH_LAYERS}
                step={1}
                disabled={isLocked}
                value={layerCount}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) setLayerCount(Math.round(v))
                }}
              />
            </label>
          )}

          {/* 即時計算提示 */}
          <p
            className={`wizard-batch-preview${plan.error ? ' warn' : ''}`}
            data-test="wizard-batch-preview"
          >
            {plan.error
              ? plan.error
              : t('coord.batch.preview', {
                  axis,
                  count: plan.positions.length,
                  step: len.fmt(plan.effectiveStep, 1),
                })}
          </p>

          <button
            type="button"
            className="primary block"
            data-test="wizard-batch-run"
            disabled={isLocked || !plan.valid}
            onClick={() => void handleRunBatch()}
          >
            {isRunning ? (
              <>
                <span className="spinner" />
                {t('coord.batch.slicing', { cur: progress.cur, total: progress.total })}
              </>
            ) : (
              t('coord.batch.runBtn')
            )}
          </button>

          {localResult && (
            <p
              className={`wizard-batch-result ${localResult.kind}`}
              data-test="wizard-batch-result"
            >
              {localResult.text}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

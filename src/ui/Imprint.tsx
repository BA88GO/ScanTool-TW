// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Stefan Hermann (CNC Kitchen) <stefan@cnckitchen.com>

// Imprint (Impressum) + privacy policy — German legal requirement
// (§ 5 DDG / Art. 13 DSGVO). Opened from the status strip.

import { plugins } from '../plugins/registry'
import { useStore } from '../state/store'
import { useT } from '../i18n'
import { APP_VERSION } from '../version'
import {
  getSupportUrl,
  REPO_GITHUB_URL,
  UPSTREAM_GITHUB_URL,
} from './brandLinks'
import { useDismiss } from './useDismiss'

export function ImprintModal() {
  const open = useStore((s) => s.imprintOpen)
  const close = useStore((s) => s.openImprint)
  const { lang, t } = useT()

  // Escape closes it. Captured, so the workspace's own Escape handling — which
  // would discard the draft behind the dialog — never sees the key.
  useDismiss(open, () => close(false))

  if (!open) return null
  // The plugins' notices on the third-party software they ship.
  const notices = plugins().flatMap((p) => (p.notices ? [{ id: p.id, Notices: p.notices }] : []))
  return (
    <div className="modalback" onClick={() => close(false)}>
      <div className="modal imprint" data-zh-skip onClick={(e) => e.stopPropagation()}>
        <div className="modalhead">
          <h2>{t('coord.imprint.title')}</h2>
          <button className="x" onClick={() => close(false)} aria-label={t('coord.common.close')}>
            ×
          </button>
        </div>
        <p className="dim" data-test="imprint-version">
          ScanTool-TW v{APP_VERSION}
        </p>

        <h3>{t('coord.imprint.licenseHeading')}</h3>
        <p>
          {t('coord.imprint.basedOnPrefix')}
          <a href={UPSTREAM_GITHUB_URL} target="_blank" rel="noopener noreferrer">
            CNCKitchen/ScanRuler
          </a>
          {t('coord.imprint.basedOnSuffix')}
        </p>
        <ul>
          <li>
            {t('coord.imprint.upstreamLabel')}{' '}
            <a href={UPSTREAM_GITHUB_URL} target="_blank" rel="noopener noreferrer">
              CNCKitchen/ScanRuler
            </a>
          </li>
          <li>
            {t('coord.imprint.repoLabel')}{' '}
            <a href={REPO_GITHUB_URL} target="_blank" rel="noopener noreferrer">
              {t('coord.imprint.repoLinkText')}
            </a>
          </li>
        </ul>
        <p className="dim">
          {t('coord.imprint.copyrightPrefix')}
          <code>LICENSE</code>
          {t('coord.imprint.copyrightSuffix')}
        </p>

        <h3>{t('coord.imprint.supportHeading')}</h3>
        <p>{t('coord.imprint.supportBody')}</p>

        <div className="imprint-support-actions">
          <a
            className="imprint-support-btn"
            href={getSupportUrl(lang)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 5.5h8.5v4.25a3.25 3.25 0 0 1-3.25 3.25h-2A3.25 3.25 0 0 1 2.5 9.75V5.5Z" />
              <path d="M11 6.5h1.5a1.75 1.75 0 0 1 0 3.5H11" />
              <path d="M4.5 2.5v1.2M7 2.5v1.2M9.5 2.5v1.2" />
            </svg>
            <span>{t('coord.imprint.supportCta')}</span>
          </a>
        </div>

        {notices.length > 0 && (
          <>
            <h3>{t('coord.imprint.thirdPartyHeading')}</h3>
            {notices.map(({ id, Notices }) => (
              <Notices key={id} />
            ))}
          </>
        )}

        <h3>{t('coord.imprint.privacyHeading')}</h3>
        <ul>
          <li>{t('coord.imprint.privacyLi1')}</li>
          <li>{t('coord.imprint.privacyLi2')}</li>
          <li>{t('coord.imprint.privacyLi3')}</li>
          <li>{t('coord.imprint.privacyLi4')}</li>
        </ul>
      </div>
    </div>
  )
}

// SPDX-License-Identifier: AGPL-3.0-only
// 品牌與外部連結常數集中管理，方便日後替換倉庫與贊助網址。

import type { Lang } from '../i18n'

/** 本繁體中文改版之 GitHub 倉庫網址 */
export const REPO_GITHUB_URL = 'https://github.com/BA88GO/ScanTool-TW'

/** 上游原版開源專案網址（CNCKitchen/ScanRuler） */
export const UPSTREAM_GITHUB_URL = 'https://github.com/CNCKitchen/ScanRuler'

/** 支持上游原作者連結（預留常數，可依需求調整） */
export const UPSTREAM_SUPPORT_URL = 'https://ko-fi.com/cnckitchen'

/** 支持本繁體中文版維護連結（Portaly） */
export const MAINTAINER_SUPPORT_URL_ZH = 'https://portaly.cc/GOBABA/support'

/** 支持本專案國際英文版維護連結（Ko-fi） */
export const MAINTAINER_SUPPORT_URL_EN = 'https://ko-fi.com/scantooltw'

/** 向下相容預設常數 */
export const MAINTAINER_SUPPORT_URL = MAINTAINER_SUPPORT_URL_ZH

/** 依目前語系回傳對應贊助連結（繁中連 Portaly、英文連 Ko-fi） */
export function getSupportUrl(lang: Lang): string {
  return lang === 'zh-TW' ? MAINTAINER_SUPPORT_URL_ZH : MAINTAINER_SUPPORT_URL_EN
}

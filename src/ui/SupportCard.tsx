// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Stefan Hermann (CNC Kitchen) <stefan@cnckitchen.com>

// Support card — the same call-to-action bumpmesh.com carries, in the
// bottom-left corner of the stage: a thank-you, then the three ways to give
// something back. Not a modal: the user came to look at a part, and a dialog
// over it would be a dialog over the thing they came to see. The corner is the
// one the instrument itself leaves empty — the colour scale and its statistics
// run down the right edge, the orientation gizmo sits bottom right.
//
// SupportAsk below is the modal, bumpmesh's, for the one moment the user has
// what they came for: a save or an export has just handed over a file. It holds
// nothing up. The file has already gone (app/exports.saveFile), workers carry
// on behind it, and one click anywhere or any of Escape and Enter takes it away.
//
// The close is for this page load only, held in a module-level flag rather than
// in storage: the card is meant to be seen once per visit, and a visit ends
// when the tab is reloaded. Keeping the flag outside the component means the
// close survives the card being unmounted and remounted mid-session (the point
// picker takes the stage and takes the card with it) — a card that came back
// while the user was still working would read as one that cannot be closed.
//
// Putting it away for good is a setting — Support card in ⚙ Settings, held in
// the prefs store with the instrument's others — for the operator who has seen
// it and works in the tool every day.

export function SupportCard() {
  // 停用原版左下角自動顯示的打賞卡片，避免遮擋操作區；相關資訊已整合至「關於」視窗。
  return null
}

export function SupportAsk() {
  // 停用原版匯出／儲存後自動跳出的打賞彈窗。
  return null
}

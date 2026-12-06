# Sharing permissions

The prototype depicts selecting viewing or editing rights for a team and applying sharing.

## Sub-features

- SHARE-01: Open share settings for the saved document.
- SHARE-02: Select `편집 가능` and observe the simulated confirmation.
- SHARE-03: Add the example marketing team and review the two-team confirmation.
- SHARE-04: Review example external-link access, expiry, cancellation, and confirmation.
- SHARE-05: Combine the example team, permission and link settings and inspect the combined confirmation.

## How to get to it (user POV)

From the starting 아티팩트 screen choose `문서 만들기` to open the document editor (see [Document editing and AI](document-ai.md)). In the editor choose `비공개 저장`, then `공유 설정`.

## Driving it with ego-browser

Preconditions: the document editor is visible. Click `비공개 저장` and `공유 설정`; capture the document name, recipient and current permission. Click `보기 가능 ▾`, select `편집 가능`, then click `공유 적용`. Capture the selected and completed states and verify the completion text describes editing.

From the original share settings, select `+ 대상 추가` → `마케팅팀 · 보기 가능` → `공유 적용` and confirm both teams. For the link example, start again from the original share settings, select `외부 링크 · 사용 안 함` → `링크를 가진 모든 사람 · 보기`, inspect the seven-day notice and use `취소` to return. Repeat the selection and use `공유 적용` to inspect the confirmation.

The combined flow starts at the share settings reached from the saved document. Choose team, permission and link in sequence, then inspect all three settings before and after `공유 적용`. Alternatively, the prototype's `1`, `2`, and `3` shortcuts toggle the example team, finance-team permission and link; `Enter` applies. Check a different selection order if relevant and capture the result. Marketing-team access in this example stays view-only.

The share settings frame also simulates a keyboard sequence: `Tab` moves the visible outline through team, permission, link, apply and cancel; `Shift+Tab` moves backward, and `Enter` or `Space` changes the highlighted setting or activates the highlighted action. Capture each relevant visual state. These are frame-level keyboard triggers, not accessible DOM focus or screen-reader semantics.

## Gotchas

Only the depicted sample team, link and permission options are connected. The prototype uses static frames, not persisted state: leaving or restarting the flow can reset it. Tab and selection are simulated within the canvas rather than actual browser focus; do not claim full keyboard or assistive-technology accessibility. No actual recipient, URL, expiry, source permission or grant is created. Inspect each requested theme and interaction rather than inferring full accessibility or all combinations from these examples.

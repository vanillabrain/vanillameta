# Sales report lifecycle

This desktop prototype follows one report across authoring, sharing, data refresh and an independent copy. Use the browser launch and evidence rules from `../SKILL.md`, but open this starting point instead:

https://www.figma.com/proto/drurJx9spVDyjmQbKIa7uH?node-id=531-211&starting-point-node-id=531%3A211&scaling=scale-down

## Data and identity

The source report is `9월 매출·환불 보고서`. The period is September 2026 in UTC. Data v3 has revenue 1,240,000 KRW, refunds 80,000 KRW and net revenue 1,160,000 KRW. Data v4 has revenue 1,280,000 KRW, refunds 90,000 KRW and net revenue 1,190,000 KRW. The recipient's independent data yields net revenue 580,000 KRW. These are synthetic design values, not executed queries.

## Drive

1. From the list click `새 매출 보고서`, then `보고서 미리보기 만들기`.
2. Click `AI로 설명 다듬기`, inspect the proposal, then `제안을 본문에 적용`.
3. Use `비공개 저장`, `목록으로`, then the report row's `열기`. Verify the revised paragraph, data v3 and 1,160,000 KRW remain.
4. Open `공유 설정`. Add viewing access for the finance team, then use `복제 허용하고 v1 공유`. Review permissions before confirming. Open `수신자 화면 보기`; the recipient must have viewing and copy actions without source-edit controls.
5. Return to the owner. Open `데이터 갱신`, request refresh, and inspect completion. Open the existing publication and verify it still displays v1/data v3/1,160,000 KRW.
6. Create a new draft from v4. Inspect the 30,000 KRW net increase. Save r2, review republication, then publish v2. Inspect recipient v2 and the owner's v1 history separately.
7. From the recipient view, use `내 데이터로 복제`. Review the recipient's own source and column mapping. Preview 580,000 KRW and save a private copy. Reopen it from its list and compare the original publication.
8. Inspect cancellation, refresh failure, sharing revocation and theme changes when they are in the requested scope. Escape and Enter are frame shortcuts where configured, not DOM accessibility evidence.

## Evidence status

On 2026-10-28, steps 1–3 were clicked in TaskSpace86. After that space disappeared, the user approved a new space. TaskSpace87 verified the remaining main path, selected cancellation/failure/revocation branches, the v1 history, recipient v2, private copy reopening, and theme changes. Copy-list navigation to the original owner's data was found and fixed, then rechecked. The exact evidence and excluded variations are in a local record (`phase2-evidence/existing-screen-catalog-20261026/design-completion/sales-report-journey-20261028/verification.md`) on the author's machine; it is not in this repository. Without it, treat these results as unconfirmed and rerun the steps above.

If Ego screenshot produces black or misplaced canvas pixels, do not count it as a pass. Inspect the page and recover in the same TaskSpace. In this run the same page's documented CDP Page.captureScreenshot with fromSurface:true produced reliable screenshots. Always inspect the captured image. A matching screenshot hash alone is not proof of a rendered page.

## Limits

All inputs, model results, saving, grants, refreshes and copies are static Figma examples. They do not prove product persistence, authorization or AI accuracy. Cross-navigation may intentionally restart the sample when labeled `처음부터 다시 보기`. Do not treat that action as reopening the existing report. The legacy document scenario is separate. Do not create a product server or add mobile work for this check.

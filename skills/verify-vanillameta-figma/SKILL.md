---
name: verify-vanillameta-figma
description: Verify VanillaMeta desktop Figma Present flows by driving the real prototype, inspecting visual states, and recording screenshots. Use for Figma design changes; use vanillameta-verify separately for product behavior.
---

# VanillaMeta Figma Present verification

This skill verifies the desktop design prototype, not the running VanillaMeta product. Read `features/README.md` and only the relevant feature map. Do not infer real saving, AI calls, permissions, data refresh, accessibility compliance, or mobile behavior from a Figma transition.

## Launch

Read the installed `ego-browser` skill and run `ego-browser skill` before use. Create one agent-owned TaskSpace with a unique name and navigate its `p1` to `https://www.figma.com/proto/drurJx9spVDyjmQbKIa7uH?node-id=451-869&starting-point-node-id=451%3A869&scaling=scale-down`. A usable start shows the VanillaMeta sidebar and the 아티팩트 screen with 문서 만들기. Figma sign-in or file access is a precondition; report BLOCKED if unavailable. Do not create a local product server for this design-only check.

## Doctor

Run `await page.snapshot()` and `await page.screenshot()` using that TaskSpace. Confirm the page title identifies `VanillaMeta · Data Artifacts` and visually check the expected screen and prototype controls. If a canvas is blank, access requires login, or the frame is stale, stop and diagnose before driving. Preserve other users' browser spaces and do not clear cookies.

## Drive

Use the documented `ego-browser nodejs` API. Figma Present renders its design on a canvas: inspect a current screenshot before selecting mouse coordinates and again after each state change; coordinates depend on viewport and zoom. Do not use internal Figma setters to claim a user interaction. The feature map describes the exact on-screen labels and expected next states. Dark mode is selected through `테마` → `다크 · Dark` → `닫기`.

## Evidence

Choose a writable evidence directory before driving, outside the repository, and create it (`mkdir -p`). The original runs used `/Users/moonklabs/workspace-vanilla/phase2-evidence/existing-screen-catalog-20261026/design-completion/` on the author's machine; use it only if it exists for you. Save action and result screenshots there with unique descriptive names, and write a dated Markdown record there. Record prototype URL, starting frame, theme, steps, observed outcome, and any inaccessible conditions. Inspect each screenshot for clipping, overlap, typography, alignment, theme contrast and visible focus when applicable. A screenshot proves appearance only. State explicitly that sample data and frame transitions are simulated and do not prove persisted side effects. Product data, permissions, and AI must be verified separately against the real app with `vanillameta-verify`.

## Cleanup

Finish only the TaskSpace created for this run with `await task.finish({ keep: [] })`; never close someone else's browser or kill processes by name. Confirm the evidence files remain after cleanup. Do not remove evidence or unrelated Figma frames.

## Helpers

No helper scripts are shipped. Use the installed `ego-browser` documented TaskSpace, screenshot and mouse APIs. If the browser cannot start in the sandbox, follow its instructions and report any approval rejection; do not silently substitute a structural Figma read for a Present click.

After the design or its paths change, reconcile this map with observed behavior: rerun each affected feature in Present, then update its steps, labels and gotchas to what the screenshots show. `/maintain-verification-skill` from the pstack plugin automates this; it is not part of this repository, so do it by hand when the plugin is not installed.

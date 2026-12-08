# Data refresh

The desktop flow depicts a source version update after sharing.

## Sub-features

- DATA-01: Review the source, request a refresh, and inspect the resulting version.

## How to get to it (user POV)

From the sharing confirmation select `데이터소스 확인`.

## Driving it with ego-browser

Preconditions: the sharing confirmation is visible. Select `데이터소스 확인` → `원본에서 갱신` → `갱신 요청` → `완료 상태 보기`. Capture the confirmation and v4 result. Check the source view from the completion state.

## Gotchas

The completion transition is a static simulation, not a worker execution. State may return to v3 through other navigation paths; do not claim persistence.

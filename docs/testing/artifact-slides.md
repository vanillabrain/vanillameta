# 슬라이드 아티팩트

발표 자료를 만들고, 화면에서 직접 고치고, 발표하고, PowerPoint와 PDF로 내려받는 기능의 동작과 확인 방법이다.

## 저장하는 것

- 종류는 `slides`, 본문은 `{"html": "<style>…</style><section>…</section>…"}`이다. 바깥 `<section>` 하나가 1920×1080px 슬라이드 한 장이다.
- 발표자 메모는 그 장의 마지막 `<aside>`, 발표에서 건너뛰는 장은 `<section hidden>`이다. 메모는 슬라이드를 볼 수 있는 사람이면 볼 수 있다.
- 규칙은 `backend-api/src/ai-artifacts/ai-artifact-slides.ts`에 있고, 앱 안의 AI와 외부 AI(MCP)가 같은 규칙을 받는다.

## 안전

슬라이드는 `sandbox="allow-same-origin"`인 틀에 그린다. `allow-scripts`를 넣으면 안 된다. 넣으면 슬라이드가 보는 사람의 권한으로 움직일 수 있다. 틀의 CSP는 외부 주소를 모두 막고, 앱은 그리기 전에 스크립트, 이벤트 속성, 외부 주소를 지운다.

## 고치기

- 누르면 선택, Shift를 누르고 누르면 여러 개 선택, 두 번 누르거나 Enter를 누르면 글 고치기, Esc를 누르면 바깥 상자를 고르고 그다음 해제한다.
- 끌거나 화살표로 옮긴다. 옮길 때 가까운 선에 붙고, Ctrl이나 Cmd를 누르면 붙지 않는다. 손잡이로 크기를 바꾼다.
- 고친 뒤 1.5초가 지나면 저장한다. 같은 사람이 이어서 저장하면 10분에 버전 하나만 남는다.
- 그 사이 다른 곳에서 바뀌었으면 저장을 멈추고 어느 쪽을 남길지 묻는다. 연결이 끊기면 10초마다 다시 저장한다.

## 내려받기

- PowerPoint: 화면에 그린 자리를 재서 글상자, 도형, 표, 그림으로 쓴다. SVG 그림은 사진으로 들어가 PowerPoint에서 고칠 수 없다. 메모가 들어가고, 건너뛰는 장은 숨긴 슬라이드가 된다. 글꼴이 없는 컴퓨터에서는 다른 글꼴로 보인다.
- PDF: 한 장이 한 쪽이고, 건너뛰는 장은 빠진다.

## 확인

```bash
(cd backend-api && npx jest src/ai-artifacts src/mcp-oauth)
(cd frontend-web && npx vitest run src/pages/AiArtifacts/slides)
skills/verify-artifact-versions-formal/check.sh
```

자리와 크기는 jsdom에 없어서 실제 브라우저로 본다. 한글을 입력하고, 옮기고, 크기를 바꾸고, 새로고침해서 남았는지 확인한다. 내려받은 PPTX는 Pretendard 글꼴을 넣은 LibreOffice나 PowerPoint로 열어 화면과 견준다. 글꼴이 없으면 줄이 어긋나 보인다.

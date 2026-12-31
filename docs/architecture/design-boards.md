# 디자인(`design`)의 계약

시안을 저장하고, 보이고, 고치고, 받는 코드가 함께 지키는 약속이다. 제품의 결정은 [goals.md](../goals.md)의 «디자인», 까닭이 된 시험은 [연구 기록](../research/2026-12-31-design-boards.md)에 있다.

경로: `BE` = `backend-api/src/ai-artifacts`, `FE` = `frontend-web/src/pages/AiArtifacts`, `D` = `FE/design`, `S` = `FE/slides`.

## 저장 모양

```html
<section id="b1" data-name="A안" data-width="1080" data-height="1350"><style>…</style>…</section>
```

- 내용은 `{ html }`뿐이다. 맨 위에는 시안만 있고, HTML의 순서가 나란히 놓이는 순서다.
- 시안의 `<style>`은 그 `section` 안에 있고 그 시안에만 미친다.
- 한도: 전체 200,000자, 시안 1~20개, 변은 40~8000의 정수 px, `data-name`은 1~80자, 시안 안의 깊이 64.
- `id`는 `/^[A-Za-z][\w-]{0,39}$/`이고 시안끼리 겹치지 않는다.

한도, 태그, 글꼴과 속성·css의 검사는 `BE/design/design-rules.ts`와 `D/rules.ts`에 똑같이 있다. 둘은 아무것도 import하지 않고, 웹의 시험이 둘을 글자까지 견준다(줄 바꿈과 첫 주석은 뺀다).

## 거절하는 것

서버의 `readDesign`(`BE/design/design-boards.ts`)이 저장 전에 검사하고, 웹의 `readDesign`(`D/boards.ts`)이 같은 답을 낸다. 두 쪽이 `shared/design-board-cases.json`을 함께 시험한다.

| 코드 | 언제 |
|---|---|
| `too-long`, `no-board`, `too-many`, `id`, `same-id`, `name`, `size`, `depth` | 위의 한도를 어김 |
| `outside` | 시안 밖의 글, `<style>`, `<meta>`, `<title>`, 다른 요소. 주석과 빈 html·head·body는 된다 |
| `nested` | 시안 안의 `<section>` |
| `unclosed` | 자기를 둘러싼 요소가 끝나기 전에 닫히지 않은 요소, 따옴표, 주석. HTML이 끝 태그를 빼도 된다고 하는 것(`li`, `p`, `td`, `option` 등)은 된다 |
| `tag` | `DESIGN_TAGS`에 없는 태그, `<svg>` 안의 HTML 태그, `<select>` 안의 `option`·`optgroup`·`hr`이 아닌 태그, 한 시안에서 요소를 5,000개 넘게 다시 그리는 `<use>`, `#` 뒤가 200자를 넘거나 `%`·빈칸·제어 문자가 든 `<use>` 주소, `data:` svg 안의 `<use>`·`<feImage>`·`<foreignObject>`·`<!ENTITY>`·다른 svg, 여러 문단에서 되풀이해 만들어지는 서식 태그 |
| `script` | `<script>`, `on*` 속성, `javascript:` |
| `address` | `vm-image:`나 `data:image/`가 아닌 그림, `srcset`, `srcdoc`, `background`, 바깥을 가리키는 css `url()`·`src()`·`image()`·`image-set()`·`cross-fade()`, `@import`, `@font-face`, 비었거나 `#…`이 아닌 링크와 `action` |
| `attribute` | `@click`, `:class`처럼 XML이 담지 못하는 이름, 비어 있지 않은 시안의 `data-remove`, 한 태그에 200개가 넘는 속성(`<html>`, `<head>`, `<body>`는 모두 합쳐서) |
| `motion` | `@keyframes`. 움직임을 끄므로 서서히 나타나는 글은 끝내 보이지 않는다 |

열린 채 끝난 요소 하나가 뒤의 시안을 삼키거나 모습을 바꿀 수 있다. 그래서 `openProblems`(`design-rules.ts`와 `rules.ts`)가 파서보다 먼저 글을 읽고, 걸리면 시안을 읽지 않고 그 까닭만 돌려준다. 이 검사를 통과한 시안은 어느 시안 옆에 놓아도 이웃을 바꾸지 않는다.

그리는 데 쓰이지 않는 속성(`tabindex`, `target`, `href="#"`)은 받고, 웹이 다시 저장할 때 뺀다. AI가 읽는 까닭은 `problemsText`가 영어 280자 안으로 적는다.

폼이나 문서의 속성과 이름이 같은 입력칸(`name="attributes"`, `id="title"`)도 받는다. 그대로 두면 폼의 그 속성을 가려 화면이 멈추므로, 웹의 `readDesign`이 읽자마자 폼, 입력칸, 그림의 그런 `name`과 `id` 끝에 `_`를 붙이고 그 시안의 스타일(`#이름`, `[id=…]`, `[for=…]`, `[name=…]`, `~=`)과 `label`도 맞춘다. 이름은 목록이 아니라 브라우저에게 물어서 안다. 라디오 묶음은 그대로 한 묶음이다.

`<use>`의 한도는 웹의 `cleanSection`에도 있다. 주소가 위와 다른 `<use>`는 그것만 빼고, 한도를 넘으면 모두 빼고 그린다. 슬라이드도 그렇다.

검사의 시간은 글의 길이에만 비례해야 한다. `design-boards.spec.ts`가 글을 네 배로 늘려 시간이 여덟 배를 넘지 않는지 본다.

`editBoards`는 자리로 잘라 붙이므로 건드리지 않은 시안은 글자까지 같다. 무엇이 바뀌었는지와 순서가 바뀌었는지는 `boardChanges`가 앞뒤를 견주어 말하고, AI의 말은 쓰지 않는다.

## 격리

검사는 까닭을 알리는 것이고 벽이 아니다. 벽은 셋이다.

1. 시안마다 iframe 하나, `sandbox="allow-same-origin"`. **`allow-scripts`를 절대 넣지 않는다.**
2. 틀의 CSP: `default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src <앱 글꼴의 origin>; form-action 'none'`.
3. 그리기 전의 `cleanBoard`.

시안의 HTML을 앱의 문서에 넣지 않는다. 읽는 화면에서는 입력칸이 `inert`라서 시안의 스타일이 무엇이든 누르거나 채울 수 없다.

## 틀

- `boardPage(size, { reader })`가 틀의 문서를 만든다. `<html data-surface="board">`가 시안이라는 표시다. 함께 쓰는 편집 코드는 이것으로만 시안인지 안다. `data-width`로 짐작하지 않는다.
- `slidePage()`의 결과와 `drawn()`은 디자인 때문에 바뀌지 않는다. 시안에 더 필요한 것은 `boardDrawn`에 둔다.
- `SlideFrame`에 `board`를 주면 크기와 문서가 시안의 것이 된다.

## 글꼴

- Pretendard와 `DESIGN_FONTS`의 다섯: 검은고딕, 도현, 주아, 고운바탕, 개구. npm `@fontsource/*`이고 라이선스는 모두 OFL-1.1이다. 전문은 앱의 `/licenses/fonts.txt`에 함께 나간다.
- 이름이 예약된 글꼴은 넣지 않는다. 나눔손글씨 펜이 그래서 빠졌다. 여기 파일은 글자 범위로 자른 것이다.
- `putFaces(page, html)`이 시안에 적힌 글꼴만 넣고, 브라우저는 쓰인 글자 범위의 파일만 받는다. `boardDrawn(page)`은 불러오지 못한 글꼴의 이름을 돌려준다.
- 글꼴 파일은 서비스 워커가 미리 받지 않고, `data:` 주소로 묶지도 않는다. 앞은 모든 방문자가 600개 넘는 파일을 받게 하고, 뒤는 CSP가 막는다.

## AI와 MCP

- 개수를 말하지 않으면 시안 하나를 만들고 더 만들 수 있다고 말한다.
- 시안을 가리키지 않은 요청은 보고 있는 시안만 고친다. 날짜 같은 사실도 그렇다. 화면은 바뀐 시안과 그대로인 시안을 서버가 견준 대로 알린다.
- 모르는 날짜, 장소, 값은 `[장소]`처럼 빈자리로 남긴다.
- AI의 답은 바꾼 시안만 담는다. 답에 없는 시안은 그대로 있다. 규칙을 어긴 답은 같은 모델에 한 번만 다시 묻는다.
- AI가 쓰는 동안 지금 시안은 화면에 그대로 있고, 다 쓴 시안만 제자리에 들어간다(`withFinished`).
- 외부 AI는 보고 있는 시안을 알 수 없으므로 여럿이면 묻는다. `vm_update_artifact`의 `boards`로 바꾼 시안만 보내고, 버전이 다르면 거절된다.
- 화면을 위한 규칙은 `BE/ai-artifact-design.ts`의 `DESIGN_RULES` 하나이고, 앱의 AI와 MCP가 함께 쓴다. MCP에서는 `vm_create_artifact`의 `content` 칸 설명에 있다. 도구 설명은 앞부분만 읽는 클라이언트가 있다.
- 지금 아티팩트에 `</current_artifact>`처럼 프롬프트의 칸을 여닫는 태그가 있으면 AI에게는 `<\`로 적어 주고, 답에서 되돌린다(`asCopy`, `asWritten`).

## 화면과 편집

- 시안은 위를 맞춘 한 줄로 서고, 읽는 화면·공개 페이지·편집기가 `D/DesignCanvas.tsx`를 함께 쓴다.
- 보고 있는 시안은 `ArtifactScreen`이 하나로 갖고 본문, 편집기, AI 패널, 받기에 준다. 그 시안이 사라지면 첫 시안이다. 좁은 화면에서는 손으로 넘기기가 끝났을 때 가장 많이 보이는 시안이 된다.
- 되돌리기는 모든 시안에 한 줄이다. 크기, 이름, 배경, 순서, 추가, 복제, 삭제도 한 걸음이고 제목은 아니다.
- 크기를 바꿔도 원래 자리를 남겨 이웃이 밀리지 않는다. 시안의 크기를 바꿔도 내용은 늘거나 줄지 않는다.
- 끌어 놓은 것이 제 시안에서 조금도 보이지 않으면, 놓은 자리의 시안으로 한 걸음에 옮긴다. 그 자리에 시안이 없으면 처음 자리로 돌아가고, 화면이 그렇게 말한다. 이때는 저장도 되돌리기 걸음도 생기지 않는다.
- 시안의 규칙에 `!important`가 있으면 손으로 고친 스타일도 그렇게 적는다(`D/dress.ts`). 그래야 고친 것이 보인다.
- 저장하지 못한 글은 한도를 넘어도 편집기에서 다시 열린다. 읽는 화면과 서버의 한도는 그대로다.
- 표의 칸을 누르면 글과 색은 그 칸에, 옮기기와 크기는 표 전체에 적용한다.
- 고칠 수 없는 글은 두 번 눌렀을 때 까닭을 말한다. 입력칸은 한 번 눌러도 말한다. 색을 바꾸는 도구도 없기 때문이다.
- 손잡이는 화면에서 1px부터 크기를 바꾸고, 옮기기와 손가락은 4px부터다.
- 표의 폭을 바꾸면 열의 폭도 같은 비율로 바뀐다. 열의 폭은 `offsetWidth`로 읽는다. Safari는 `<col>`의 폭을 스타일로 알려 주지 않는다.
- 새로 넣는 것은 보고 있는 시안에서 지금 보이는 부분의 가운데에 놓인다. 거기에 무엇이 있으면 가운데에서 가장 가까운 빈자리에, 빈자리가 없으면 가장 적게 가리는 자리에 놓인다.
- 좁은 화면에서 시안이 여럿이면 다음 시안의 가장자리가 20px쯤 보인다.
- 복제한 시안은 새 `id`를 받으므로 `copyOf`가 그 시안의 스타일 속 `#옛id`도 바꾼다.

## 받기

- 아티팩트를 열 수 있는 사람은 받을 수 있다. 공개 페이지에는 받기가 없다.
- PNG는 시안마다 하나이고 2배와 1배가 있다. PDF는 누르면 바로 파일이고 시안마다 한 쪽, 쪽의 크기는 px × 0.75pt다. 글은 그림이라고 화면이 말한다.
- 가장자리에서 잘리는 내용은 받기 전에 알리고 막지는 않는다.
- 글꼴을 불러오지 못하면 파일을 만들지 않는다.
- Firefox가 그리지 못하는 입력칸이 있는 시안은 까닭을 말하고 만들지 않는다.
- WebKit(Safari, iPhone의 모든 브라우저)은 그림을 캔버스에 바로 그리면 그림자를 뒤집고, 돌리거나 키운 것을 따르지 않는다. 그래서 받을 크기의 비트맵(`createImageBitmap`)을 거쳐 그린다. 2배에서도 1.5px 같은 테두리는 1px로 줄어 화면보다 가늘 수 있고, 2배를 고르면 창이 그렇게 말한다.

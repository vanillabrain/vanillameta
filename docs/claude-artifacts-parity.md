# Claude Artifacts 기능 비교

2026-12-30 기준. [프로젝트 목표](goals.md)의 MVP 진행 상태는 이 표로 본다. Claude 쪽은 공식 도움말과 문서에서 읽었고, 우리 쪽은 `develop` `8942a95a`와 입력 저장, 이미지 기능의 코드에서 읽었다. 디자인은 아직 나란히 비교하지 않았다.

- **됨**: 코드에 있다. 실제 AI로 끝까지 써 봤다는 뜻은 아니다.
- **부분**: 일부만 되거나 방법이 다르다.
- **없음**: 만들지 않았다.

한 줄을 «완료»로 바꾸려면 실제 화면에서 처음부터 끝까지 해 보고, Claude와 나란히 놓고 본 결과를 남긴다.

## 비교

| 영역 | Claude Artifacts에서 되는 일 | 우리 | 부족한 것 |
|---|---|---|---|
| 만들기 | 대화로 만들고 바로 본다 | 됨 | |
| 만들기 | 템플릿을 골라 시작한다 | 부분 | 문서·시트·차트·웹페이지의 빈 양식만 있다 |
| 만들기 | 외부 AI(Claude Code)에서 게시하고 갱신한다 | 됨 | MCP로 한다 |
| 종류 | 웹페이지, 문서, 시트 | 부분 | 문서는 마크다운으로 편집하고, 시트는 수식·정렬·필터가 없다 |
| 종류 | 슬라이드 | 부분 | AI 아티팩트에는 슬라이드 종류가 없다. PPTX로 내려받기만 된다 |
| 종류 | 다이어그램 | 부분 | 웹페이지 안에 직접 그려야 한다 |
| 종류 | 데이터 대시보드 | 부분 | 대시보드는 따로 있고, 아티팩트는 저장된 지표를 읽는다 |
| 종류 | 디자인 캔버스, 화이트보드, 모션, 3D | 없음 | |
| 고치기 | 대화로 고치고 되돌린다 | 됨 | |
| 고치기 | 글을 선택해 그 부분만 고친다 | 됨 | |
| 고치기 | 화면의 요소를 가리켜 고친다(베타) | 부분 | 글 선택만 되고 단추나 그림은 가리키지 못한다 |
| 고치기 | 오류가 나면 AI에게 고치게 한다 | 없음 | |
| 고치기 | 여러 사람이 동시에 편집한다 | 없음 | 충돌을 알리기만 한다 |
| 버전 | 이전 버전을 보고 되돌린다 | 됨 | |
| 댓글 | 댓글과 답글 | 됨 | |
| 댓글 | 글, 칸, 영역에 댓글을 단다 | 없음 | 아티팩트 전체에만 단다 |
| 댓글 | 댓글에서 AI에게 고치라고 한다 | 없음 | 외부 AI는 MCP로 댓글을 읽고 답할 수 있다 |
| 공유 | 사람을 골라 보기나 편집 권한을 준다 | 됨 | |
| 공유 | 댓글만 쓰는 권한, 데이터만 바꾸는 권한 | 없음 | |
| 공유 | 조직 전체에 공유한다 | 없음 | 한 사람씩만 된다 |
| 공유 | 로그인 없이 보는 링크 | 됨 | 다시 게시해야 바뀐다. 소유자가 정한 방식이다 |
| 공유 | 외부 사이트에 넣는다(예전 방식) | 없음 | |
| 재사용 | 복제해서 내 것으로 고친다 | 없음 | |
| 보관함 | 모아 보고 찾는다 | 됨 | |
| 보관함 | 고정, 폴더, 추천 갤러리 | 없음 | |
| 파일 | 글이 있는 파일을 첨부한다 | 됨 | |
| 파일 | 이미지를 첨부하고 결과물에 넣는다 | 됨 | GIF는 받지 않는다. PPTX에는 그림 대신 설명 글이 들어가고, 외부 AI는 그림을 올리거나 보지 못한다. 실제 AI로는 아직 확인하지 않았다 |
| 페이지 기능 | 입력한 내용을 저장하고 함께 본다 | 됨 | 사내 지표를 읽는 페이지와 공개 링크에서는 저장하지 못한다 |
| 페이지 기능 | 연결된 앱의 데이터를 읽고 쓴다 | 부분 | 사내 지표 읽기만 된다. 이 부분은 우리의 차별점이다 |
| 페이지 기능 | 페이지가 AI를 부른다 | 없음 | |
| 내려받기 | 문서, 시트, 슬라이드 | 부분 | XLSX, PPTX, PDF 인쇄가 된다. DOCX, CSV, 마크다운이 없다 |
| 내려받기 | 웹페이지를 HTML로 받는다 | 없음 | |
| 앱 | 휴대폰에서 본다 | 부분 | 웹 화면만 있다 |
| 앱 | 컴퓨터 앱으로 설치한다(베타) | 없음 | |
| 관리 | 관리자가 공유와 링크를 회수한다 | 됨 | |
| 관리 | 보존 기간, 종류별 켜고 끄기 | 없음 | |

## 만드는 순서

초안이다. 모든 종류에 쓰이고 매일 부딪히는 것부터 놓았다.

1. **매일 쓰는 흐름:** 이미지 첨부와 넣기, 복제, 조직 전체 공유, 웹페이지 내려받기, 오류를 AI로 고치기
2. **함께 고치기:** 요소를 가리켜 고치기, 위치를 짚은 댓글, 댓글에서 AI 부르기, 댓글 권한
3. **문서 종류:** 보이는 대로 고치는 문서, 시트 수식과 정렬, 슬라이드 종류, 다이어그램, 템플릿
4. **페이지 기능과 보관함:** 페이지에서 AI 부르기, 고정과 폴더, 갤러리
5. **큰 편집기:** 동시 편집, 디자인 캔버스, 화이트보드, 모션, 앱 설치

페이지에서 AI를 부르는 기능은 보는 사람마다 비용이 든다. 만들기 전에 상한과 동의 방법을 정한다.

## 출처

[아티팩트 소개](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) · [공유](https://support.claude.com/en/articles/9547008-share-artifacts) · [Claude Code](https://code.claude.com/docs/en/artifacts) · [관리자](https://support.claude.com/en/articles/16994751-artifacts-admin-guide-for-team-and-enterprise-plans) · [Explore](https://support.claude.com/en/articles/18944521-using-explore-to-find-and-make-your-own-artifacts) · [Data](https://support.claude.com/en/articles/17454700-get-started-with-claude-data) · [Docs](https://support.claude.com/en/articles/16923645-get-started-with-claude-docs) · [Sheets](https://support.claude.com/en/articles/18324300-get-started-with-claude-sheets) · [Design](https://support.claude.com/en/articles/14604416-get-started-with-claude-design) · [Whiteboards](https://support.claude.com/en/articles/18324319-get-started-with-claude-whiteboards) · [Motion](https://support.claude.com/en/articles/17454997-get-started-with-claude-motion)

공식 문서에서 확인하지 못한 것: 일반 웹페이지 아티팩트의 버전 복원 화면, 조회수, 보관함 검색.

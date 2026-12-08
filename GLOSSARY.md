# VanillaMeta

데이터 소스와 지표를 연결해 분석 결과물을 만들고 조직 안에서 공유하는 제품이다. 기존 용어는 [docs/glossary.md](docs/glossary.md)에 있다.

## Language

**AI 아티팩트**:
AI 호스트가 MCP로 연결된 사용자를 대신해 만든 개인 결과물. 문서, 표, 차트, 웹 페이지 네 종류가 있고 만든 사용자만 볼 수 있다.
_Avoid_: Artifact (docs/glossary.md에서는 Studio/Dashboard 결과물을 뜻하고, 코드의 `artifacts/files`에서는 업로드한 html·pdf·pptx 파일을 Artifact라 부른다), 산출물, 생성물

**만든 조직**:
AI 아티팩트를 만든 시점에 사용자가 속해 있던 조직의 기록. 누가 볼 수 있는지를 정하지 않는다.
_Avoid_: 소유 조직

**아티팩트 목록**:
화면의 **아티팩트** 메뉴. 문서(보고서·연결 문서), 파일 자산(올린 PPTX·PDF·HTML, 슬라이드가 대표적), 대시보드, AI 아티팩트를 한곳에 모아 **산출물 유형**으로 거른다. 가져온 시트는 데이터 소스라 여기에 나오지 않는다. 도움말에서 꾸밈말 없이 "아티팩트"라고 쓰면 이 목록이나 그 안의 항목 하나를 뜻한다. MCP 아티팩트 도구(`vm_create_artifact` 등)로 만든 문서·표·차트·웹 페이지만 **AI 아티팩트**라고 쓴다. MCP로 만든 대시보드(`vm_create_dashboard`)는 대시보드다.
_Avoid_: 허브, 라이브러리

# 사내 팀 배포 예행연습

2026-12-29 · PASS_SELECTED. 순서: [사내 서버 체크리스트](../operations/internal-server-ai-access.md). 실제 서버에는 올리지 않았고 실제 AI도 부르지 않았다.

## 환경

`deploy/`의 운영 스택을 Mac의 새 Linux VM(4 CPU, 메모리 5GB, arm64, PostgreSQL 17)에 올렸다. 이미지는 두 커밋(이전 `b70d7364`, 새 `ec39145e`)에서 운영 Dockerfile로 빌드해 같은 VM의 `registry:2`에 두었다. 인증서는 Caddy 내부 CA, 주소는 `localhost`다. AI는 응답을 흉내 내는 서버로 대신했다.

## 결과

| 확인한 것 | 결과 |
| --- | --- |
| 첫 설치 | 43초 뒤 모두 healthy, `migrate`는 `exited 0`. 쉬는 동안 메모리 api 173MB, postgres 52MB |
| 가입 | 초대 코드가 없으면 403. 5명이 초대 코드로 가입하고 로그인했다. 브라우저 화면으로도 1명을 가입시켜 조직 연결 대기 화면까지 갔다 |
| 조직 | `BOOTSTRAP_ADMIN_USER_ID` 계정만 조직을 만든다. 조직 밖 계정은 403. 관리자가 등급을 정해 구성원을 추가했다 |
| AI 설정 | 관리자가 연결을 시험하고 저장한다. 응답에 키가 나오지 않고, 구성원은 설정을 읽지 못한다 |
| 아티팩트 | 대화로 만들기(Caddy를 거쳐 조각조각 도착), 편집·보기 공유, 보기 전용의 저장 거부, 공개 링크 |
| HTML 아티팩트 | 브라우저에서 스크립트가 돌고, `artifact-frame.html`의 `Connection-Allowlist: ()`가 Caddy를 거쳐도 남는다 |
| MCP | 토큰 없이 401, 메타데이터, 승인, 토큰, 아티팩트 생성. 시험용 클라이언트로 했다 |
| 사용자 격리 | `isolation-probe.mjs`가 소스·데이터셋·위젯·대시보드의 43개 경로에서 PASS. 이 검사는 AI 아티팩트를 보지 않아, 공유하지 않은 아티팩트의 20개 경로를 같은 조직의 editor·viewer·관리자로 따로 불렀다. 읽기·수정·AI 고치기·댓글·공유·링크·삭제가 모두 403이나 404였고 내용과 제목이 나오지 않았다. 관리자의 공유 회수와 링크 회수만 되는데, 원래 있는 관리자 기능이다. 로그인하지 않으면 모두 401 |
| 버전 올리기 | `release.sh` 56초. 1초마다 부른 상태 확인 가운데 11번이 502였다. 자료, 공개 링크, AI 설정이 남았다 |
| 되돌리기 | 이전 태그로 `release.sh` 성공. 자료, 공개 링크, AI 설정이 남았다 |
| 고장 난 버전 | api가 켜지지 않는 이미지를 `release.sh`로 올렸다. 47초 만에 이전 버전으로 스스로 돌아왔고 종료 코드 1, 계정 수는 그대로였다(`HEALTH_TIMEOUT=45`, 기본은 180초) |
| 백업과 복원 훈련 | 업로드 파일이 있는 상태에서 `{"restored":true,"tables":120,"migrations":23,"users":5,"duckdbFiles":1}` |
| 업로드 | CSV는 201, 101MB 파일은 413 |
| 송신 차단 | api에서 AI 제공자 두 곳은 열리고 `169.254.169.254`, VM 호스트, `10.0.0.1`은 막힌다 |
| 서버 재부팅 | 스택과 송신 차단이 스스로 돌아왔다(아래 수정 뒤) |
| 기준 숫자 | `scripts/measure-goals.sql`이 운영 DB에서 돈다 |

## 찾아서 고친 것

`vanillameta-egress-guard.service`는 Docker를 멈췄다가 다시 켜면(패키지 업그레이드가 이렇게 한다) 송신 차단을 지우고 다시 넣지 않았다. 재부팅 때도 한 번 빠졌다. `WantedBy=docker.service`로 바꾼 뒤 Docker 재시작, 멈춤 뒤 시작, 재부팅에서 모두 규칙이 남았다. 전에 설치한 서버는 새 파일을 복사하고 `systemctl daemon-reload`, `systemctl reenable vanillameta-egress-guard`를 실행한다.

## 확인하지 않은 것

- 실제 서버, 도메인, 공인 인증서와 사내 CA, amd64 이미지, GitHub 배포 워크플로
- 실제 AI 모델과 그 비용, 운영 스택에 실제 Claude Code 연결
- 서버 밖 백업 보관과 cron, 5명이 동시에 쓰는 부하

# 사내 팀에 열기: 체크리스트

사내 서버에 올려 한 팀이 앱 안의 AI와 자기 AI(Claude Code 등)로 아티팩트를 만들고 공유하게 하는 순서다. 서버 AI는 선택이고, 없어도 자기 AI로 쓸 수 있다. 설정값의 자세한 의미는 [`deploy/README.md`](../../deploy/README.md)(운영 스택)와 [`remote-ai-oauth.md`](./remote-ai-oauth.md)(MCP)를 따르고, 여기서는 **순서와 빠지기 쉬운 것**만 적는다. 각 항목에 확인한 것과 하지 않은 것을 구분해 두었다.

## 0. 먼저 알아 둘 것

- **빠른 시작 스택(`docker-compose.yml`)은 사내 운영용이 아니다.** `NODE_ENV=dev`, `127.0.0.1` 바인딩, 데모 계정, 개발용 비밀값, 스키마 동기화를 쓴다. 사내 서버에는 `deploy/docker-compose.prod.yml`을 쓴다.
- **열기 전에 정할 것(소유자 승인):** 서버와 도메인, 서버를 인터넷에 둘지 사내망에만 둘지(§2의 3), 서버 AI의 제공자와 월 토큰 상한, 서버 밖 백업 위치와 비밀값을 보관할 곳.
- **확인한 것(2026-12-29와 2027-01-01, 운영 스택 예행연습):** amd64 이미지, 첫 설치, 초대 가입, 조직과 등급, AI 설정, 대화로 만들기, 공유, 공개 링크, MCP 승인과 생성, 버전 올리기와 되돌리기, 백업 복원, 재부팅. 결과와 한계는 [증빙](../testing/internal-team-deploy.md)에 있다. **확인하지 않은 것:** 실제 서버와 도메인, 실제 AI 모델, 운영 스택에 실제 Claude Code 연결.
- **이 스택에서는 사내 DB를 데이터 소스로 연결할 수 없다.** 업로드한 파일과 샘플만 쓴다(`ALLOWED_SOURCE_TYPES`, 사설 주소 차단). 사내 데이터는 파일로 올린다.

## 1. 어떤 AI를 쓸지에 따라 달라지는 것

| 방식 | 서버가 닿아야 하는 곳 | 상태 |
| --- | --- | --- |
| 직원 PC의 **Claude Code 같은 로컬 클라이언트** | 직원 PC에서 사내 서버의 HTTPS 주소 | 보고서 도구는 실제 Claude Code로 확인. 아티팩트·대시보드 도구는 시험용 클라이언트로만 확인 |
| **웹·클라우드 AI 커넥터**(AI 업체 서버가 서버를 부르는 방식) | **인터넷에서 서버로** | 사내 전용 서버로는 불가. 시험하지 않음 |

사내 전용이면 앞의 방식만 가능하다. 이 문서는 그 경우를 기준으로 쓴다.

## 2. 서버 준비

1. **VM:** 메모리 8GB 이상, 디스크 40GB 이상, Docker Engine + compose 플러그인. 저장소를 `/opt/vanillameta`에 받고 올릴 커밋을 체크아웃한다. 송신 차단 유닛이 이 경로를 쓴다. 인스턴스는 **하나만** 둔다(일부 상태가 프로세스 메모리에 있다).
2. **이미지:** `deploy/`는 GitHub 워크플로가 GHCR에 올린 이미지를 받는 구조인데 그 워크플로는 실제 GitHub에서 실행해 본 적이 없다. 워크플로를 쓰지 않으면 서버에 올릴 커밋에서 직접 빌드해 `.env.prod`의 `API_IMAGE`·`WEB_IMAGE`·`IMAGE_TAG`로 지정한다.
   ```bash
   docker build -f backend-api/Dockerfile.prod --build-arg BUILD_HEAP_MB=3072 -t vanillameta-api:<태그> backend-api
   docker build -f frontend-web/Dockerfile.prod -t vanillameta-web:<태그> frontend-web
   ```
   Docker 메모리가 4GB 미만이면 API 빌드가 힙 부족으로 실패한다.
   **갱신 경로가 달라진다:** `release.sh`(§7)는 `compose pull api web`이 실패하면 중단하므로 레지스트리 없이 로컬 이미지만 있으면 쓸 수 없다. 레지스트리에 이미지를 올려 두거나(같은 서버의 `registry:2`로 확인했다), 새 태그를 빌드한 뒤 `IMAGE_TAG`를 바꿔 `docker compose … up -d`로 직접 갱신하고 사전 백업(`backup.sh`)은 손으로 한다.
3. **주소와 TLS:** MCP의 `MCP_PUBLIC_API_URL`·`MCP_PUBLIC_WEB_URL`은 운영 모드에서 **항상 https**여야 한다(`localhost`도 마찬가지). `http://localhost` 예외는 AI 클라이언트의 **redirect URI**에만 있다. 기본 `Caddyfile`은 Let's Encrypt로 인증서를 받으므로 도메인이 **공인 DNS**를 가지고 80/443이 인터넷에서 닿아야 한다. 사내 전용 서버라면 `Caddyfile`에 `tls` 지시문을 **새로 추가**해야 한다(없다). 사내 CA 인증서를 쓰려면 compose의 caddy 서비스에 인증서·키 파일 마운트도 추가해야 하고(지금은 `Caddyfile`과 데이터 볼륨만 마운트), `ACME_EMAIL`은 이 경우에도 필수 값이다. Caddy 내부 CA(`tls internal`)를 쓰면 루트 인증서는 `caddy-data` 볼륨의 `/data/caddy/pki/authorities/local/root.crt`에 생긴다. 어느 쪽이든 **직원 PC의 OS·브라우저(OAuth 승인은 브라우저에서 일어난다)와 AI 클라이언트가 그 루트를 신뢰**해야 하고(Node 기반 CLI는 `NODE_EXTRA_CA_CERTS`), HSTS 때문에 인증서 경고를 넘길 수도 없다. Caddy 내부 CA와 `NODE_EXTRA_CA_CERTS`를 쓴 Node 클라이언트는 `localhost`로만 확인했고, 사내 CA 인증서를 쓰는 구성은 시험하지 않았다.
4. **접속 주소는 항상 `APP_DOMAIN`이다.** MCP는 요청의 `Host`를 `MCP_PUBLIC_API_URL`의 호스트와 비교하므로 IP나 별칭으로 접속하면 `access_denied`가 난다. `MCP_PUBLIC_*`의 호스트는 `APP_DOMAIN`과 정확히 같게 하고, `CORS_ORIGIN`도 `https://<APP_DOMAIN>`로 고정돼 있다.
5. **프록시 홉:** compose는 `TRUST_PROXY_HOPS=2`(caddy, web nginx)로 고정돼 있다. 사내 로드밸런서나 TLS 종단 장비를 Caddy **앞에** 두면 3이 되어야 하고, 그대로 두면 IP 위조 또는 전 사용자가 한 요청 한도 버킷에 묶이는 문제가 생긴다(`deploy/README.md`).
6. 도메인의 **A 레코드만** 서버를 가리키게 한다(AAAA를 두면 IPv6 사용자가 한 요청 한도 버킷에 묶인다).

## 3. `.env.prod`

`.env.prod`와 백업 암호 파일을 만든다. 백업 암호가 없으면 백업도 업데이트도 되지 않는다.

```bash
cd /opt/vanillameta/deploy
cp .env.prod.example .env.prod && chmod 600 .env.prod
sudo install -d -m 700 /etc/vanillameta
openssl rand -base64 48 | sudo tee /etc/vanillameta/backup.pass >/dev/null && sudo chmod 600 /etc/vanillameta/backup.pass
```

**`.env.prod`와 백업 암호의 사본을 서버 밖에, 백업과 다른 곳에 보관한다.** `.env.prod`의 모든 값을 채운다(비밀값 5개는 32자 이상 `openssl rand -hex 32`). 이 작업에 중요한 항목:

```dotenv
APP_DOMAIN=ai.company.internal
# 비워 둔다. 관리자가 앱의 AI 설정 화면에서 제공자·모델·키·월 토큰 상한을 넣는다(§4).
# 여기에 키를 넣으면 화면에서는 바꿀 수 없다.
AI_API_KEY=

# 조직 관리 모드(권장, 새 설치 전용): 이 로그인 ID만 조직을 만든다. 영문과 숫자 5~19자.
# "guest"는 쓰지 않는다(아래).
BOOTSTRAP_ADMIN_USER_ID=companyadmin
SIGNUP_MODE=invite

# 주소 하나가 한 경로를 1분에 부를 수 있는 횟수. 기본 120은 팀이 공인 IP 하나를 같이 쓰면 모자란다(아래).
THROTTLE_LIMIT=600

MCP_PUBLIC_API_URL=https://ai.company.internal/v1
MCP_PUBLIC_WEB_URL=https://ai.company.internal/
MCP_OAUTH_CLIENTS_JSON='[{"id":"claude-code","name":"Claude Code","redirectUris":["http://localhost:8765/callback"],"scopes":["sources:read","documents:read","reports:read","comments:read","comments:write","comments:resolve","dashboards:read","dashboards:write","dashboards:delete","artifacts:read","artifacts:write","artifacts:restore","artifacts:images","artifacts:copy","artifacts:read-shared","artifacts:share","week-reports:read","week-reports:write"]}]'
```

- **`BOOTSTRAP_ADMIN_USER_ID`는 이 변경 전의 `deploy/docker-compose.prod.yml`이 API에 전달하지 않았다.** 그래서 운영 스택에서는 관리 모드를 켤 수 없었고 초대받은 누구나 자기 조직을 만들 수 있었다. 이 문서와 함께 compose에 전달 줄을 추가했고, 예행연습에서 다른 구성원이 조직을 만들지 못하는 것을 확인했다. 이 변수가 없으면 "관리자가 구성원과 등급을 관리한다"는 전제가 서지 않는다.
- **`THROTTLE_LIMIT`는 사람이 아니라 접속한 주소마다 센다.** 사무실이나 VPN에서 공인 IP 하나로 나오면 팀 전체가 한 사람으로 세어진다. 예행연습에서 지표 30개짜리 현황을 5명이 함께 여는 것과 같은 150번을 보냈더니 기본값 120에서는 30번이 거절됐고, 600에서는 하나도 거절되지 않았다. 로그인(분당 20회)과 가입(분당 10회) 한도는 이 값과 따로다.
- **`guest`를 넣지 않는다.** 운영은 DB에 `guest` 계정이 있으면 부팅을 거부하는데, 환경변수 값 자체는 막지 않는다. `guest` 계정이 없을 때 이 값이 `guest`면 경고만 남기고 부팅되고, 초대 코드를 가진 사람이 `guest`로 가입하면 그 사람이 관리자가 되며 **다음 재시작부터 서버가 뜨지 않는다.**
- **새 설치 전용이다.** 이미 조직이 있으면 관리자가 조직을 만들 수 없고(조직이 0개일 때만 만든다), 조직이 둘 이상이면 대기 화면에 조직 번호가 채워지지 않으며, 조직 밖 기존 사용자는 바로 `ORGANIZATION_REQUIRED`(403)를 받는다. 기존 설치에서 켜기 전에 조직 수와 소속을 먼저 확인한다.
- 관리 모드 값은 **계정이 아직 없을 때 `SIGNUP_MODE=open`이면 부팅이 거부된다**(먼저 가입하는 사람이 관리자가 되는 것을 막는다). `invite`(기본)로 둔다.
- `MCP_OAUTH_CLIENTS_JSON`: 클라이언트마다 **정확한 redirect URI**를 등록한다(동적 등록 없음). Claude Code는 `--callback-port`로 포트를 고정할 수 있으니 팀 전체가 같은 고정 포트를 쓰게 하면 한 항목으로 충분하다. `artifacts:*`를 넣어야 아티팩트 도구가, `dashboards:*`를 넣어야 대시보드 도구가 보인다. **이 값을 바꾸면 모든 연결이 끊기니** 처음에 필요한 범위를 정해 두는 것이 좋다.

## 4. 올리기와 첫 관리자

```bash
cd /opt/vanillameta/deploy
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
sudo cp vanillameta-egress-guard.service /etc/systemd/system/ && sudo systemctl daemon-reload
sudo systemctl enable --now vanillameta-egress-guard   # api의 외부 호출 제한(사설·링크로컬 주소 차단)
docker compose --env-file .env.prod -f docker-compose.prod.yml ps -a   # migrate는 exited(0), 나머지는 healthy
```

새 DB는 `migrate`가 스키마와 마이그레이션 기록을 한 번에 만들고, 기존 DB에는 아직 안 돈 마이그레이션만 실행한다.

`egress-guard.sh`는 api가 **사설 주소(10/8, 172.16/12, 192.168/16)로 나가는 것**을 막는다. 사내 LLM 게이트웨이(`AI_API_BASE_URL`이 사설 IP)나 사내 HTTP 프록시를 쓰려면 막히고, compose에는 `HTTPS_PROXY` 전달도 없다. 서버 AI를 쓰지 않으면 영향이 없다. Docker가 nftables 백엔드면 이 스크립트가 동작하지 않는다(`deploy/README.md`).

1. 관리자 초대 코드를 만든다: `C="docker compose --env-file .env.prod -f docker-compose.prod.yml"; $C run --rm migrate node dist/src/access/access-cli.js invite create --label "관리자" --days 14`
2. `https://<도메인>/signup?invite=<코드>`로 **`BOOTSTRAP_ADMIN_USER_ID`와 같은 로그인 ID**로 가입하고 로그인해 조직을 한 번 만든다.
3. 구성원용 초대 코드를 만들어 전달한다. 1의 코드는 한 번 쓰면 끝이다: `$C run --rm migrate node dist/src/access/access-cli.js invite create --label "팀" --max-uses 5 --days 14`. 구성원은 이 코드로 가입한 뒤 조직 페이지의 대기 화면에서 **연결 코드**를 만들고, 관리자가 등급(admin·editor·contributor·viewer)을 정해 추가한다. 연결 코드는 15분 동안 한 번만 쓸 수 있으니 같은 시간에 모여서 한다. 자세한 설명: [`README_DOCKER.md`](../../README_DOCKER.md#조직과-등급).
4. 서버 AI를 쓰면 관리자가 **AI 설정** 화면에서 제공자·모델·키·월 토큰 상한을 저장하고 연결을 시험한다. 상한은 승인받은 금액에 맞춘다. 사람마다 하루 30회, 한 달 50만 토큰이 기본 한도다(`QUOTA_*`).

## 5. 열기 전에 확인(서버에서)

```bash
curl -s https://<도메인>/healthz        # nginx가 고정 응답을 주는 경로라 API 상태는 보지 못한다
curl -s https://<도메인>/v1/health      # API 상태
curl -s https://<도메인>/.well-known/oauth-authorization-server/v1/mcp-oauth   # 200, token_endpoint와 S256
curl -s https://<도메인>/.well-known/oauth-protected-resource/v1/mcp           # scopes_supported = 설정한 범위의 합집합
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<도메인>/v1/mcp        # 토큰 없이 401
sudo /opt/vanillameta/deploy/egress-guard.sh status    # DROP 규칙이 나와야 한다. not applied면 송신 차단이 꺼져 있다
```

사내 CA·내부 CA를 쓰면 `curl`에도 `--cacert <루트 인증서>`가 필요하다. 그다음 관리자 계정으로 **실제 AI 클라이언트 하나**를 연결해 본다(아래).

마지막으로 백업을 만들고 복원해 본다. 통과하기 전에는 팀에 열지 않는다.

```bash
cd /opt/vanillameta/deploy
sudo ./backup.sh        # 그동안 api가 잠시 멈춘다
sudo env BACKUP_PASSPHRASE_FILE=<서버 밖 사본으로 만든 파일> ./restore-drill.sh /var/backups/vanillameta/vanillameta-<시각>.tar.enc <API_IMAGE>:<IMAGE_TAG>
grep '^CONFIG_SECRET_KEY=' .env.prod | sha256sum      # 서버 밖 사본에서도 같은 값이 나와야 한다
echo '17 3 * * * root /opt/vanillameta/deploy/backup.sh >> /var/log/vanillameta-backup.log 2>&1' | sudo tee /etc/cron.d/vanillameta-backup
```

복원 훈련은 백업 암호와 자료만 확인한다. `CONFIG_SECRET_KEY`는 쓰지 않으므로 따로 비교한다. 이 값을 잃으면 저장한 AI 키와 소스 비밀번호를 풀 수 없다.

## 6. 팀원이 연결하는 방법(Claude Code)

```bash
claude mcp add --transport http --client-id claude-code --callback-port 8765 vanillameta https://ai.company.internal/v1/mcp
```

열린 승인 화면에서 허용할 권한을 고른다(읽기는 기본 선택, 쓰기·삭제는 기본 해제). 대시보드를 만들려면 `sources:read`와 `dashboards:read`·`dashboards:write`를 함께 승인한다. 쓰는 방법은 [사용자 매뉴얼의 MCP 페이지](../user-manual/site/mcp.md)에 있다.

- 아티팩트를 만들려면 `artifacts:read`·`artifacts:write`를 승인한다.
- 연결은 최대 8시간 뒤 다시 승인해야 한다. 연결 해제는 아티팩트 목록의 **외부 AI 연결**에서 한다.
- AI는 **본인 계정의 등급과 소유**를 넘지 못한다. 대시보드를 만들려면 본인 소유 소스와 그 소스의 저장 지표가 필요하다. **대시보드의** 쓰기·삭제는 `contributor` 이상이다(보고서 댓글은 viewer도 쓸 수 있다).
- **AI가 읽은 집계 값은 그 AI 제공자에게 전달된다.** 사내 정책에서 허용되는지 먼저 확인한다.

## 7. 운영 중 알아 둘 것

- 백업(`deploy/backup.sh`, 암호화)과 키 보관(`.env.prod`의 `CONFIG_SECRET_KEY`와 백업 암호를 서버 밖에)은 `deploy/README.md`를 따른다.
- 업데이트는 `release.sh`(사전 백업 → migrate → 헬스 확인)로 한다. API에 종료 신호 처리가 없어 재시작 때 처리 중인 요청이 끊긴다.
- 롤백하려면 되돌릴 버전이 모르는 scope를 **먼저 클라이언트 설정에서 제거**한다. 남아 있으면 이전 버전이 설정을 거부해 `/v1/mcp` 전체가 503이 된다.
- 한 번에 여러 사람이 같은 서버에서 AI로 쓸 때의 동시 요청 경쟁은 시험하지 않았다. 사용자별 한도(쓰기 분당 20회, 생성 시간당 10개, 삭제 분당 10회, 미리보기 분당 10회)는 서버 메모리 기준이라 인스턴스 하나를 전제한다.
- 데이터를 가진 사람은 관리자를 거치지 않고 동료에게 그 데이터를 볼 권한을 줄 수 있다. 아티팩트의 공유 화면이나 데이터 화면의 「볼 수 있는 사람」에서 주고, 데이터 화면에서 회수한다. 공유 권한이 있는 등급(`editor` 이상)만 줄 수 있고, 받은 사람은 데이터 전체를 본다.
- 사내 DB 연결의 "암호화(TLS) 사용"은 오가는 내용을 암호화하지만 서버 인증서를 확인하지 않는다. 연결된 곳이 정말 그 DB인지는 보증하지 않으므로 믿을 수 있는 내부 네트워크에서만 쓴다.
- CloudWatch 지표는 AWS Lambda 밖에서는 `CLOUDWATCH_METRICS_ENABLED=true`일 때만 보낸다. `deploy/docker-compose.prod.yml`은 이 값을 전달하지 않으므로 이 스택에서는 보내지 않는다.

## 8. 2주 동안 써 보기

한 팀 5명이 2주 동안 쓴 뒤 [목표](../goals.md)의 기준 숫자를 정한다. 시작한 날과 끝나는 날에 한 번씩 잰다. 읽기만 하고 합계만 나온다.

```bash
cd /opt/vanillameta/deploy
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -f -' < ../scripts/measure-goals.sql
```

- 멈추고 고칠 것: 다른 사람의 자료가 보임, 게시하지 않은 내용이 공개 링크에 보임, 복원 실패.
- 지켜볼 것: `/v1/health`, `docker compose ps`, 백업 로그, AI 제공자의 청구 화면.

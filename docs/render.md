# Render Free에 Notion Web Reader 배포하기

한 워크스페이스에서 무료 웹 서비스 한 개를 실행하고 UptimeRobot Free로 5분마다 HTTP 상태를 확인합니다. AWS, 별도 데이터베이스, 자체 도메인, 유료 모니터는 필요하지 않습니다.

| 어디에 입력하나요? | 입력할 값 |
|---|---|
| Render의 환경 변수 `MCP_PATH` | `/mcp/<무작위 48자리>` |
| Render의 Health Check Path | `/health` |
| UptimeRobot의 HTTP(S) 모니터 | `https://<실제 호스트>/health` |
| ChatGPT의 MCP 서버 URL | `https://<실제 호스트>/mcp/<무작위 48자리>` |

꺾쇠 부분은 실제 값으로 바꿉니다. **UptimeRobot에는 공개 상태 확인 주소만 입력하세요.** MCP 주소를 가진 사람은 누구나 읽기 도구를 쓸 수 있습니다.

## 1. 무료로 운영할 조건 확인

- [Render의 무료 플랜 문서](https://render.com/docs/free)에서는 테스트 및 취미 프로젝트 용도로 안내합니다. 중요한 운영 서비스에 쓸 가용성 보장은 없습니다.
- [Render FAQ](https://render.com/docs/faq)에 따르면 결제수단이 있으면 무료 인스턴스만 써도 초과 요금이 생길 수 있습니다. **Hobby 워크스페이스에 결제수단이 없고 서비스의 Compute Plan이 Free일 때만** 이 가이드를 진행하세요. 카드 등록을 강제하는 화면이 나오면 등록 전에 멈추세요.
- [Render의 절전 설명](https://render.com/articles/do-render-apps-sleep-or-have-cold-starts)에는 종일 핑을 보낼 때의 사용 시간이 나옵니다. [허용 사용 정책](https://render.com/acceptable-use)은 의도적인 비용 회피와 사용 제한 우회를 금지합니다. 절전 방지만을 위한 상시 핑을 명시적으로 허용한다는 답변은 확인되지 않았습니다. 확답이 필요하면 [Render 지원팀](https://render.com/contact)에 목적과 주기를 알려 확인하세요.
- 같이 사용할 사람의 ChatGPT 웹에서 **Plugins → + → Add custom MCP server** 메뉴나 조직 관리자의 배포 권한을 미리 확인하세요. 서버가 무료여도 모든 ChatGPT 계정에 연결 권한이 보장되지는 않습니다. [OpenAI 연결 안내](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## 2. GitHub에 배포용 코드 준비

Render는 GitHub에 올린 커밋을 가져옵니다. Mac의 프로젝트 폴더에서 Node.js 24로 아래 명령을 실행하세요. 별도 브랜치를 처음 만드는 예입니다. 이미 배포 브랜치가 있으면 그 브랜치에서 진행하세요.

```bash
git status --short
git switch -c codex/render-free
npm test
git add .gitignore .node-version config.json package.json package-lock.json src/ docs/render.md
git add test/server.test.js test/notion.test.js test/web.test.js
git diff --cached --stat
git diff --cached
```

위 목록은 서버와 테스트, 이 가이드를 담습니다. 별도로 작업 중인 Lambda 전용 파일은 배포에 필요 없습니다. 변경 내용을 검토하고 `src/app.js`와 `.node-version`이 포함됐는지 확인하세요. `.env`, `test-links.json`, 실제 비밀 경로, 개인 문서 링크 등은 올리지 마세요. 검토를 마쳤으면 아래 명령을 실행합니다.

```bash
git commit -m "Prepare Notion Web Reader for Render with HTTP health checks"
git push -u origin codex/render-free
```

GitHub에서 해당 브랜치를 선택해 파일을 확인하세요. 비공개 저장소로도 배포할 수 있습니다.

## 3. Render 가입과 저장소 연결

1. [Render 가입](https://dashboard.render.com/register)에서 저장소에 접근 가능한 GitHub 계정으로 로그인하고, 요청받으면 이메일 인증을 마칩니다.
2. **Hobby** 워크스페이스에서 **Billing**을 열고 결제수단과 기존 서비스 사용량을 확인합니다. 31일 내내 가동할 경우 다른 무료 웹 서비스에 쓸 수 있는 시간은 6시간뿐입니다.
3. **+ New → Web Service → Git Provider → GitHub**를 선택합니다. 저장소 접근 권한을 묻는 화면에서는 가능하면 **Only select repositories**로 이 저장소만 선택합니다.
4. `notionwebreader`를 선택합니다. 목록에 없다면 계정 설정의 **Git Deployment Credentials → Add credential**에서 GitHub를 연결한 뒤 다시 확인합니다. [Render 첫 배포 안내](https://render.com/docs/your-first-deploy)

## 4. 웹 서비스 설정

| 항목 | 설정 |
|---|---|
| Name | `notionwebreader` 또는 사용 가능한 고유 이름 |
| Language / Runtime | Node. 저장소의 `.node-version`에서 24.x를 선택합니다 |
| Branch | `codex/render-free` 또는 실제로 푸시한 브랜치 |
| Region | 예를 들어 Singapore |
| Root Directory | 비워 두기 |
| Build Command | `npm ci --omit=dev` |
| Start Command | `npm start` |
| Instance Type / Compute Plan | **Free · $0** |
| Advanced → Health Check Path | `/health` |
| Auto-Deploy | 불필요한 빌드를 줄이려면 **Off** |

다른 유료 리소스나 디스크를 추가하지 마세요. 생성 화면에 설정 항목이 없다면 배포 후 서비스 **Settings**의 **Health Checks** 또는 **Auto-Deploy**에서 설정할 수 있습니다. [웹 서비스](https://render.com/docs/web-services) · [상태 확인](https://render.com/docs/health-checks) · [Node 버전](https://render.com/docs/node-version)

### 배포 버튼을 누르기 전에 비밀 경로 추가

Mac 터미널에서 다음 명령을 한 번만 실행하세요. 무작위 값이 포함된 경로 전체를 화면에 출력하지 않고 클립보드에 복사합니다.

```bash
printf '/mcp/%s' "$(openssl rand -hex 24)" | pbcopy
```

1. 경로를 비밀번호 관리자에 저장합니다. ChatGPT를 연결할 때 같은 값을 사용합니다.
2. Render의 **Environment Variables → Add Environment Variable**에서 이름을 `MCP_PATH`로 정하고 값에 클립보드 내용을 붙여넣습니다. 도메인, 따옴표, 공백, 마지막 슬래시를 덧붙이지 마세요. 마지막 부분이 32자 미만이면 서버가 시작되지 않습니다.
3. 기본 `.onrender.com` 주소를 사용할 때는 다른 환경 변수를 직접 추가할 필요가 없습니다. [Render 기본 변수](https://render.com/docs/environment-variables)를 통해 `RENDER=true`, `PORT`, `RENDER_EXTERNAL_HOSTNAME`이 제공됩니다. 서버는 `0.0.0.0`에 바인딩하고 해당 호스트만 받습니다. `Origin` 헤더가 없는 서버 간 요청은 허용하고, 헤더가 있으면 `ALLOWED_ORIGINS` 목록을 검사합니다.
4. 화면에서 **Free**를 다시 확인한 뒤 **Deploy Web Service**를 누릅니다. 빌드와 시작 로그를 보고 **Live**가 될 때까지 기다립니다.

## 5. 상태 확인 주소 검증

Render 서비스 화면의 실제 HTTPS 주소 뒤에 `/health`를 붙여 브라우저로 엽니다. `ok`가 보이면 서버가 응답하는 상태입니다. 기본 도메인에 접미사가 자동으로 붙을 수 있으니 서비스 화면에서 복사하세요.

| 요청 또는 증상 | 정상 결과 또는 확인할 항목 |
|---|---|
| `GET /health`, `HEAD /health` | HTTP 200. GET은 `ok`, HEAD는 본문이 없습니다 |
| `GET /`, `GET /mcp` | 404가 정상입니다 |
| `GET /health/` | 404입니다. 끝의 슬래시를 지우세요 |
| `POST /health` | 405입니다. 이 경로는 GET과 HEAD만 받습니다 |
| `/health`가 404 | 배포한 브랜치와 커밋, `src/app.js` 포함 여부를 확인하세요 |
| 403 | 실제 호스트 이름과 수동으로 지정한 Host·Origin 허용 목록을 확인하세요. 모든 출처를 허용하지 마세요 |
| 시작 실패 | `MCP_PATH` 형식, Node 24.x, 빌드와 시작 명령, 배포 로그를 확인하세요 |

상태 확인은 MCP 세션을 만들거나 노션을 조회하지 않습니다. 실제 페이지 읽기는 7단계에서 따로 검증합니다.

## 6. UptimeRobot Free에서 5분마다 확인

1. [UptimeRobot 가입](https://dashboard.uptimerobot.com/sign-up/)에서 무료 계정을 만들고, 이메일 인증을 요청받으면 완료합니다. **Free**를 유지하고 결제수단이나 유료 옵션을 추가하지 마세요.
2. 대시보드에서 **+ Add New Monitor**를 누르고 **HTTP(S) / Website**를 선택합니다. 메뉴의 **Ping**은 IP 또는 호스트를 확인하므로 `/health`에 HTTP 요청을 보내는 용도에 맞지 않습니다.
3. **URL**에 방금 `ok`를 확인한 `https://<실제 호스트>/health`를 입력합니다. **Friendly Name**은 `Notion Web Reader`, **Monitoring Interval**은 **5 minutes**, **Alert Contacts**는 본인 이메일을 선택합니다. 나머지는 무료 기본값을 유지하세요.
4. **Create Monitor**를 누르고 **UP** 상태와 응답 시간을 확인합니다. [기본 요청 방식은 HEAD](https://uptimerobot.com/knowledge-hub/monitoring/which-urls-should-you-monitor/)이며 서버가 이를 지원합니다. 유료 메서드 변경 기능이 필요 없습니다.
5. 직접 요청을 보내지 않고 20~30분 뒤 모니터 기록에 여러 번의 성공 응답이 있는지, 새로 접속했을 때 지연이 생기는지 확인합니다. 테스트 중 배포나 재시작이 있었다면 다시 확인하세요.

[UptimeRobot 무료 플랜](https://uptimerobot.com/free-uptime-monitoring/) · [모니터 만들기](https://help.uptimerobot.com/en/articles/11358364-how-to-create-your-first-monitor-on-uptimerobot-quick-setup-guide) · [점검 간격](https://help.uptimerobot.com/en/articles/11360876-what-is-a-monitoring-interval-in-uptimerobot)

Render는 인바운드 트래픽이 15분간 없으면 절전합니다. 외부 HTTP 요청이 5분마다 정상 전달되면 이 조건에 도달하지 않습니다. Render 자체 상태 확인은 배포 및 장애 감지에 사용합니다. 무료 인스턴스의 재시작, 외부 모니터 장애, 장기 장애 시 재점검 간격 증가 등으로 첫 요청이 지연될 수 있습니다.

## 7. ChatGPT에서 연결하고 공유

1. ChatGPT 웹 **Plugins → + → Add custom MCP server**에서 이름을 `Notion Web Reader`로 정합니다.
2. Render의 HTTPS 주소에서 끝의 `/`를 제거하고 4단계에서 저장한 `MCP_PATH` 전체를 한 번 붙입니다. 예를 들어 `https://<실제 호스트>/mcp/<무작위 48자리>` 형태입니다. 전송 방식을 묻는다면 **Streamable HTTP**, 인증은 **No authentication**을 선택합니다.
3. **Create as a plugin**을 누르고 생성한 플러그인을 설치합니다. 도구 목록에 `read_notion_page`가 있는지 확인합니다.
4. 새 대화에서 `@`로 플러그인을 골라 로그인 없이 열리는 공개 노션 주소로 테스트합니다. 예를 들어 “이 링크를 read_notion_page로 읽고 제목과 첫 문단을 알려줘”라고 요청하고 원문과 대조하세요.
5. 신뢰할 수 있는 사람에게만 비공개로 전체 MCP 주소를 전달합니다. 각자 설치하거나 조직 관리자에게 워크스페이스 배포를 요청합니다. [ChatGPT의 권한 안내](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)를 참고하세요.

현재 버전은 사용자별 로그인이나 개별 키 폐기 기능이 없습니다. 주소가 유출되면 Render의 **Environment**에서 `MCP_PATH`를 새로 생성한 값으로 교체하고 재배포한 다음 모든 연결을 갱신하세요. UptimeRobot의 `/health` 주소는 그대로 둡니다. 비밀 주소는 브라우저로 열거나 대화창, 공개 상태 페이지, 이슈, 스크린샷에 넣지 마세요. 애플리케이션이 시작 로그에서 경로를 숨겨도 다른 서비스에서 URL을 기록할 수 있습니다.

## 8. 사용량 확인 및 종료

Render **Billing → Monthly Included Usage**에서 같은 워크스페이스의 전체 사용량을 확인합니다. 아래 수치는 현행 플랜 기준이며 청구액을 보증하지 않습니다.

| 월 한도 | 결제수단이 없을 때 한도 소진 결과 |
|---|---|
| [무료 웹 서비스 750시간](https://render.com/docs/free) | 다음 달까지 워크스페이스의 무료 웹 서비스가 모두 중단됩니다 |
| [Hobby 송신 대역폭 5GB](https://render.com/docs/outbound-bandwidth) | 해당 월의 남은 기간 무료 서비스가 중단됩니다 |
| [Starter 빌드 500분](https://render.com/docs/build-pipeline) | 해당 월의 남은 기간 새 빌드가 중단되고 기존 배포는 유지됩니다 |

2027년 1월에 한 인스턴스가 계속 실행되면 744시간, 2월은 672시간입니다. 5분 주기라면 31일 기준 정기 점검은 8,928회입니다. 실제 MCP 응답과 외부 API로 나가는 요청도 대역폭을 씁니다. 외부 API 호출량이 이례적으로 높으면 Render가 별도로 서비스를 중지할 수 있습니다. 결제수단이 등록되면 대역폭과 빌드 초과 비용이 발생할 수 있습니다.

업데이트할 때 Auto-Deploy가 Off이면 브랜치에 푸시한 뒤 **Manual Deploy → Deploy latest commit**을 선택하세요. 사용을 마치면 UptimeRobot 모니터를 먼저 일시정지하거나 삭제하고, Render에서 해당 서비스만 **Suspend** 처리합니다. 필요 없어진 ChatGPT 연결도 제거하세요.

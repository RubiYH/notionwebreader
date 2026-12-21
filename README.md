# notionwebreader

웹에 게시된(공개) 노션 페이지 주소를 받아 내용을 텍스트로 돌려주는 MCP 서버예요.
ChatGPT 같은 AI에 연결해 두면 "이 노션 읽어줘: (링크)"라고 했을 때 이 서버가 페이지를 읽어 줘요.

노션 공식 API가 아니라, 노션 웹사이트가 쓰는 내부 API를 [notion-client](https://www.npmjs.com/package/notion-client)로 불러요.
그래서 로그인 없이 공개 페이지를 읽을 수 있지만, 노션이 내부 API를 바꾸면 깨질 수 있어요.

**여러 사람이 ChatGPT에서 쓰려면 [Render 무료 배포와 UptimeRobot 설정 가이드](docs/render.md)를 참고하세요.** 가입, GitHub 연결, 비용 확인, 5분 간격 상태 확인, MCP 연결과 종료 방법을 담았어요.

## 실행

Node.js 24에서 확인했어요.

```bash
npm install
npm start          # http://127.0.0.1:3000/mcp
npm test           # 단위 테스트
```

환경 변수로 바꿀 수 있어요. 예: `PORT=4000 MCP_PATH=/mcp/abc123 npm start`

| 환경 변수 | 기본값 | 설명 |
|---|---|---|
| `HOST` | 로컬 `127.0.0.1`, Render `0.0.0.0` | 서버가 수신할 주소. 로컬 기본값에서는 localhost 요청만 받아요 |
| `PORT` | 로컬 `3000`, Render `10000` | Render에서는 플랫폼이 지정한 포트를 사용해요 |
| `MCP_PATH` | 로컬 `/mcp` | 영문, 숫자, `- . _ ~ /`를 사용해요. 대소문자를 구분하며 끝에 `/`를 붙일 수 없어요. Render와 Lambda에서는 마지막 부분이 32자 이상인 임의의 경로가 필수예요 |
| `ALLOWED_HOSTS` | Render에서 `RENDER_EXTERNAL_HOSTNAME` | 포트 없이 쉼표로 구분한 호스트 이름을 입력하면 기본값을 대체해요. Render 외 환경에서 `0.0.0.0`에 바인딩하면 이 목록을 직접 지정해야 Host 검사를 해요 |
| `ALLOWED_ORIGINS` | 없음 | `Origin` 헤더가 있으면 목록에 정확히 일치하는 값만 받아요. 예를 들어 `https://example.org,http://localhost:6274`처럼 써요. 경로, 끝의 `/`, 와일드카드는 허용하지 않아요 |

서버끼리 통신할 때처럼 `Origin`이 없으면 이 검사를 통과해요. 헤더가 있는데 목록을 비워 두면 403을 반환해요.
이 설정은 브라우저의 CORS 권한을 추가하지 않아요. 서버 간 연결에는 CORS를 켤 필요가 없어요.

로컬과 Render에서 `GET /health`는 `ok`를, `HEAD /health`는 본문 없이 200을 반환해요.
진행 중인 서버의 HTTP 응답만 확인하며 노션이나 MCP 도구를 호출하지 않아요.
Lambda에서는 이 공개 경로를 열지 않아요. 로컬에서 기존에 `MCP_PATH=/health`로 지정했다면 그 경로는 MCP에만 사용해요.

### localhost에서 확인하기 (MCP Inspector)

```bash
# 도구 목록
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3000/mcp --transport http --method tools/list

# 페이지 읽기
npx @modelcontextprotocol/inspector --cli http://127.0.0.1:3000/mcp --transport http \
  --method tools/call --tool-name read_notion_page \
  --tool-arg "url=https://<이름>.notion.site/<페이지ID>" --tool-arg "recursive=true"
```

### 실제 링크로 확인하기

```bash
cp test-links.example.json test-links.json   # 링크 넣기 (git에는 안 올라감)
npm run test:live
```

`test-links.json`의 링크를 하나씩 읽고, 링크마다 문서 수, 토큰 수, 표시 개수를 한 줄씩 보여줘요.
형식: `{ "name": "종류를 알아볼 이름", "url": "…", "recursive": true }`

ChatGPT는 인터넷 쪽에서 접속하기 때문에 localhost에는 닿지 않아요.
ChatGPT로 써 보려면 클라우드에 올리거나 터널로 공개 주소를 열어야 해요. [Render에 올리기](docs/render.md)를 참고하세요.

## 도구: `read_notion_page`

| 입력 | 설명 |
|---|---|
| `url` | 웹게시된 노션 페이지 주소 |
| `recursive` | 기본 `false`. `true`면 다른 노션 페이지 링크를 따라가 함께 읽음 |
| `read_external_links` | 기본 `false`. `recursive`가 `true`일 때만 적용. `true`면 허용 목록에 있는 노션 외 웹사이트(GitHub 등)도 열어서 읽음. `false`면 그 링크는 그대로 남겨서, 필요하면 AI가 직접 열게 함 |

- 결과는 `[문서 1]`, `[문서 2]` … 로 나뉘고, 각 문서 끝에 링크·임베드·이미지 목록이 붙어요.
- `recursive: true`일 때
  - 깊이 2까지 읽어요 (처음 페이지 → 1단계 → 2단계).
  - 1단계 링크를 모두 읽은 뒤 2단계로 내려가요.
  - 따라가는 링크: 다른 노션 페이지(멘션, 페이지 링크, 하위 페이지, 임베드, 본문 속 노션 주소, 데이터베이스 행 페이지의 속성 속 링크). `read_external_links: true`면 허용 목록에 맞는 웹사이트도.
  - 웹사이트를 열었는데 글자가 하나도 없으면(예: Figma처럼 JavaScript로만 그리는 페이지) 문서로 만들지 않고 `[읽지 못함: 내용 없음]`으로 표시해요.
  - 따라가지 않는 것: 노션이 아닌 웹사이트 안의 링크, 데이터베이스 각 행 페이지(표로만 보여줌).
- 링크 옆 표시

| 표시 | 뜻 |
|---|---|
| `→ [문서 N]` | 그 링크의 내용이 문서 N에 있음 |
| `[↩ 문서 N, 이미 읽음]` | 앞에서 이미 읽은 페이지라 다시 읽지 않음 |
| `[읽지 못함: 이유]` | 읽으려 했지만 실패 (예: `HTTP 403`) |
| `[읽지 않음: 토큰 한도]` | 토큰 한도 때문에 읽지 않음 |
| `[읽지 않음: 시간 한도]` | 시간 한도 때문에 읽지 않음 |

## 설정: `config.json`

```json
{
  "maxTokens": 20000,
  "timeLimitSeconds": 30,
  "allowlist": [
    "^https://(www\\.)?github\\.com/",
    "^https://(www\\.)?figma\\.com/"
  ]
}
```

- **`maxTokens`**: 한 번에 돌려주는 결과의 최대 토큰 수예요. ChatGPT와 같은 `o200k_base` 기준으로 세요(다른 AI에선 조금 다를 수 있어요).
  - 다음 페이지를 넣으면 한도를 넘는 순간 더 읽지 않고 멈춰요.
  - 처음 페이지 하나만으로 넘으면 한도 지점에서 자르고 `…(여기서 잘림)`을 붙여요.
- **`timeLimitSeconds`**: 한 번 요청에 쓰는 최대 시간(초)이에요.
  - 넘으면 더 읽지 않고, 그때까지 읽은 내용을 돌려줘요.
  - 처음 페이지조차 이 시간 안에 못 읽으면 에러를 돌려줘요.
  - 서버가 연결 종료를 감지하거나 제한 시간에 도달하면 진행 중인 노션·웹 요청에 취소 신호를 보내요. Lambda의 버퍼링 계층이 연결 종료를 전달하지 않으면 시간 제한이 적용돼요. 이미 시작한 동기식 HTML 분석과 토큰 계산은 끝날 때까지 시간이 더 걸릴 수 있어요.
- **`allowlist`**: 노션이 아닌 웹사이트 중 따라가도 되는 주소의 정규식 목록이에요.
  - 링크 전체 주소(`https://…`)에 맞춰 봐요.
  - 노션 주소는 목록과 상관없이 항상 따라가요.
  - 리다이렉트로 목록 밖 주소로 이동하면 따라가지 않아요.
  - JSON 안이라 정규식의 `\`는 `\\`로 써야 해요.
  - **도메인 뒤에 `/`까지 꼭 넣으세요.** `^https://github\\.com`처럼 끝나면 `https://github.com.evil.com/`도 맞아버려요.
  - `https://아이디:비번@…` 모양의 주소는 패턴과 상관없이 따라가지 않아요.
  - 예: Figma 임베드 주소(`embed.figma.com`)까지 허용하려면 `"^https://([a-z]+\\.)?figma\\.com/"`.
- `maxTokens`는 100 이상이어야 해요.

설정을 고친 뒤에는 서버를 다시 켜야 반영돼요.

## 알려진 한계

- JavaScript로 화면을 그리는 웹사이트는 읽을 수 없어요. Figma 링크가 그래서 `[읽지 못함: 내용 없음]`으로 나와요.
- 웹페이지는 2MB까지만 받아요. 외부 웹은 리다이렉트를 포함해 15초, 노션은 개별 HTTP 요청마다 15초로 제한해요. 노션 클라이언트의 자동 재시도는 꺼져 있어요.
- 토큰 수는 띄어쓰기 없는 긴 글(중국어 등)을 짧게 나눠 세기 때문에 실제보다 아주 조금(1% 이내) 많게 나와요.
- 이미지는 노션이 주는 임시 다운로드 주소로 보여줘요. 시간이 지나면 만료돼요.
- 서버 접속 인증은 없어요. 공개할 때는 `MCP_PATH`를 비밀 경로로 바꿔서, 주소를 아는 사람만 쓰게 하세요.

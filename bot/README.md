# 디스코드 사이트 봇

디스코드 채널에 하고 싶은 수정을 쓰면 Claude 가 사이트 저장소를 고치고, 바뀐 내용과
**사이트에 배포** 버튼을 디스코드에 올립니다. 누군가 버튼을 누르면 1~2분 뒤
krakenclimb.com 에 반영됩니다.

```
디스코드 채널에 글 ─▶ 봇이 스레드를 열고 Claude 에게 전달
                         │
                         ▼
            Claude 가 저장소 복사본을 고치고 패치를 만듦  (저장소에 쓸 권한 없음)
                         │
                         ▼
     봇이 변경 제안(PR)을 만들고 디스코드에 변경 내용 + [사이트에 배포] [취소]
                         │  사람이 버튼을 누름
                         ▼
          main 에 병합 → GitHub Pages 자동 배포 → "✅ 사이트에 반영됐어요"
```

## 쓰는 법

1. 사이트 수정 채널에 하고 싶은 것을 씁니다.
   > 12월 26일 토요일 7시에 더클라임 신림 볼더링 정모 일정 넣어줘
2. 봇이 그 글에 스레드를 열고 대답합니다. 모호하면 되묻습니다.
3. 다 고치면 변경 내용과 버튼이 올라옵니다.
   - **🚀 사이트에 배포**: 사이트에 반영합니다. 1~2분 뒤 결과를 알려 줍니다.
   - **취소**: 제안을 버립니다. 사이트는 그대로입니다.
   - 배포 전에 "제목은 그대로 두고 시간만 19:30 으로" 처럼 이어서 말하면 제안이 고쳐집니다.
4. 같은 주제는 같은 스레드에서 이어서, 새 주제는 채널에 새 글로 시작하세요.

- **사진**: 스크린샷을 같이 올리면 Claude 가 봅니다. ("이 부분 글씨가 잘려요")
  갤러리 사진은 지금처럼 구글 포토 앨범에 올리세요.
- **멈추기**: 스레드에 `중지` 라고 쓰면 하던 일을 멈춥니다.
- **확인 요청**: Claude 가 드물게 "이 작업을 해도 될까요?" 하고 [허용] [거절] 을 물을 수 있습니다.
- **되돌리기**: "방금 바꾼 거 되돌려줘" 라고 하거나, GitHub 에서 해당 커밋을 Revert 하세요.
- 질문만 해도 됩니다. ("지금 회비 얼마로 돼 있어?")

봇이 고치지 않는 것: 배포 설정(`.github/`), 배포 스크립트(`scripts/`), 봇 자신(`bot/`),
`CLAUDE.md`. 이런 건 GitHub 에서 직접 고칩니다.

## 설치 (관리자가 한 번)

필요한 것: Node.js 22.18 이상, git, 그리고 아래 세 가지 계정 설정.

### 1. 디스코드 봇 만들기

1. [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**
2. **Bot** 메뉴
   - **Reset Token** → 나오는 토큰이 `DISCORD_TOKEN`
   - **Privileged Gateway Intents** 에서 **MESSAGE CONTENT INTENT** 켜기 (안 켜면 글을 못 읽습니다)
3. **OAuth2 → URL Generator**
   - Scopes: `bot`
   - Bot Permissions: View Channels, Send Messages, Create Public Threads,
     Send Messages in Threads, Read Message History, Embed Links, Add Reactions
   - 만들어진 주소로 들어가 동아리 서버에 초대
4. 디스코드에서 사이트 수정용 채널을 만듭니다(예: `#사이트-수정`). 일반 채널과 포럼 채널 모두 됩니다.
   운영진만 보게 하려면 채널 권한으로 막거나, 역할 ID 를 `DISCORD_ROLE_ID` 에 넣으세요.
5. ID 복사: 디스코드 설정 → 고급 → **개발자 모드** 켜기 → 채널(역할) 우클릭 → **ID 복사**

### 2. GitHub 토큰

봇만 저장소에 쓸 수 있고, Claude 는 읽기만 합니다. 봇용 토큰을 하나 만듭니다.

1. GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token
2. Resource owner: 저장소 주인(개인 계정 또는 동아리 조직)
3. Repository access: **Only select repositories** → `climbing_club`
4. Permissions
   - **Contents**: Read and write
   - **Pull requests**: Read and write
   - **Actions**: Read-only (배포 결과 확인용)
5. 만든 토큰이 `GITHUB_TOKEN`

- 봇이 만드는 커밋·PR 은 **토큰을 만든 계정** 이름으로 올라갑니다.
- 조직 저장소라면 조직 설정에 따라 Owner 가 토큰을 승인해야 할 수 있습니다.
- 토큰에는 만료일이 있습니다. 만료 전에 새로 만들어 바꿔 주세요.

### 3. Anthropic API 키

1. [Claude Console](https://platform.claude.com) → **API Keys** → 새 키 → `ANTHROPIC_API_KEY`
2. **Limits** 에서 월 지출 한도를 걸어 두세요. (아래 "비용" 참고)

### 4. Claude 에이전트 등록

에이전트의 지시문과 작업 환경은 `agents/site-editor/` 에 파일로 있습니다.
`ant` (Anthropic CLI)로 한 번 등록합니다. 설치:
[github.com/anthropics/anthropic-cli/releases](https://github.com/anthropics/anthropic-cli/releases)
(맥은 `brew install anthropics/tap/ant`)

```bash
cd bot
export ANTHROPIC_API_KEY=sk-ant-...
ant apply --dry-run -v agents/site-editor/agent.md agents/site-editor/environment.yaml
ant apply agents/site-editor/agent.md agents/site-editor/environment.yaml
```

만들어진 `claude-lock.json` 을 커밋하세요. 봇이 여기서 에이전트 ID 를 읽습니다.

**지시문을 바꾸려면** `agents/site-editor/agent.md` 아래쪽 글을 고치고 `ant apply` 를 다시
실행합니다. 새로 시작하는 대화부터 바뀐 지시문을 씁니다.

### 5. 실행

```bash
cd bot
cp .env.example .env      # 값 채우기
npm ci
npm start
```

`디스코드 봇 ... 준비됨` 이 보이면 채널에 글을 써 보세요.

봇은 **항상 켜져 있어야** 디스코드 메시지를 받습니다. 테스트는 개인 PC 에서 해도 되지만,
계속 쓰려면 작은 서버(메모리 512MB 정도면 충분)에 올리세요. `Dockerfile` 이 들어 있어서
Docker 를 지원하는 곳이면 어디든 올릴 수 있습니다.

```bash
docker build -t kraken-site-bot .
docker run -d --restart unless-stopped --env-file .env -v kraken-bot-state:/app/state kraken-site-bot
```

`state/` 에는 "어느 스레드가 어느 대화인지" 만 저장됩니다. 지워져도 다음 메시지부터 새
대화로 시작할 뿐 고장 나지 않습니다.

## 비용

- 모델은 Claude Opus 5.5 입니다 (입력 100만 토큰당 $4, 출력 100만 토큰당 $20).
  여기에 대화가 실제로 돌아가는 시간만큼 시간당 $0.08 이 더해집니다.
- 일정 추가나 문구 수정 같은 작은 일은 한 건에 대략 수백 원 정도로 예상합니다.
  실제로 재 본 값은 아니니 처음 몇 주는 Console 의 사용량을 확인해 주세요.
- 스레드 하나가 쓸 수 있는 금액은 `SESSION_BUDGET_CENTS` (기본 $3)로 막혀 있습니다.
  한도에 닿으면 봇이 알려 주고, 다음 메시지부터 새 대화로 시작합니다.
- 비용을 더 줄이려면 `agent.md` 의 `effort` 를 `low` 로 내리거나, 모델을 `claude-sonnet-5-5`
  로 바꾸고 `ant apply` 하세요. 복잡한 디자인 수정은 품질이 떨어질 수 있습니다.

## 안전장치

- Claude 는 저장소를 **읽기만** 합니다. 사이트에 반영하는 건 봇이고, 사람이 버튼을 눌러야 합니다.
- 버튼을 누른 뒤에 제안이 바뀌었으면 배포되지 않습니다. 항상 마지막 제안 버튼을 누르세요.
- 봇이 만든 모든 변경은 GitHub 에 PR 과 커밋으로 남아서 Revert 로 되돌릴 수 있습니다.
- Claude 가 쓰는 작업 컨테이너는 GitHub 말고는 인터넷에 나가지 못합니다.

## 문제 해결

| 증상 | 확인할 것 |
| --- | --- |
| 봇이 대답을 안 함 | MESSAGE CONTENT INTENT 를 켰는지, `DISCORD_CHANNEL_ID` 가 맞는지, 봇에 스레드 권한이 있는지 |
| "사이트 관리 역할이 있는 사람만" | `DISCORD_ROLE_ID` 의 역할이 그 사람에게 있는지 |
| 버튼을 눌렀는데 "GitHub 403" | 토큰 권한(Contents·Pull requests 쓰기), 만료 여부 |
| "배포 결과를 확인하지 못했어요" | 토큰에 Actions 읽기 권한이 있는지. 배포 자체는 Actions 탭에서 확인 |
| Claude 가 무엇을 했는지 보고 싶음 | 봇 로그에 찍힌 `platform.claude.com/.../sessions/...` 링크를 Console 에서 열기 |

## 파일

```
bot/
├── agents/site-editor/
│   ├── agent.md          Claude 에게 주는 지시문 · 모델 · 도구 (ant apply 로 등록)
│   └── environment.yaml  Claude 가 작업하는 컨테이너 설정
├── src/
│   ├── index.ts          디스코드: 메시지 받기, 스레드, 버튼
│   ├── agent.ts          Claude 대화 진행 (Managed Agents 세션)
│   ├── github.ts         변경 제안 브랜치 · PR · 배포(병합) · 배포 결과 확인
│   ├── config.ts         .env 읽기
│   └── state.ts          스레드 ↔ 대화 연결 기록
├── .env.example
└── Dockerfile
```

코드를 고친 뒤에는 `npm run check` 로 타입 검사를 하세요.

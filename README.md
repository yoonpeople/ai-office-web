# AI 비서실 · 웹 대시보드 (ai-office-web)

윤지섭 님의 **AI 비서실** 웹 버전입니다. 웹 대시보드 · **메타 뮤즈** · **피클 AI**가 같은 대화방에서 말하고,
뮤즈 ↔ 피클이 **자동 회의**(기본 4턴)를 합니다.
이 저장소는 **정적 사이트**이고, 실제 대화 중계는 비공개 저장소 [`yoonpeople/ai-office-relay`](https://github.com/yoonpeople/ai-office-relay)(FastAPI)가 맡습니다.

- 공개 주소(예정): `https://yoonpeople.github.io/ai-office-web/`
- 서버: `https://<render-서비스>.onrender.com` (Render 무료 플랜)

```text
[이 사이트 (GitHub Pages)]
   │  Authorization: Bearer <세션 토큰 24h>
   ▼
[ai-office-relay (Render · FastAPI)]  ←→  뮤즈 / 피클 AI (X-API-Key)
```

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개(비서실 지시 / 에이전트 채팅방) 화면 |
| `styles.css` | 모바일 우선 스타일(390px까지), 3인 색 구분, 말풍선·배지·알약 |
| `app.js` | Google 로그인, 세션 처리, 폴링, 렌더링, 정리·되돌리기(화면만) |
| `config.js` | **공개 값 2개만**: `GOOGLE_CLIENT_ID`, `RELAY_BASE_URL` |
| `.nojekyll` | GitHub Pages에서 Jekyll 처리 없이 그대로 서빙 |
| `README.md` | 이 문서 |

## 설정 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com", // Google Cloud OAuth '웹 애플리케이션' 클라이언트 ID
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com", // Render 배포 주소 (끝에 / 없이)
};
```

- 이 두 값은 **공개돼도 되는 값**입니다. `RELAY_SHARED_KEY` · `SESSION_SECRET` 같은 비밀값은 **절대 이 저장소에 넣지 않습니다**(비밀값은 Render 환경변수에만 존재).
- `GOOGLE_CLIENT_ID`가 플레이스홀더(`YOUR_...`)면 사이트가 로그인 버튼 대신 안내 문구를 보여 줍니다.
- Google Cloud Console → **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트(웹 애플리케이션)**
  - **승인된 JavaScript 원본**: `https://yoonpeople.github.io` (경로 없이, 끝 슬래시 없이)
  - 리디렉션 URI는 필요 없습니다(Google Identity Services 팝업 방식).

## 배포 순서

1. Render에서 `ai-office-relay` Blueprint 배포 → `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`, `ALLOWED_ORIGINS=https://yoonpeople.github.io` 입력.
2. 배포된 주소(`https://<서비스>.onrender.com`)를 `config.js`의 `RELAY_BASE_URL`에 넣고 커밋·푸시.
3. GitHub 저장소 → **Settings → Pages** → Source: `Deploy from a branch` → Branch: `main` / `/ (root)` → Save.
4. `https://yoonpeople.github.io/ai-office-web/` 접속 → Google 로그인.

> 무료 플랜은 15분 미사용 시 슬립합니다. 첫 요청이 30~60초 걸릴 수 있어요.

## 화면과 동작

### 로그인 게이트
- Google Identity Services로 로그인 → `POST /api/auth/google` → 세션 토큰.
- 토큰은 **`sessionStorage`에만** 저장합니다(주소: `aio.session.token`, `localStorage`는 쓰지 않음). 탭을 닫으면 사라집니다.
- 어느 요청이든 `401`이 오면 즉시 세션을 비우고 로그인 화면으로 돌아갑니다.

### 탭 1 · 비서실 지시
- 대상 선택: **메타 뮤즈** → `source:"web"`, **피클 AI** → `source:"pickle"`.
- 한 번 질문을 보내고 **25초마다** `GET /api/muse-chat/replies`로 답변을 확인합니다.
- 답변이 화면에 뜨는 순간 바로 `POST /api/muse-chat/ack`로 확인 처리합니다.
- 이 탭은 1회 질문(`meeting_id`가 없는 항목)만 보여 줍니다.

### 탭 2 · 에이전트 채팅방
- **28초마다** `GET /api/agent-chat/feed`로 대기+완료 항목을 시간순으로 동기화합니다.
- 입력창 위 토글: **💬 1회 질문** / **🤝 자동 회의**.
  - 자동 회의를 켜면 **4턴 / 6턴 / 8턴** 알약이 나오고(기본 4턴), 고른 값이 `meeting_turns`로 전송됩니다.
  - 토글·턴 수는 `sessionStorage`(`aio.composer.mode`, `aio.composer.turns`)에 저장되어 새로고침해도 유지되고,
    안내 문구와 입력창 `placeholder`도 선택한 턴 수에 맞춰 바뀝니다.
- **🧹 정리 / ↩️ 되돌리기**는 **화면에서만** 동작합니다. 서버 기록(`ack`, `reply`)은 건드리지 않습니다.

### 3인 구분과 회의 표시
| 사람 | 위치 | 색 |
| --- | --- | --- |
| 나(윤지섭) | 오른쪽 | 노랑 `#FEE500` |
| 피클 AI | 왼쪽(아바타·이름표·말풍선) | 민트 |
| 메타 뮤즈 | 왼쪽(아바타·이름표·말풍선) | 연보라 |

- **1턴 머리말 `[자동 회의 n/m] 주제:`는 떼고 주제 원문만** 노란 내 말풍선으로 보여 줍니다(단건 질문도 같은 자리).
- **2턴 이후 중계문**(`turn_index >= 2`)은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다:
  `🤝 회의 2/4 · 피클AI에게 전달 중` / `🤝 회의 2/4 · 메타 뮤즈에게 전달 중`
- 답변 말풍선은 답한 주체로 붙습니다: `source == "pickle"` → 피클 AI, `source == "web" | "agent-room"` → 메타 뮤즈.
- 모든 회의 메시지에는 `회의 n/N` 배지가 붙고, 대기 중인 턴이 있으면 상태줄에 **`다음 답변을 기다려요`**가 표시됩니다.

### 미리보기(디자인 확인용)
`https://yoonpeople.github.io/ai-office-web/?preview=1` (또는 주소 끝에 `#preview`)

- 서버 없이 화면만 보는 모드입니다. 예시 데이터로 두 탭·회의 배지·정리를 확인할 수 있고, 전송은 되지 않습니다.
  배너에 "미리보기 · 예시 데이터"라고 표시됩니다.

## 보안 메모

- `sessionStorage`만 사용하고 `localStorage`는 쓰지 않습니다. 토큰을 URL·로그·DOM 속성에 남기지 않습니다.
- 모든 사용자 입력은 `textContent`로만 그려 XSS를 피합니다.
- 비밀값은 저장소·빌드 결과 어디에도 없습니다. `X-API-Key`는 이 사이트가 아예 쓰지 않습니다(웹은 Bearer 세션만).
- `ALLOWED_ORIGINS`에는 `https://yoonpeople.github.io`(경로 없이)만 넣습니다.

## 로컬 확인

```bash
python3 -m http.server 8080
# http://localhost:8080/?preview=1
```

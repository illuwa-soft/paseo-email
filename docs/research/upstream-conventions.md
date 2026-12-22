# 업스트림 `versun/paseo-email`이 받는 변경의 모양

- 조사일: 2026-12-22
- 대상: `versun/paseo-email` `master` HEAD `067aec4` (포크 `illuwa-soft/paseo-email`의 `origin/master`와 같은 커밋)
- 티켓: https://github.com/illuwa-soft/paseo-email/issues/3 (지도 https://github.com/illuwa-soft/paseo-email/issues/1)
- 출처: 업스트림 git 기록, 저장소 파일, GitHub API 읽기 전용 조회, Paseo 공식 문서 `https://paseo.sh/docs/plugins/publishing.md`. 업스트림에는 아무것도 쓰지 않았다.
- 인용 표기: 커밋은 짧은 SHA, 파일은 `경로:줄`(모두 `067aec4` 기준). GitHub API 결과는 실행한 명령을 적었다.

## 결론

1. **외부 기여를 받은 기록이 없다.** PR 0건, 이슈 0건, 기여자 1명이다. 메인테이너가 외부 PR을 어떻게 다루는지(응답 속도, 병합 방식, 요구 사항)는 **관찰된 근거가 없다.** 아래 규약은 모두 메인테이너 자신의 커밋 43개에서 읽은 것이다.
2. 기여 안내 문서도 없다. 따를 수 있는 명시 규칙은 `npm run check` 하나뿐이다.
3. 기능 커밋에 늘 함께 바뀌는 것은 `client/i18n.ts`(en, zh-CN 동시)와 `test/email.test.ts`다. `OVERVIEW*`·`README*`·`package.json` 버전은 주로 릴리스 커밋에서 바뀌고, 스크린샷은 최초 공개 뒤 한 번도 갱신되지 않았다.
4. 새 클라이언트 코드는 React Native 전용이어야 한다. DOM/HTML 토큰과 허용 목록 밖 패키지 import는 `npm run check`에서 실패한다.
5. AI 기능의 선은 "플러그인은 AI API를 직접 호출하지 않는다"이고, 메일 내용이 에이전트 제공자에게 넘어가는 경로는 `OVERVIEW.md`에 적어야 한다. 기본값은 AI 도구 켜짐, `draft_only`, 백그라운드 에이전트 꺼짐이다. 번역 기능이 `background: true` 에이전트를 쓰면 이 기본값과 직접 부딪힌다(5절).

## 1. 외부 PR과 이슈

| 항목 | 관찰 | 출처 |
| --- | --- | --- |
| PR | 0건 (open, closed, merged 모두) | `gh pr list -R versun/paseo-email --state all` → `[]`, `gh api 'repos/versun/paseo-email/pulls?state=all' --jq length` → `0` |
| 이슈 | 0건. Issues 기능은 켜져 있다(`has_issues: true`) | `gh issue list -R versun/paseo-email --state all` → `[]`, `gh api repos/versun/paseo-email` |
| Discussions | 꺼짐(`has_discussions: false`) | `gh api repos/versun/paseo-email` |
| 기여자 | `versun` 1명, 43 커밋 | `gh api repos/versun/paseo-email/contributors` |
| 포크 | 1개(`illuwa-soft/paseo-email`) | `gh api repos/versun/paseo-email/forks` |
| 병합 커밋 | 0개. 43개 모두 부모가 하나인 직선 기록 | `git log --merges` 결과 없음, `git log --format='%h %P'` |
| `CONTRIBUTING`, PR/이슈 템플릿, 행동 강령 | 없음 | `gh api repos/versun/paseo-email/community/profile` → `contributing: null`, `pull_request_template: null`, `issue_template: null` |
| `.github/`, CI 워크플로 | 없음 | 저장소 루트 목록(`gh api repos/versun/paseo-email/contents`), `gh api repos/versun/paseo-email/actions/workflows` → `total_count: 0` |
| 저장소 나이 | 생성 2026-12-18, 마지막 push 2026-12-19. 첫 커밋 `e566e8c`는 2026-12-15 | `gh api repos/versun/paseo-email`, `git log` |

읽는 법:

- 응답 속도와 병합 방식은 **확인할 수 없다.** 표본이 0이다.
- README의 기여 관련 내용은 `## Development` 절뿐이다. `npm install`과 `npm run check`, 디렉터리 배치만 적혀 있다(`README.md:38-49`). 기여를 받는다는 말도, 받지 않는다는 말도 없다.
- CI가 없으므로 `npm run check`는 제출자가 직접 돌리고 결과를 PR 본문에 적어야 메인테이너가 확인 없이 읽을 수 있다.
- 모든 커밋의 커미터가 `Versun`이고 master에 직접 올라갔다. PR을 거친 커밋이 없으므로 병합 방식(merge, squash, rebase)의 선호도 알 수 없다. 직선 기록에 맞추려면 PR 하나를 커밋 하나로 두는 편이 기존 기록과 같은 모양이다(추정).

## 2. 커밋의 크기, 제목 언어와 형식

### 제목 형식 (43개)

| 형식 | 수 | 시기 | 예 |
| --- | --- | --- | --- |
| 영어 명령형 문장, 접두어 없음 | 30 | 2026-12-15, 12-16 일부, 12-17 이후 대부분 | `386df3f` "Reorder mail action toolbars and right-align Star, Export, and Print" |
| `feat:` / `fix:` 접두어 | 7 | 12-15 ~ 12-16에만 | `e566e8c`, `62322a3`, `8d379b5`, `02d889b`, `644f033`, `4beea18`, `a6d7197` |
| 중국어 | 4 | 12-18 오전에만 | `eb3b377`, `fa2464b`, `cfea6e6`, `941af20` |
| `Release vX.Y.Z` | 2 | | `b4eaf55`, `067aec4` |

- 12-17 이후 접두어 형식은 다시 나오지 않는다. `941af20` 뒤의 커밋 16개는 모두 영어 명령형(또는 `Release`)이다.
- 영어 제목은 바뀐 것을 쉼표로 나열한다. 예: `4b8540b` "Add AI email skills, attachment source, settings controls, and security hardening". 동사는 `Add`, `Replace`, `Reorder`, `Harden`, `Align`, `Implement`, `Support`, `Split`, `Move` 등이다.
- 기본값이 꺼져 있으면 제목에 적는다: `ba43684` "Add Unified Folders setting disabled by default".

### 본문

- 본문이 있는 커밋은 5개(영어 `02d889b`, `644f033`, `a6d7197`, 중국어 `fa2464b`, `cfea6e6`)이고, 모두 `Generated with [Devin](https://devin.ai)`와 `Co-Authored-By: Devin ...` 꼬리가 붙어 있다. 나머지 38개는 제목만 있다(`git log --format='%h|%b'`).
- 본문은 "왜"를 적는다. `644f033`은 원인(`typeof === "function"` 검사가 forwardRef 컴포넌트에서 항상 실패)과 회귀 테스트 추가를 한 문단으로 설명한다.

### 크기

- 작은 커밋이 드물다. 릴리스와 아이콘 커밋을 빼면 대부분 수백~수천 줄이다. 예: `50f0b01` +3988/-297, `4b8540b` +4233/-4, `2f2b385` +3318/-181, `b904008` +2360/-274.
- 작은 쪽: `b7b1d68` +15/-8, `644f033` +20/-1, `d69a3c8` +31, `986fe9d` +55/-22.
- 큰 기능은 두 커밋으로 나뉜 적이 있다. 백엔드·계약 먼저, UI 나중이다: `e7a34f9`(Reply-To 백엔드) → `7eb43b9`(Reply-To UI), `0591c9c`(batch IMAP helpers, contracts, i18n) → `50f0b01`(queue, 클라이언트), `fae0b08`(검색, 헬퍼, i18n, 문서) → `4b8540b`(AI 도구).
- 한 커밋이 서버, 계약, 클라이언트, i18n, 테스트를 함께 담는 것이 보통이다(`2f2b385`는 12개 파일).

### 릴리스

- 버전을 바꾼 커밋은 다섯 개뿐이다(`git log -G'"version": "0\.' -- package.json`): 최초 `e566e8c`, 공개 준비 `fa2464b`(v0.1.0), 보안 수정 `cfea6e6`(v0.1.1, nodemailer 취약점), `b4eaf55`(0.1.1 → 0.2.0), `067aec4`(0.2.0 → 0.3.0). 기능이 쌓인 뒤의 버전 올림은 전용 `Release vX.Y.Z` 커밋으로 했다. 두 릴리스 커밋 모두 `OVERVIEW.md`, `OVERVIEW.zh-CN.md`, `README.md`, `README.zh-CN.md`, `package.json`, `package-lock.json` 여섯 파일만 바꾼다.
- 태그는 annotated tag이고 릴리스 커밋을 가리킨다: `v0.1.0` → `fa2464b`, `v0.1.1` → `cfea6e6`, `v0.2.0` → `b4eaf55`, `v0.3.0` → `067aec4` (`git ls-remote --tags upstream`). GitHub Release 객체는 없다(`gh api repos/versun/paseo-email/releases` → 0건).
- 기능 커밋은 `package.json` 버전을 건드리지 않는다(위 다섯 커밋 가운데 기능 커밋은 없다). **외부 PR은 버전을 올리지 않는 것이 기록과 맞는다.**

## 3. 기능 추가에 함께 바뀌는 파일

43개 커밋에서 각 파일이 바뀐 횟수(`git log --name-only`):

| 파일 | 횟수 | 언제 바뀌는가 |
| --- | --- | --- |
| `test/email.test.ts` | 28 | 거의 모든 기능·수정 커밋 |
| `client/i18n.ts` | 23 | 사용자에게 보이는 문자열이 생기는 모든 커밋 |
| `shared/contracts.ts` | 15 | RPC나 설정이 바뀔 때 |
| `OVERVIEW.md` | 7 | 최초, `8ad35f8`, 공개 준비 `fa2464b`, 기능 `45f6145`·`fae0b08`, 릴리스 2회 |
| `OVERVIEW.zh-CN.md` | 5 | 생긴 뒤로는 `OVERVIEW.md`와 항상 같은 커밋 |
| `README.md` / `README.zh-CN.md` | 4 / 4 | 공개 준비, `45f6145`, 릴리스 2회. 항상 함께 |
| `assets/*.png` 스크린샷 | 1 | `fa2464b`에서 추가된 뒤 갱신 없음(`53d15e7`은 아이콘만) |
| `paseo-plugin.json` | 3 | `e566e8c`, `8ad35f8`, `fa2464b` |
| `package.json` | 8 | 의존성 변경과 릴리스. 버전은 릴리스에서만 |

### `client/i18n.ts`: en과 zh-CN은 타입으로 묶여 있다

- `zhCN`의 타입 `EmailMessages`는 `en` 객체의 키에서 만들어진다(`client/i18n.ts:415-421`). zh-CN에 키가 빠지면 `npm run typecheck`가 실패한다. 한쪽만 넣을 수 없다.
- 등록 로케일은 `en`과 `"zh-CN"` 둘뿐이다(`client/i18n.ts:819-824`). 한국어 등 다른 로케일을 더한 기록은 없다.
- 플레이스홀더 불일치는 따로 고친 적이 있다: `b7b1d68` "Align zh-CN batch sync failure i18n placeholders with en and test defineTranslations". 이때 추가한 테스트가 `test/email.test.ts:12960-12967`이다. 새 문자열에 `{{...}}`가 있으면 두 로케일에 같은 이름으로 넣는다.
- AI 설정 문자열 추가도 두 로케일을 같은 diff에 넣었다(`4b8540b`, `6bbfe10`의 `client/i18n.ts` 변경).

### `test/email.test.ts`: 테스트 파일은 하나, UI는 소스 문자열로 검사한다

- 테스트 파일은 `test/email.test.ts` 하나(13541줄, `test(` 158개)와 로더 `test/register.mjs`뿐이다. 실행기는 `node --test`다(`package.json:39`). 새 테스트 파일을 만든 기록이 없다.
- 클라이언트 UI는 렌더링하지 않고 **소스 파일을 읽어 문자열 위치로 검사**한다. 예: `386df3f`가 추가한 `test/email.test.ts:9716-9764`는 `client/MailDetail.tsx`를 읽어 `icon="Archive"`, `icon="FolderInput"` 등의 `indexOf` 순서와 `styles.actionBarTrailing`의 위치를 단언한다. `test/email.test.ts:3857`, `:4312`도 같은 방식으로 "UI가 i18n·서버와 이어져 있는지"를 본다.
- 따라서 `client/MailDetail.tsx`의 액션 줄에 버튼을 더하면 기존 순서 단언(`test/email.test.ts:9727-9746`)을 깨지 않는지 확인해야 하고, 새 버튼에는 같은 방식의 소스 단언 테스트를 더하는 것이 기록과 맞는다.
- 답장·전달 버튼은 `client/MailDetail.tsx:892-914`에 있고 `HeaderActionButton`(`client/MailDetail.tsx:89`)을 쓴다. 라벨은 `showActionLabels = !compact`(`client/MailDetail.tsx:816`)로 좁은 화면에서 숨는다.
- 설정 기본값은 스키마 테스트로 고정되어 있다(`test/email.test.ts:9864-9898`). 설정을 더하면 이 테스트 방식(기존 저장값을 parse 했을 때 새 기본값이 채워지는지)을 따른다.

### `OVERVIEW*`와 `README*`

- 영어와 중국어 판은 항상 같은 커밋에서 바뀐다(`fa2464b`, `45f6145`, `b4eaf55`, `fae0b08`, `067aec4`).
- 기능 커밋이 직접 문서를 고친 예: `45f6145`(PDF → 시스템 인쇄, `OVERVIEW*`와 `README*` 넷 모두), `fae0b08`(AI 도구, `OVERVIEW*`만).
- 문서가 릴리스 커밋으로 미뤄진 예: 폴더 기능(`2f2b385` 등)의 `OVERVIEW`·`README` 문구는 `b4eaf55`에서, AI 도구의 README 표 행은 `067aec4`에서 들어갔다.
- 두 방식이 모두 있으므로, 외부 PR은 `OVERVIEW.md`·`OVERVIEW.zh-CN.md`를 함께 고치는 쪽이 안전하다. 특히 데이터가 어디로 가는지가 바뀌는 기능(번역)은 Paseo 게시 규칙상 `OVERVIEW`에 적어야 한다(5절).
- `OVERVIEW.md`의 구조는 `## What it does`, `## How it works`, `## Setup`, `## Data access, permissions, and limits` 네 절이고, 각 항목은 `- **굵은 제목:** 문장` 모양이다(`OVERVIEW.md:5-31`). README의 기능 목록은 `| **Area** | Capabilities |` 표다(`README.md:25-34`).

### 스크린샷과 `paseo-plugin.json`

- 스크린샷 8장(en 4, zh-CN 4)은 `fa2464b`에서 들어온 뒤 v0.2.0, v0.3.0의 UI 변경에도 갱신되지 않았다. **외부 PR에 스크린샷을 넣을 근거는 기록에 없다.**
- `paseo-plugin.json`의 `media`와 `translations.zh-CN.media`는 실제 파일이 있어야 한다. 없으면 lint가 실패한다(`scripts/check-invariants.mjs:228-245`, `:250-269`). 스크린샷을 건드리지 않으면 이 검사는 영향이 없다.
- `requirements.paseo`는 `>=0.21.3`이다(`paseo-plugin.json:32-34`). README(`README.md:17`)와 OVERVIEW(`OVERVIEW.md:22`)에도 같은 숫자가 적혀 있어, 요구 버전을 올리면 세 곳을 함께 고쳐야 한다. 지도는 올리지 않기로 정했다.

## 4. `scripts/check-invariants.mjs`와 `audit:mobile`이 새 클라이언트 코드에 거는 제약

`npm run check`는 `typecheck && lint && audit:mobile && test` 순서다(`package.json:40`). `lint`는 `scripts/check-invariants.mjs`를 실행한다(`package.json:37`). 이 스크립트는 공개 준비 커밋 `fa2464b`에서 들어왔다.

| 제약 | 내용 | 출처 |
| --- | --- | --- |
| 루트 코드 파일 금지 | 루트에는 `index.client.tsx`, `index.server.ts` 말고 `.ts/.tsx/.js/.jsx/.mjs/.cjs` 파일을 둘 수 없다 | `scripts/check-invariants.mjs:94-101` |
| 클라이언트 import 허용 목록 | `client/`와 `index.client.tsx`는 상대 경로 말고는 `@getpaseo/plugin`, `@getpaseo/plugin/client`, `@getpaseo/plugin/client/ui`, `react`, `react-native`, `@tanstack/react-query`, `zod`만 import 할 수 있다 | `scripts/check-invariants.mjs:106-114`, `:135` |
| 클라이언트 금지 import | `server/` 상대 경로, `node:*`, `@getpaseo/plugin/server*`, `@getpaseo/plugin/client/host` | `scripts/check-invariants.mjs:132-134` |
| `shared/` 중립 | `server/`·`client/`, `node:*`, React, React Native, `@getpaseo/plugin/server*`·`client*`, `@tanstack/*` import 금지 | `scripts/check-invariants.mjs:120-126` |
| 서버 금지 import | `client/` 상대 경로, React, React Native, `@getpaseo/plugin/client*`, `@tanstack/*` | `scripts/check-invariants.mjs:142-144` |
| DOM/HTML 토큰 금지 | `client/web.ts`를 뺀 클라이언트 파일에서 `document.`, `window.`, `localStorage.`, `sessionStorage.`, `navigator.`, `className=`, `onClick=`, HTML 태그(`<div`, `<span`, `<button`, `<p`, `<a` 등), 소문자 닫는 태그 `</[a-z]+>` | `scripts/check-invariants.mjs:167-182` |
| tsconfig | `compilerOptions.lib`에 `DOM`을 넣을 수 없다 | `scripts/check-invariants.mjs:187-191` |
| 런타임 의존성 | `dependencies`가 있으면 `package-lock.json`과 `build: [["npm","ci","--omit=dev","--ignore-scripts"]]`가 있어야 한다 | `scripts/check-invariants.mjs:206-224` |
| OVERVIEW 금지 문구 | `OVERVIEW.md`와 `OVERVIEW.*.md`에 `paseo plugin add`, `npm install`, `npm i`를 쓸 수 없다 | `scripts/check-invariants.mjs:298-309` |

`audit:mobile`(`package.json:38`)은 같은 DOM/HTML 정규식을 `rg`로 `client/`와 `index.client.tsx`에 돌린다(`client/web.ts` 제외). lint와 다른 점 하나: **lint는 주석을 지우고 검사하지만(`scripts/check-invariants.mjs:174`), `audit:mobile`은 주석도 검사한다.** 클라이언트 파일의 주석에 `<div>`나 `window.`를 적으면 `audit:mobile`만 실패한다. 또 `audit:mobile`은 `rg`(ripgrep)가 설치되어 있어야 돈다.

두 기능에 주는 뜻:

- 새 버튼과 번역문 표시는 React Native 컴포넌트(`View`, `Text`, `Pressable`)와 `@getpaseo/plugin/client/ui`만으로 만든다. 웹 전용 API가 필요하면 `client/web.ts`에만 둔다.
- 새 npm 패키지를 클라이언트에 들일 수 없다(허용 목록 7개). 서버 쪽에 런타임 의존성을 더하면 `package-lock.json`이 함께 바뀌어야 한다.
- 정규식의 `<\/[a-z]+>`는 소문자로 시작하는 닫는 태그를 모두 잡는다. JSX 컴포넌트 이름은 대문자로 시작하므로 걸리지 않지만, 문자열 안의 HTML 조각(예: 번역문 HTML을 문자열로 다루는 코드)은 클라이언트 파일에서 걸린다. HTML을 다루는 코드는 `shared/`에 둔다(`shared/html-doc.ts`, `shared/print-html.ts`가 그 선례).
- 이번 조사에서 `npm run check`를 실행하지는 않았다(의존성 미설치). 위 내용은 스크립트 원문에서 읽은 것이다.

## 5. AI 관련 기능에 대한 메인테이너의 입장

### 문구가 바뀐 순서

| 시점 | `OVERVIEW.md`의 AI 항목 | 커밋 |
| --- | --- | --- |
| 공개 준비 (v0.1.0) | "**AI providers:** This plugin does not register agent hooks, does not modify agent prompts, and does not send email contents to AI providers." | `fa2464b` |
| AI 도구 추가 직전 | 위 문장을 지우고 "**AI agent access and safety controls:** When **Enable AI Email Skills** is on, ... `draft_only` (default — ...)"로 바꿈. `What it does`에 "AI email skills and chat attachment source" 항목 추가 | `fae0b08` |
| v0.3.0 | "**Enable AI Email Skills** is on by default with `draft_only` permissions (background agents are off by default)."를 앞에 두고, "Tool results ... and attached email snapshots from these features are passed by Paseo to the AI provider configured for that agent; the plugin itself does not call any AI API."를 추가 | `067aec4` |

- "the plugin itself does not call any AI API" 문장은 기능 커밋이 아니라 **릴리스 커밋 `067aec4`에서** 처음 들어왔다(`git log -S'does not call any AI API' -- OVERVIEW.md` → `067aec4` 하나). 현재 위치는 `OVERVIEW.md:30`이다.
- 이 커밋들에는 본문이 없어 메인테이너가 직접 밝힌 이유는 없다. 다만 Paseo 게시 문서가 같은 내용을 요구한다. `https://paseo.sh/docs/plugins/publishing.md`의 "Your listing page" 절: "Describe where data goes, including prompts and tool results sent to agent providers." 와 "Local storage does not mean data stays on the host." `067aec4`의 추가 문장은 이 요구에 맞춘 공개 문구로 읽힌다(추정: 커밋에 근거 문장은 없다).
- 즉 "AI API를 직접 호출하지 않는다"는 원칙 선언이면서 동시에 **데이터 흐름 공개**다. 메일 내용이 에이전트 제공자에게 가는 새 경로가 생기면 이 항목을 고쳐야 한다.

### 기본값과 그 근거 코드

| 설정 | 기본값 | 출처 |
| --- | --- | --- |
| `aiToolsEnabled` | `true` | `shared/contracts.ts:229` (`4b8540b`에서 추가, 처음부터 `true`) |
| `aiPermissionMode` | `"draft_only"` (`read_only` / `draft_only` / `full`) | `shared/contracts.ts:35`, `:230` |
| `aiAllowBackgroundAgents` | `false` | `shared/contracts.ts:231` |
| `aiAllowedAccountIds` | `[]` | `4b8540b`의 `shared/contracts.ts` 변경 |

- 기본값은 테스트로 고정되어 있다(`test/email.test.ts:9872-9875`).
- 설정을 읽지 못하면 AI 도구를 끈다(fail-closed): `6bbfe10`이 `index.server.ts:46-56`에 `agentTools.configure({ aiToolsEnabled: false })`를 넣었다.
- AI 기능 뒤에는 보안 강화 커밋이 바로 따라왔다: `4b8540b`(제목에 "security hardening") → `6bbfe10` "Harden AI email settings fail-closed, ...". AI 관련 테스트만 6개 이상이다(`test/email.test.ts:10107`, `:10235`, `:10368`, `:10788`, `:10894`, `:11137`).
- 에이전트에게 주는 메일 본문은 숨은 HTML을 지우고 `<untrusted_email_content>`로 감싼다(`OVERVIEW.md:30`).

### 티켓 전제의 정정: "숨은 에이전트 꺼짐"은 "백그라운드 에이전트 꺼짐"이다

- 꺼져 있는 것은 `aiAllowBackgroundAgents`다. 뜻은 "Automations 같은 백그라운드 에이전트에게 `email_*` 도구를 주지 않는다"이다(`OVERVIEW.md:30`, `client/i18n.ts:310-311`).
- 코드: `resolveEffectiveAiMode`는 `isBackground && !config.aiAllowBackgroundAgents`이면 `null`을 돌려준다(`server/agent-tools.ts:158-168`). `null`이면 `agent.open.before` 훅이 도구를 주입하지 않고(`server/agent-tools.ts:981-982`), 도구 실행도 "Email AI tools are disabled for background agents in Email settings."로 막힌다(`server/agent-tools.ts:863-868`). 백그라운드에서는 `full`도 `draft_only`로 내려간다(`server/agent-tools.ts:164-166`).
- **번역 기능과의 충돌:** 지도는 번역을 `agents.create({background: true})`로 만든 에이전트에게 맡기기로 했다. 그 에이전트는 기본 설정에서 `email_*` 도구를 받지 못한다. 번역 에이전트가 메일을 도구로 읽는 설계는 기본값에서 동작하지 않는다. 메일 본문을 프롬프트로 직접 넘기는 설계는 동작하지만, 그러면 사용자가 "백그라운드 에이전트 꺼짐"으로 기대한 경계(백그라운드 에이전트는 메일을 못 본다) 밖으로 메일 내용이 나간다. 이 점은 PR 본문과 `OVERVIEW`에 숨기지 않고 적어야 하고, `aiToolsEnabled`가 꺼져 있을 때 번역 버튼을 어떻게 할지는 다음 티켓에서 정해야 한다.
- 포워딩 기능은 기존 `email-messages` attachment source(`shared/contracts.ts`의 `emailAttachmentSource`, `4b8540b`)와 같은 경로이므로 현재 `OVERVIEW` 문구("attached email snapshots ... are passed by Paseo to the AI provider")가 이미 덮는다. 다만 `aiToolsEnabled`를 끄면 attachment source도 꺼진다고 적혀 있으므로(`OVERVIEW.md:30` 마지막 문장) 버튼도 그 설정을 따라야 문구와 맞는다.

## 6. Paseo 게시 규칙 가운데 PR에 걸리는 것

출처: `https://paseo.sh/docs/plugins/publishing.md` (2026-12-22 읽음).

- `OVERVIEW.md`에는 설치 명령을 쓸 수 없다. 검증기가 `paseo plugin add`, `npm install`, `npm i`를 거부한다("Your listing page" 절). 저장소의 lint가 같은 규칙을 미리 본다(`scripts/check-invariants.mjs:298-309`).
- 번역본은 원문과 함께 고친다. "Other languages" 절: "The overview rules above apply to translations, so update them when `OVERVIEW.md` changes."
- 문체: "Use plain factual language and sentence case." 마케팅 문구, 배지, 변경 기록, 기여·라이선스 절은 넣지 않는다.
- 데이터가 가는 곳을 적는다: "Describe where data goes, including prompts and tool results sent to agent providers."
- Git 플러그인의 갱신은 자동이 아니다. "Plugin registry" 절: "npm releases receive automatic update PRs. Submit Git updates manually with the desired revision." 이 플러그인은 Git 설치(`paseo plugin add git:versun/paseo-email`, `README.md:20`)이므로 등록부 반영은 메인테이너가 따로 하는 일이다. 외부 PR의 범위가 아니다.
- 스크린샷은 "at least one image showing the current interface"만 요구한다. 버튼 두 개를 더했다고 스크린샷을 새로 찍을 의무는 문서에 없다.

## 7. 외부 PR이 맞춰야 할 모양 (종합)

근거가 있는 것:

1. PR 하나는 커밋 하나, 제목은 접두어 없는 영어 명령형 문장으로 바뀐 것을 나열한다(2절).
2. 사용자에게 보이는 문자열은 `client/i18n.ts`의 `en`과 `zhCN`에 같은 키, 같은 플레이스홀더로 넣는다(3절).
3. `test/email.test.ts`에 테스트를 더한다. 서버 동작은 실제 호출로, 버튼 배치는 소스 문자열 단언으로 검사한다. 기존 툴바 순서 단언을 깨지 않는다(3절).
4. `npm run check`를 통과시키고 결과를 본문에 적는다. CI가 없다(1절, 4절).
5. 기능 설명이 바뀌면 `OVERVIEW.md`와 `OVERVIEW.zh-CN.md`를 함께 고친다. 데이터 흐름이 바뀌면 "Data access, permissions, and limits"의 AI 항목을 고친다(3절, 5절, 6절).
6. `package.json` 버전, `package-lock.json`의 버전, 태그, 스크린샷은 건드리지 않는다(2절, 3절).
7. AI API를 직접 호출하지 않고, 기존 AI 설정(`aiToolsEnabled`, `aiPermissionMode`, `aiAllowBackgroundAgents`, `aiAllowedAccountIds`)을 따른다. 새 동작의 기본값은 보수적으로 둔다(5절).

근거가 없어 정하지 못한 것:

- 메인테이너가 외부 PR을 받는지, 얼마나 빨리 답하는지, PR 전에 이슈를 먼저 원하는지.
- 큰 PR 하나를 선호하는지 작은 PR 여럿을 선호하는지. 자기 커밋은 크지만 외부 기여에도 같은 기준인지는 알 수 없다.
- `README.md`·`README.zh-CN.md` 기능 표를 외부 PR이 고치기를 바라는지(메인테이너는 대개 릴리스 커밋에서 고쳤다).
- PR 본문 언어. 최근 커밋 16개가 영어이고 저장소 문서의 기본이 영어이므로 영어로 쓴다(추정).

## 8. PR 본문 틀

제목은 커밋 제목과 같은 형식으로 쓴다. 예: `Add <...> button to mail detail, <...>, and <...>`.
아래 틀에서 빈 칸은 `<!-- 기능 설명 -->`으로 표시한 곳뿐이다. 나머지는 위 규약에서 나온 고정 항목이고, 제출 때 해당하지 않는 줄은 지운다.

```markdown
## What this adds

<!-- 기능 설명: 무엇을 더하는지, 사용자가 화면에서 무엇을 보고 무엇을 누르는지 2~4문장 -->

## Why

<!-- 기능 설명: 어떤 불편을 없애는지 1~2문장 -->

## How it works

<!-- 기능 설명: 버튼 → RPC → Paseo SDK 호출 순서. 쓰는 SDK API 이름 -->

- The plugin itself still does not call any AI API. All agent work goes through Paseo's agent APIs and the provider the user configured.
- No new runtime dependency. `requirements.paseo` stays at `>=0.21.3`.
- Client code is React Native only (no DOM/HTML outside `client/web.ts`) and imports only host-provided packages.

## AI settings and data flow

- Honors the existing AI settings: `aiToolsEnabled`, `aiPermissionMode`, `aiAllowBackgroundAgents`, `aiAllowedAccountIds`.
- When **Enable AI Email Skills** is off: <!-- 기능 설명: 버튼이 숨는지, 비활성인지 -->
- Email content that leaves the plugin: <!-- 기능 설명: 어떤 내용이 어느 에이전트에게, 사용자의 어떤 동작 뒤에 가는지 -->
- Email content passed to an agent is treated as untrusted, in line with the existing `<untrusted_email_content>` boundary.

## Changes

- `client/MailDetail.tsx`: <!-- 기능 설명 -->
- `client/i18n.ts`: new strings in both `en` and `zh-CN` (same keys, same placeholders).
- `shared/contracts.ts` / `index.server.ts` / `server/`: <!-- 기능 설명 -->
- `test/email.test.ts`: <!-- 기능 설명: 더한 테스트 이름 -->
- `OVERVIEW.md` and `OVERVIEW.zh-CN.md`: updated together (**What it does**, and **Data access, permissions, and limits** where the data flow changes).

Not changed on purpose: `package.json` version, tags, screenshots under `assets/`, `README.md` / `README.zh-CN.md` capability table (happy to add a row if you prefer it in this PR).

## Verification

- [ ] `npm run check` passes locally (typecheck, invariant lint, `audit:mobile`, tests). Output: <!-- 결과 한 줄 -->
- [ ] Existing toolbar order test still passes ("MailDetail and SelectedMessagesPane action toolbars order ...").
- [ ] Installed from this branch on Paseo <!-- 버전 --> and checked by hand on desktop: <!-- 기능 설명: 확인한 동작 -->
- [ ] Checked the compact (narrow) layout: <!-- 결과 -->

## Notes for review

- zh-CN strings were written by a non-native speaker. Corrections are welcome.
- This is a single commit on top of `master` at <!-- 기준 SHA -->. I can split or squash it differently if you prefer.
```

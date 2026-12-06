---
name: launch-orchestrator
description: 메인 세션에서 계획 이슈(plan:)를 만들고 계획별 오케스트레이터를 orca agent launch로 띄운다(3단 구조).
argument-hint: "[계획 이슈 번호(없으면 새로 만든다)]"
disable-model-invocation: true
---

# 계획별 오케스트레이터 띄우기

3단 구조(메인 세션 → 계획별 오케스트레이터 → 이슈별 작업자, `docs/agent-workflow.md` 3장)에서 **메인 세션**이 하는 일이다.
인자: `$ARGUMENTS` (계획 이슈 번호. 비어 있으면 1단계에서 새로 만든다)

Orca(여러 Claude Code 세션을 git worktree별로 띄우고 관리하는 데스크톱 앱)를 쓰는 절차다. Orca 없이 진행할 때는 `docs/agent-workflow.md` "Orca 없이 쓰기"를 따른다.

## 1. 계획 이슈

- 대상 작업 이슈가 모두 있는지, 선행 관계(어느 PR이 머지돼야 시작하는지)를 확인한다. 작업 이슈가 없으면 먼저 만든다(`gh issue list --search`로 중복 확인).
- 계획 이슈 번호를 받았으면 `make issue-read N=<번호>`로 읽는다(`gh issue view --comments`는 gh 버전에 따라 실패한다). 없으면 사용자와 대상·순서를 정한 뒤 `gh issue create --title "plan: <요약>"`으로 만든다. 본문 형식:

```markdown
## 계획 (메인 세션 작성, YYYY-MM-DD)
3단 구조 적용(`docs/agent-workflow.md` 3장). 오케스트레이터는 이 이슈를 기준으로 진행하고, 끝나면 결과 댓글을 남기고 이 이슈를 닫는다.

### 대상과 순서 (동시 작업자 2개 이하)
1. 1차: #A(…) + #B(…)
2. 2차: #C(…, #A 머지 후)
3. 배포 요청 여부: (요청하지 않으면 "배포가 필요한 확인은 남은 일로 적는다")

### 사용자 단계
- (판정·확정 입력, 운영 쓰기 승인 등 사용자가 직접 할 일)

### 완료 기준
- 각 이슈 PR 머지, 정리(원격 브랜치·worktree·이슈별 자원), 이슈 닫힘
- 이 이슈에 "## 결과" 댓글: 이슈별 PR·결과·남은 일, 사용자 결정, 측정(오케스트레이터가 받은 알림 수와 종류, CI 재실행 횟수)

### 이미 정한 것
- (메인 세션에서 정한 결정, 충돌 가능성이 있는 파일과 rebase 규칙)
```

## 2. 지시문

- [prompt-template.md](prompt-template.md)를 복사해 `<PLAN>`(계획 이슈 번호), `<ISSUES>`(대상 이슈 목록), `<FIRST_BATCH>`(1차 작업자 이슈), `<USER_STEPS>`, `<DEPLOY>`를 채워 세션 scratchpad(임시 폴더)에 저장한다. 프로젝트 이름·저장소 같은 고정 값은 설치할 때 이미 채워 두었다.
- 직전 계획 이슈가 있으면 그 "## 결과" 댓글을 "먼저 읽기"에 넣는다(교훈 전달).
- 채운 지시문을 사용자에게 보여 주고 확인을 받는다.

## 3. 띄우기

```sh
MAIN=$(git worktree list --porcelain | sed -n '1s/^worktree //p')   # 메인 체크아웃 경로
orca agent launch --agent claude --worktree "path:$MAIN" --prompt "$(cat <지시문 파일>)" --focus --json
```

- 결과의 `outcome`을 확인한다. 응답이 끊겼으면 새로 띄우지 말고 오류에 나온 `--retry-launch <operationId>`로 같은 명령을 다시 보낸다.
- `worker-start`로 띄우지 않는다. 2단 중첩이 되고, 오케스트레이터 알림이 메인 세션을 깨운다(`docs/agent-workflow.md` 8장).

## 4. 띄운 뒤

- 메인 세션은 작업 알림을 받지 않는다. 오케스트레이터는 메인 세션에 메시지를 보내지 않는다.
- 사용자가 결과 확인을 요청하면 `make issue-read N=<PLAN>`으로 "## 결과" 댓글을 읽고, 남은 일·문서 반영을 정리한다.
- 오케스트레이터 탭은 **사용자가 Orca 화면에서 닫는다**. `orca agent launch`로 띄운 채팅 세션은 `orca terminal close`가 `terminal_handle_stale`로 실패한다.

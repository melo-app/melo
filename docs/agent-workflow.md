# 에이전트 작업 흐름

이 프로젝트는 이슈마다 별도 git worktree와 Claude Code 세션을 열어 병렬로 진행한다. 이 문서는 작업 단위, 세션 구조(메인 세션 → 계획별 오케스트레이터 → 이슈별 작업자), 결정 기록 방식, 검증 방식과 그렇게 정한 이유를 적는다. 짧은 규칙은 루트 `CLAUDE.md` "작업 절차"에 있고, 여기에는 근거와 명령을 둔다.

## 1. 작업 단위: 이슈 → 브랜치 → PR → Closing

| 단계 | 하는 일 | 남는 기록 |
|---|---|---|
| 이슈 | `gh issue list --search`로 중복 확인 후 `gh issue create`. 할 일·범위 밖·완료 기준을 적는다 | 이슈 본문 |
| 브랜치 | `main`에서 `<타입>/#<이슈번호>-<짧은-설명>`. 이슈 번호가 포트·DB 분리에도 쓰인다(6장) | 브랜치 이름 |
| 작업 | 작업자 세션이 구현. 설계 결정은 사용자와 직접 정하고 이슈에 "## 결정" 댓글 | 이슈 댓글 |
| PR | `make check` → `/code-review` → 지적별 반영 여부를 본문에. 본문에 `Closes #N` | PR 본문 |
| 머지·정리 | 오케스트레이터가 CI·mergeable 확인 후 머지, `merge-cleanup` 스킬로 정리 | 계획 이슈 "## 결과" |

- 타입 예: `feat`·`fix`·`docs`·`chore`·`refactor`·`test`.
- 이슈는 작게. 한 이슈가 핵심 범위(`docs/core-scope.md`)의 여러 영역에 걸치면 나눈다.
- `main`에 직접 커밋·push하지 않는다. 훅(`guard.py`)이 막는다.

## 2. 세션을 나누는 이유

한 세션에서 계획·조율·구현을 모두 하면 세 가지가 문제가 된다.

- **맥락이 쌓인다.** 계획을 세우고, 작업을 넘기고, 머지 후 정리하는 "사이의 일"이 쌓여, 사용자가 원하는 프로젝트·아키텍처 질문의 자리를 차지한다.
- **알림이 몰린다.** 한 세션이 작업자를 직접 관리하면 작업자 메시지마다 그 세션이 깨어난다. 비용은 대략 **깨어난 횟수 × 그때의 컨텍스트 크기**로 늘어난다.
- **결정이 멀어진다.** 설계 질문이 조율 세션을 거치면 요약되고, 조율 세션이 스스로 답할 여지가 생긴다. 사용자는 작업자의 자세한 설명 대신 요약을 보게 된다.

두 가지 극단을 비교하면:

| | 직접 방식 (사용자가 터미널을 오가며 지시) | 코디네이터 방식 (한 세션이 작업자를 관리) |
|---|---|---|
| 장점 | 메인 세션 부하가 거의 없다. 설계 결정과 코드 설명을 사용자가 직접 받는다 | 머지 순서·rebase·CI 재실행·단계 연결을 대신해 준다. 완료 보고를 한 번 더 검증한다 |
| 단점 | 이슈 사이의 일을 사용자가 직접 챙긴다 | 작업자 메시지마다 메인 세션 토큰이 든다. 결정이 한 단계 멀어진다. 조율 상태가 한 세션에 몰린다 |

역할(계획, 조율, 구현과 결정)을 나누면 두 방식의 장점을 함께 가져갈 수 있다. 그것이 3단 구조다.

## 3. 3단 구조

```
메인 세션 (메인 체크아웃): 계획·질문·문서
  │ 1. 작업 이슈들과 계획 이슈(plan:)를 만들고 오케스트레이터를 띄운다
  ▼
오케스트레이터 (계획마다 1개, 메인 체크아웃, 파일 수정 안 함)
  │ 2. 이슈별 작업자를 띄운다 (계획의 맥락 유지)
  ▼
작업자 (이슈마다 worktree 1개): 구현·PR
    3. 설계 결정은 작업자 채팅에서 사용자와 직접
  ▲
  │ 4. 완료·막힘만 오케스트레이터에 보고 → 오케스트레이터가 머지·정리
  │ 5. 계획 이슈에 결과를 남김 → 메인 세션이 읽고, 사용자가 오케스트레이터 탭을 닫음
```

| 문제 | 3단 구조에서 |
|---|---|
| 메인 세션에 작업 알림과 맥락이 쌓인다 | 작업자 알림은 오케스트레이터가 받는다. 메인 세션은 계획과 결과만 다룬다 |
| 조율 맥락이 계속 커진다 | 오케스트레이터는 계획 하나가 끝나면 종료한다. 맥락이 계획 단위로 끊긴다 |
| 결정에서 한 단계 멀어진다 | 설계 결정은 작업자 채팅에서 사용자가 직접 한다. 오케스트레이터는 대신 답하지 않는다 |
| 이슈 사이의 일을 사용자가 챙긴다 | 머지 순서, rebase, CI 재실행, 완료 검증, 정리를 오케스트레이터가 한다 |

### 역할별 일

- **메인 세션:** 계획 이슈(`plan:`) 작성, 오케스트레이터 지시문 작성과 실행(`/launch-orchestrator` 스킬). 작업 알림을 받지 않는다. 사용자가 요청하면 계획 이슈의 "## 결과" 댓글을 읽고 남은 일·문서 반영을 정리한다.
- **오케스트레이터:**
  - 작업자를 띄운다(Orca: `orca orchestration worker-start --worktree new-top-level --keep-open`). 지시문은 `worker-spec` 스킬의 템플릿으로 쓴다.
  - 머지 순서, rebase 지시, CI 재실행, 완료 검증(PR·CI·증거 확인), 머지, 머지 후 정리(`.claude/skills/merge-cleanup/SKILL.md`)를 맡는다.
  - 배포나 운영 쓰기 승인처럼 사용자가 해야 하는 단계는 자기 채팅에서 요청한다.
  - 설계 질문이 올라오면 대신 답하지 않고 작업자 채팅으로 돌려보낸다.
  - 끝나면 계획 이슈에 "## 결과" 댓글을 남기고 이슈를 닫는다. 메인 세션에 메시지를 보내지 않는다.
- **작업자:** 이슈 하나를 구현하고 PR을 만든다. 설계 결정은 작업자 채팅에서 사용자에게 직접 묻는다. 오케스트레이터에게는 완료(`worker_done`)와 막힘만 보낸다. PR은 머지하지 않는다.

### 스킬

| 스킬 | 누가 | 하는 일 |
|---|---|---|
| `/launch-orchestrator` | 메인 세션(사용자가 호출) | 계획 이슈 형식, 오케스트레이터 지시문 템플릿(`prompt-template.md`), 띄우는 명령 |
| `worker-spec` | 오케스트레이터 | 작업자 지시문 템플릿(읽을 것·규칙·완료 증거) |
| `/merge-cleanup` | 오케스트레이터(지시문에 따라 파일을 읽음) | 머지 확인 → 원격 브랜치 → worktree → 이슈별 자원 → `git fetch --prune` |

`launch-orchestrator`·`merge-cleanup`은 `disable-model-invocation: true`라 Claude가 스스로 불러오지 못한다(부작용이 있는 절차라 사용자가 부르거나 지시문이 가리킬 때만).

## 4. 결정 기록 방식

세션끼리 대화를 모르므로, 다음 세션이 읽을 수 있는 곳에 남긴다.

| 무엇 | 어디에 | 형식 |
|---|---|---|
| 이슈 범위 안의 설계 결정 | 그 이슈 댓글 | `## 결정` + 무엇을, 왜, 버린 대안 |
| 범위 추가 | 그 이슈 댓글 | `## 추가` |
| 계획(대상·순서·사용자 단계·완료 기준) | 계획 이슈 본문 | `launch-orchestrator` 스킬의 형식 |
| 계획의 결과·교훈·측정 | 계획 이슈 댓글 | `## 결과` (다음 계획의 "먼저 읽기"에 넣는다) |
| PR 검사·리뷰 반영 내역 | PR 본문 | `make check` 결과, `/code-review` 지적별 반영 여부와 이유 |
| 프로젝트 전체 규칙이 된 결정 | 루트 `CLAUDE.md` | 짧은 규칙 한 줄(근거는 이슈 번호) |
| 폴더 단위 연쇄 수정 규칙 | 그 폴더 `CLAUDE.md` | "X를 바꾸면 → Y도" |

새 세션은 이슈·PR부터 읽는다(`make issue-read N=번호`, `make pr-read N=번호`). gh 일부 버전(예: Ubuntu 패키지 2.45.0)은 `gh issue view --comments`·`gh pr view`가 classic Projects 지원 종료 오류(`projectCards`)로 실패해서, 필드를 `--json`으로 지정하는 이 타깃을 쓴다(#19).

## 5. 검증 방식

규칙은 가능한 한 기계가 검사하게 옮기고, 사람(사용자)의 확인은 의도와 핵심 범위 이해에 쓴다.

| 층 | 무엇이 | 언제 | 무엇을 막거나 확인하나 |
|---|---|---|---|
| 권한 deny | `.claude/settings.json` `permissions.deny` | Read·Grep 도구 호출마다 | 시크릿 파일 읽기 |
| 훅 | `.claude/hooks/guard.py` (PreToolUse) | Bash·Edit·Write 호출마다 | 생성 파일 편집, 보호 브랜치 커밋·push, 시크릿을 여는 셸 명령(보조) |
| 훅 테스트 | `.claude/hooks/test_guard.py` (`make hooks-test`) | `make check`·CI | 훅 규칙, 시크릿 목록 세 곳(.gitignore·deny·훅) 일치 |
| 로컬 검사 | `make check` (`CHECK_TARGETS` + `hooks-test`) | PR 직전 | 생성 코드 최신 여부, lint, test, build |
| CI | `.github/workflows/ci.yml` | PR·main push | `make check`와 같은 검사 |
| 코드 리뷰 | `/code-review` | PR 직전 | 지적별 반영 여부를 PR 본문에 |
| 완료 검증 | 오케스트레이터 | `worker_done` 후 | PR 본문(검사·리뷰), CI, mergeable. 완료 보고를 그대로 믿지 않는다 |
| 핵심 범위 | 사용자 | 핵심 범위 PR 머지 전 | "코드를 보지 않고 설명할 수 있는가"(`docs/core-scope.md`) |

- 훅은 "예외 없는 규칙"만 담는다. 판단이 필요한 규칙은 CLAUDE.md 문장으로 둔다.
- 훅이 죽거나 시간을 넘기면 막는다(`onFailure: "block"`). 막힌 이유는 `[<프로젝트> 훅 차단] …`으로 Claude에게 보인다.
- 훅의 시크릿 검사는 문자열 검사라 우회할 수 있다. 1차 수단은 deny 규칙과 CLAUDE.md 규칙 자체다.

## 6. 병렬 작업 자원 분리

- 브랜치 이름의 `#N`에서 이슈 번호를 읽어 로컬 포트·DB 이름을 나눈다(`Makefile.harness`). 예: `HARNESS_PORTS := SERVER:8080:18000` → 이슈 12의 server는 18012. `main`(이슈 0)은 기본 포트.
- `make dev-env`로 이 worktree의 값을, `make -s dev-ports ISSUE=N`으로 포트만 확인한다(머지 후 정리에서 실행 중 프로세스 확인).
- 공유 컨테이너(로컬 DB 등)는 메인 체크아웃에서만 띄운다. 이슈별 컨테이너·DB는 이름에 이슈 번호를 넣고, 머지 후 `make issue-clean ISSUE=N`으로만 지운다. 컨테이너 런타임의 전역 prune은 쓰지 않는다.
- 프로세스는 직접 띄운 PID로만 끈다(`pkill` 금지. 다른 worktree의 같은 이름 프로세스까지 끈다).
- 동시 작업자는 2개 정도. 같은 파일을 고치는 이슈는 순서를 정하고, 충돌하면 나중에 머지되는 쪽이 rebase하고 검사를 다시 돌린다.

## 7. 설정과 주의

- **권한 모드:** 작업자·오케스트레이터는 `auto` 권한 모드로 띄운다(사용자 설정 `~/.claude/settings.json`의 `permissions.defaultMode`). `default` 모드면 명령마다 승인 알림이 생기고, 그 알림이 조율 세션을 깨워 토큰과 사용자 시간이 크게 늘어난다. 측정해 보면 비용의 대부분이 작업 대화가 아니라 권한 알림인 경우가 있다.
- **메인 세션 컨텍스트:** 계획을 시작하기 전에 `/clear`하거나 새 세션에서 시작한다.
- **CI 재실행:** `main`에서 이전 실행을 재실행하면 같은 concurrency 그룹(`cancel-in-progress`)의 최신 실행이 취소된다. 재실행 전에 최신 실행부터 확인한다.
- **stacked PR:** base를 `gh pr edit --base main`으로 바꾸면 CI가 돌지 않을 수 있다. main 위로 rebase·push한다.
- **worktree 소실 대비:** 머지 직후 worktree 폴더가 사라진 사례가 있었다(원인 미확인). 운영 단계가 머지 뒤에도 남은 이슈는 단계마다 worktree가 있는지 확인하고, 다시 받기 어려운 무시 파일(`.env.*.local` 등)은 worktree 밖에도 보관한다.

## 8. Orca 명령과 함정

Orca는 여러 Claude Code 세션을 git worktree별로 띄우고 관리하는 데스크톱 앱이다(선택). 안내는 `orca skills get orca-cli`, `orca skills get orchestration`.

- 저장소 등록: `orca repo add`, 이름 확인 `orca repo list`(지시문의 `--repo name:<이름>`).
- 오케스트레이터: 메인 세션이 `orca agent launch --agent claude --worktree path:<메인 체크아웃> --prompt ...`로 독립 세션을 연다. `worker-start`로 띄우면 2단 중첩(작업자가 다시 작업자를 띄움)이 되고, 오케스트레이터의 알림이 다시 메인 세션을 깨운다.
- 작업자: `orca orchestration run-create` → `worker-start --spec ... --worktree new-top-level --repo name:<이름> --name '<브랜치>' --base-branch main --agent claude --keep-open`(run_in_background). 대기는 `check --wait --types worker_done,escalation,question`.
- Orca가 만든 브랜치 이름이 형식과 다르면 작업자가 `git branch -m`으로 바꾼다(지시문에 포함).
- `orca agent launch`로 띄운 채팅 세션은 `orca terminal close`·`rename`이 `terminal_handle_stale`로 실패한다. 오케스트레이터 탭은 사용자가 Orca 화면에서 닫는다.
- `orca worktree rm`은 열린 터미널도 닫는다. 정리 전 머지·미커밋 확인을 먼저 한다(`merge-cleanup` 1단계).

## 9. Orca 없이 쓰기

3단 구조는 도구가 아니라 역할 분담이다. Orca 없이도 같은 규칙으로 진행할 수 있다.

1. 메인 세션: 이슈·계획 이슈를 만든다(`launch-orchestrator` 스킬 1단계의 형식).
2. 이슈마다 worktree를 만든다: `git worktree add ../<저장소>-<N> -b '<타입>/#<N>-<설명>' main`.
3. 새 터미널에서 그 폴더로 가서 `claude`를 실행하고, 첫 메시지로 `worker-spec` 템플릿을 채운 지시문을 넣는다.
4. 조율(머지 순서·rebase·정리)은 사용자가 하거나, 별도 터미널의 오케스트레이터 세션에 `prompt-template.md`를 넣어 맡긴다. 이때 작업자 완료는 PR·CI 상태(`gh pr checks`)로 확인한다.
5. 머지 후 `merge-cleanup` 스킬의 절차를 따르되, Orca 명령 대신 `git worktree remove`를 쓴다.

## 10. 측정 (선택)

방식이 맞는지는 체감보다 측정으로 본다. Claude Code 세션 기록(`~/.claude/projects/` 아래 jsonl)에는 응답마다 사용량(`usage`)과 메시지가 남는다.

- 계획 이슈 "## 결과"에 오케스트레이터가 받은 알림 수와 종류(worker_done·escalation·question), CI 재실행 횟수를 적는다.
- 세션별 입력 토큰 합계와 컨텍스트 크기를 비교하면, 비용이 어느 세션의 어떤 메시지에서 나오는지 보인다.
- 한계(측정 횟수, 이슈 구성 차이, 사용자 대기 시간 포함 여부)를 함께 적는다.

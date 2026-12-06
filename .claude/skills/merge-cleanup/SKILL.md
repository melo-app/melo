---
name: merge-cleanup
description: PR 머지 후 원격 브랜치·작업자 worktree·이슈별 자원을 정리한다(오케스트레이터가 메인 체크아웃에서 실행).
argument-hint: "[이슈 번호] [PR 번호]"
disable-model-invocation: true
---

# 머지 후 정리

대상: 이슈 `$0`, PR `$1`(이 파일을 직접 읽었다면 정리할 이슈·PR. 아래 `N`은 이슈 번호). **메인 체크아웃**에서 실행한다. 정리 주체는 계획별 오케스트레이터다(사용자가 `/merge-cleanup`으로 직접 실행해도 같다).
이 스킬은 Claude가 스스로 불러오지 못하게 막혀 있다(부작용이 있는 절차). 오케스트레이터는 지시문에 따라 이 파일을 읽고 따른다.

문제가 없으면 **묻지 않고 끝까지 진행**한다(작업자 터미널 닫기까지). 아래 1단계 확인에서 하나라도 걸리면 지우지 말고 멈춰서 사용자에게 묻는다.

## 1. 확인 (하나라도 걸리면 멈춘다)

```sh
git pull --ff-only                                   # 메인 체크아웃(main)
gh pr view <PR> --json state,mergedAt,headRefName    # MERGED인지, 브랜치 이름
git merge-base --is-ancestor '<브랜치>' origin/main   # 0이면 머지됨(원격 브랜치 기준이면 origin/<브랜치>)
git -C <worktree> status --porcelain                 # 비어 있어야 한다(미커밋 변경 없음)
for p in $(make -s dev-ports ISSUE=N); do lsof -nP -iTCP:$p -sTCP:LISTEN; done   # 이슈 포트에 실행 중 프로세스가 없어야 한다
```

- worktree 경로는 `git worktree list`에서 브랜치로 찾는다.
- 이슈별 자원(컨테이너, `make dev-env ISSUE=N`의 DB 이름 등)이 남아 있으면 4단계에서 지울 대상으로 적어 둔다.

## 2. 원격 브랜치 삭제

```sh
git push origin --delete '<브랜치>'   # 저장소의 "머지 후 브랜치 자동 삭제"가 켜져 있으면 이 단계는 건너뛴다
```

## 3. worktree 정리

1. 지우기 전에 `git -C <worktree> status --porcelain --ignored`로 git에 안 올라가는 파일을 본다.
   - 다시 받기 어려운 파일(수동 다운로드, 실험 결과, `.env.*.local` 같은 설정 등)은 메인 체크아웃의 같은 경로로 복사한다(내용은 출력하지 않는다). 복사 전에 `test -e <메인 체크아웃>/<경로>`로 확인하고, 이미 있으면 덮어쓰지 말고 멈춰서 사용자에게 묻는다.
   - `.venv`·`node_modules`·`__pycache__`·`bin/`·`.cache/` 같은 재생성 가능한 것은 무시한다.
2. 작업자 터미널은 묻지 않고 닫는다. Orca orchestration 작업자면:

```sh
orca orchestration worker-release --dispatch <dispatch-id>
orca worktree rm --worktree path:<worktree> --json   # Orca 기록, git worktree, 머지된 로컬 브랜치를 함께 지운다
```

   Orca를 쓰지 않으면 작업자 터미널을 닫고 `git worktree remove <worktree>`.
3. `git worktree list`로 다시 확인한다(반영이 몇 초 늦을 수 있다). 남았으면 `git worktree prune`, 로컬 브랜치가 남았으면 `git branch -d '<브랜치>'`.

## 4. 이슈별 자원 삭제

- 이슈별 자원만 이름으로 지운다: `make issue-clean ISSUE=N`(Makefile의 `ISSUE_CLEAN_TARGETS`가 부르는 타깃들).
- 컨테이너 런타임의 전역 정리(`docker system prune`·`podman volume prune` 등)는 **쓰지 않는다**(다른 프로젝트 자원까지 지운다).

## 5. 마무리

```sh
git fetch --prune
```

- 이슈가 닫혔는지 확인한다(`Closes #N`으로 자동으로 닫힌다).
- 결과(지운 것, 복사한 무시 파일, 남긴 것과 이유)를 계획 이슈 결과 댓글에 쓸 수 있게 기록해 둔다.

## 주의

- 머지 직후 worktree 폴더가 사라진 사례가 있었다(원인 미확인). 운영 단계가 머지 뒤에도 남은 이슈는 다시 받기 어려운 무시 파일을 미리 worktree 밖에 보관하게 한다.
- 프로세스는 직접 띄운 PID로만 끈다(`pkill` 금지).

"""guard.py 테스트: 실제 훅처럼 입력 JSON을 stdin으로 넣고 종료 코드(2=차단, 0=통과)를 본다.

`make hooks-test`로 실행한다(표준 라이브러리 unittest). 시크릿 관련 입력은 가짜 경로 문자열과
임시 폴더의 빈 가짜 파일만 쓴다. 실제 .env·인증서는 읽지 않는다. git 브랜치 검사는 테스트가
임시 폴더에 만든 빈 git 저장소에서만 한다(프로젝트 저장소는 건드리지 않는다).

guard.py 맨 위 "설정" 상수(PROTECTED_BRANCHES·GENERATED_FILE_PATTERNS·SECRET_HOME_DIRS 등)는
이 파일이 읽어서 예시를 만든다. 시크릿 목록(*.pem·*.p8 등)을 줄이면 해당 예시도 함께 고친다.
MELO는 .env 읽기를 허용한다(루트 CLAUDE.md "시크릿 파일"). EnvAllowedTest·SecretListTest가 이 정책을 고정한다.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
GUARD = os.path.join(HERE, "guard.py")
REPO_ROOT = os.path.dirname(os.path.dirname(HERE))


def load_guard():
    spec = importlib.util.spec_from_file_location("guard", GUARD)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guard = load_guard()
MAIN = guard.PROTECTED_BRANCHES[0]
KEY_DIR = guard.SECRET_HOME_DIRS[0] if guard.SECRET_HOME_DIRS else None


def sample_path(pattern: str) -> str:
    """생성 파일 패턴에 맞는 예시 경로(와일드카드를 글자로 바꾼다)."""
    return "/repo/" + pattern.lstrip("/").replace("*", "x").replace("?", "x")


def run_guard(tool: str, tool_input: dict, cwd: str, home: str | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    if home is not None:
        env["HOME"] = home
    payload = {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": tool_input, "cwd": cwd}
    return subprocess.run(
        [sys.executable, "-I", GUARD], input=json.dumps(payload), capture_output=True, text=True, env=env, check=False
    )


def git_repo(path: str, branch: str) -> None:
    subprocess.run(["git", "init", "-q", "-b", branch, path], check=True)


class GuardTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = os.path.realpath(self._tmp.name)
        self.home = os.path.join(self.tmp, "home")
        os.makedirs(self.home)
        self.addCleanup(self._tmp.cleanup)

    def bash(self, command: str, cwd: str | None = None) -> subprocess.CompletedProcess:
        return run_guard("Bash", {"command": command}, cwd or self.tmp, home=self.home)

    def assertBlocked(self, res: subprocess.CompletedProcess) -> None:
        self.assertEqual(res.returncode, 2, f"차단돼야 함. stderr={res.stderr!r}")
        self.assertIn(guard.BLOCK_PREFIX, res.stderr)

    def assertAllowed(self, res: subprocess.CompletedProcess) -> None:
        self.assertEqual(res.returncode, 0, f"통과돼야 함. stderr={res.stderr!r}")


@unittest.skipUnless(guard.GENERATED_FILE_PATTERNS, "GENERATED_FILE_PATTERNS가 비어 있어 생성 파일 규칙이 꺼져 있다")
class GeneratedFileTest(GuardTestCase):
    def test_edit_generated_blocked(self) -> None:
        for pattern in guard.GENERATED_FILE_PATTERNS:
            path = sample_path(pattern)
            for tool in ("Edit", "Write"):
                with self.subTest(tool=tool, path=path):
                    self.assertBlocked(run_guard(tool, {"file_path": path}, self.tmp))

    def test_windows_separator_blocked(self) -> None:
        path = sample_path(guard.GENERATED_FILE_PATTERNS[0]).replace("/", "\\")
        self.assertBlocked(run_guard("Edit", {"file_path": "C:" + path}, self.tmp))

    def test_other_files_allowed(self) -> None:
        # packages/api-types의 손으로 쓰는 파일(보조 타입·README)은 생성 파일 옆에 있어도 고칠 수 있어야 한다.
        for p in ("/repo/api/openapi.yaml", "/repo/internal/api/generate.go", "/repo/src/main.ts", "/repo/README.md",
                  "/repo/packages/api-types/src/index.ts", "/repo/packages/api-types/README.md"):
            with self.subTest(path=p):
                self.assertAllowed(run_guard("Edit", {"file_path": p}, self.tmp))

    def test_other_tools_allowed(self) -> None:
        path = sample_path(guard.GENERATED_FILE_PATTERNS[0])
        self.assertAllowed(run_guard("Read", {"file_path": path}, self.tmp))


class GeneratedPatternMatchTest(unittest.TestCase):
    """is_generated의 패턴 규칙('/' 없으면 파일 이름, 있으면 경로 끝)을 설정과 무관하게 확인한다."""

    def test_pattern_rules(self) -> None:
        saved = guard.GENERATED_FILE_PATTERNS
        guard.GENERATED_FILE_PATTERNS = ("*.gen.go", "web/src/api/schema.ts")
        try:
            self.assertTrue(guard.is_generated("/repo/internal/oapi/oapi.gen.go"))
            self.assertTrue(guard.is_generated("/repo/web/src/api/schema.ts"))
            self.assertTrue(guard.is_generated("web/src/api/schema.ts"))
            self.assertFalse(guard.is_generated("/repo/other/src/api/schema.ts.bak"))
            self.assertFalse(guard.is_generated("/repo/myweb/src/api/schema.ts"))
            self.assertFalse(guard.is_generated("/repo/internal/oapi/generate.go"))
        finally:
            guard.GENERATED_FILE_PATTERNS = saved


class ProtectedBranchTest(GuardTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.main = os.path.join(self.tmp, "main")
        self.feat = os.path.join(self.tmp, "feat")
        git_repo(self.main, MAIN)
        git_repo(self.feat, "feat/#12-x")

    def test_commit_on_main_blocked(self) -> None:
        self.assertBlocked(self.bash('git commit -m "x"', self.main))
        self.assertBlocked(self.bash("git add -A && git commit -m x", self.main))
        self.assertBlocked(self.bash(f"git -C {self.main} commit -m x", self.feat))
        self.assertBlocked(self.bash(f"cd {self.main} && git commit -m x", self.feat))
        self.assertBlocked(self.bash("GIT_AUTHOR_NAME=a git --no-pager commit --amend", self.main))
        self.assertBlocked(self.bash("bash -c 'git commit -m x'", self.main))
        self.assertBlocked(self.bash("bash -euo pipefail -c 'git commit -m x'", self.main))
        self.assertBlocked(self.bash("bash -o pipefail -c 'git commit -m x'", self.main))
        self.assertBlocked(self.bash("bash <<EOF\ngit commit -m x\nEOF", self.main))
        self.assertBlocked(self.bash("nice -n 5 git commit -m x", self.main))
        self.assertBlocked(self.bash("env -u FOO git commit -m x", self.main))
        self.assertBlocked(self.bash("xargs git commit -m x", self.main))

    def test_commit_on_feature_allowed(self) -> None:
        self.assertAllowed(self.bash(f'git commit -m "{MAIN} 브랜치 설명"', self.feat))
        self.assertAllowed(self.bash(f"git -C {self.feat} commit -m x", self.main))

    def test_commit_message_heredoc_allowed(self) -> None:
        cmd = f"git commit -F - <<'EOF'\nfix: {MAIN}에서 git push origin {MAIN} 막기\ncat key.pem\nEOF"
        self.assertAllowed(self.bash(cmd, self.feat))

    def test_push_to_main_blocked(self) -> None:
        for cmd in (
            f"git push origin {MAIN}",
            f"git push origin +{MAIN}",
            f"git push origin HEAD:{MAIN}",
            f"git push origin feat:refs/heads/{MAIN}",
            f"git push --force origin {MAIN}",
            f"git push origin --delete {MAIN}",
            "git push --all origin",
            "git push --mirror origin",
            f"git push -o ci.skip origin {MAIN}",
            f"git push --repo=origin {MAIN}",
            "git push origin 'refs/heads/*:refs/heads/*'",
            "git push origin '*:*'",
            "git push origin :",
            "git -c push.default=matching push origin",
            f"timeout 60 git push origin {MAIN}",
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd, self.feat))

    def test_push_current_branch_on_main_blocked(self) -> None:
        self.assertBlocked(self.bash("git push", self.main))
        self.assertBlocked(self.bash("git push origin", self.main))
        self.assertBlocked(self.bash("git push origin HEAD", self.main))

    def test_push_feature_allowed(self) -> None:
        for cmd in (
            "git push",
            "git push -u origin HEAD",
            "git push -u origin 'feat/#12-x'",
            "git push origin --delete 'chore/#54-harness'",
            f"git push origin feat/#12-{MAIN}-page",
            "git push --force-with-lease origin feat/#12-x",
            "git push origin 'refs/heads/feat/*:refs/heads/feat/*'",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd, self.feat))

    def test_other_git_on_main_allowed(self) -> None:
        for cmd in ("git pull --ff-only", "git fetch --prune", "git status", "git log --oneline -3", "gh pr merge 1 --merge"):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd, self.main))


class SecretTest(GuardTestCase):
    def test_reading_secret_blocked(self) -> None:
        for cmd in (
            "cat key.pem",
            "cat ./certs/server.pem",
            "head -5 AuthKey_ABC123.p8",
            "less ios/dist.p12",
            "openssl pkcs12 -in dist.p12 -info",
            "keytool -list -v -keystore upload.jks",
            "keytool -list -keystore release.keystore",
            "security cms -D -i profile.mobileprovision",
            "base64 -i AuthKey_ABC123.p8",
            "python3 -c 'print(1)' < key.pem",
            "cat *.pem",
            "cat *.p8",
            "echo `cat key.pem`",
            "echo $(cat key.pem)",
            "bash -c 'cat key.pem'",
            "sudo cat key.pem",
            "find . -name '*.pem' -exec cat {} \\;",
            "git show HEAD:key.pem",
            "git add -f AuthKey_ABC123.p8",
            "grep KEY key.pem",
            "grep -f key.pem pattern.txt",
            "grep -e KEY -- key.pem",
            "echo x > key.pem",
            'echo "$(cat key.pem)"',
            'X="$(cat AuthKey_ABC123.p8)"; echo "$X"',
            'gh pr create --title t --body "$(cat key.pem)"',
            'echo "`cat key.pem`"',
            "bash -o pipefail -c 'cat key.pem'",
            "bash <<EOF\ncat key.pem\nEOF",
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd))

    def test_name_only_allowed(self) -> None:
        for cmd in (
            "ls -la key.pem AuthKey_ABC123.p8",
            "ls *.pem",
            "test -f key.pem && echo yes",
            "[ -f upload.jks ] && echo yes",
            "cp /a/wt/AuthKey_ABC123.p8 /b/main/AuthKey_ABC123.p8",
            "mv key.pem key.pem.bak",
            "echo '*.p8' >> .gitignore",
            "find . -name '*.pem'",
            "git check-ignore -v key.pem",
            "git status --porcelain --ignored -- upload.jks",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd))

    def test_not_secret_allowed(self) -> None:
        for cmd in (
            "grep -c pem .gitignore",
            "grep -n 'p8' .gitignore .claude/settings.json",
            "wc -l *",
            "wc -l *.*",
            'gh pr create --title "x" --body "인증서(*.pem·*.p8)는 읽지 않는다"',
            "gh issue comment 54 --body \"$(cat <<'EOF'\n## 결정\ncat key.pem 은 막는다\nEOF\n)\"",
            "make run",
            "git log --grep main",
            'gh issue comment 1 --body "파일: key.pem"',
            'gh pr create --body "\\`make check\\` 통과, `key.pem`은 읽지 않음"',
            "cat <<EOF\ncat key.pem\nEOF",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd))


class EnvAllowedTest(GuardTestCase):
    """MELO는 .env 읽기를 허용한다(값은 출력하지 않는 것이 규칙). 훅이 env를 막지 않는지 고정한다."""

    def test_env_reading_allowed(self) -> None:
        for cmd in (
            "cat .env",
            "cat apps/backend/.env",
            "head -5 apps/web/.env.local",
            "source .env",
            "set -a; . ./.env; set +a",
            "grep -c DB_HOST apps/backend/.env",
            "cut -d= -f1 apps/mobile/.env",
            "cat .env.example",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd))

    def test_env_file_does_not_block_recursive_search(self) -> None:
        open(os.path.join(self.tmp, ".env"), "w").close()  # 빈 가짜 파일
        self.assertAllowed(self.bash("grep -rn foo ."))
        self.assertAllowed(self.bash("rg --no-ignore --hidden foo ."))


@unittest.skipUnless(KEY_DIR, "SECRET_HOME_DIRS가 비어 있다")
class SecretHomeDirTest(GuardTestCase):
    def test_reading_key_dir_blocked(self) -> None:
        for cmd in (
            f"openssl x509 -in ~/{KEY_DIR}/client.pem -noout -text",
            f"ls ~/{KEY_DIR} && cat ~/{KEY_DIR}/key",
            f'cat "$HOME/{KEY_DIR}/x"',
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd))

    def test_name_only_allowed(self) -> None:
        self.assertAllowed(self.bash(f"ls ~/{KEY_DIR}"))
        self.assertAllowed(self.bash(f'gh pr create --body "인증서는 ~/{KEY_DIR}/ 아래"'))

    def test_home_with_secret_key_dir_blocked(self) -> None:
        os.makedirs(os.path.join(self.home, KEY_DIR))
        self.assertBlocked(self.bash("grep -r foo ~"))
        self.assertBlocked(self.bash(f"grep -r foo {self.tmp}"))
        other = os.path.join(self.home, "work")
        os.makedirs(other)
        self.assertAllowed(self.bash("grep -r foo ~/work"))


class RecursiveSearchTest(GuardTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.repo = os.path.join(self.tmp, "repo")
        git_repo(self.repo, "feat/#1-x")
        os.makedirs(os.path.join(self.repo, "internal", "a"))
        os.makedirs(os.path.join(self.repo, "certs"))
        open(os.path.join(self.repo, "internal", "a", "x.go"), "w").close()
        open(os.path.join(self.repo, ".env"), "w").close()  # 빈 가짜 파일
        open(os.path.join(self.repo, "certs", "fake.pem"), "w").close()  # 빈 가짜 파일

    def test_recursive_grep_over_secrets_blocked(self) -> None:
        for cmd in ("grep -rn foo .", "grep -R foo", "grep --recursive foo ./", "grep -d recurse foo .", "grep -rn foo certs"):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd, self.repo))

    def test_recursive_grep_scoped_allowed(self) -> None:
        for cmd in (
            "grep -rn foo internal",
            "grep -rn foo internal/a cmd",
            "grep -rn --exclude='.env*' --exclude='*.pem' foo .",
            "grep -rn --exclude='.env*' --exclude-dir=certs foo .",
            "grep -n foo internal/a/x.go",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd, self.repo))

    def test_partial_exclude_blocked(self) -> None:
        self.assertBlocked(self.bash("grep -rn --exclude='.env*' foo .", self.repo))

    def test_rg_without_gitignore(self) -> None:
        # .gitignore가 없으면 rg가 숨김이 아닌 fake.pem을 읽는다
        self.assertBlocked(self.bash("rg foo", self.repo))
        self.assertAllowed(self.bash("rg foo internal", self.repo))
        self.assertAllowed(self.bash("rg -g '!certs' foo", self.repo))

    def test_rg_with_gitignore(self) -> None:
        with open(os.path.join(self.repo, ".gitignore"), "w") as f:
            f.write(".env\n*.pem\n")
        # rg는 기본으로 숨김 파일과 .gitignore 대상을 건너뛴다
        self.assertAllowed(self.bash("rg foo", self.repo))
        self.assertAllowed(self.bash("rg -n --hidden foo .", self.repo))
        self.assertBlocked(self.bash("rg --no-ignore foo .", self.repo))
        self.assertBlocked(self.bash("rg -uu foo", self.repo))
        self.assertAllowed(self.bash("rg -uu foo internal", self.repo))
        self.assertAllowed(self.bash("rg -uu -g '!.env*' -g '!certs' foo .", self.repo))

    def test_git_grep(self) -> None:
        self.assertAllowed(self.bash("git grep -n foo", self.repo))
        self.assertBlocked(self.bash("git grep --no-index -n foo", self.repo))
        self.assertBlocked(self.bash("git grep --untracked --no-exclude-standard foo", self.repo))
        self.assertAllowed(self.bash("git grep --no-index foo -- internal", self.repo))


class SecretListTest(unittest.TestCase):
    """시크릿 목록이 .gitignore·.claude/settings.json deny·guard.py에서 같은지 검사한다(CLAUDE.md 시크릿 파일)."""

    def setUp(self) -> None:
        with open(os.path.join(REPO_ROOT, ".gitignore")) as f:
            self.gitignore = {line.strip() for line in f}
        with open(os.path.join(REPO_ROOT, ".claude", "settings.json")) as f:
            self.deny = json.load(f)["permissions"]["deny"]

    def test_env_policy(self) -> None:
        # MELO 정책: env 파일은 읽을 수 있지만(deny·훅에 없음) 커밋하지 않는다(.gitignore에 있음).
        self.assertEqual(guard.SECRET_ENV_PATTERNS, (), "MELO는 env 읽기를 허용한다. guard.SECRET_ENV_PATTERNS는 비워 둔다")
        env_denied = [d for d in self.deny if re.search(r"\.env", d)]
        self.assertEqual(env_denied, [], "MELO는 env 읽기를 허용한다. settings.json deny에서 .env 항목을 뺀다")
        for name in (".env", ".env.local", ".env.*.local", ".env.development", ".env.production", ".env.test", ".env.*"):
            with self.subTest(gitignore=name):
                self.assertIn(name, self.gitignore, f".gitignore에 {name}가 없다(env 파일은 커밋하지 않는다)")
        self.assertIn("!.env.example", self.gitignore, ".gitignore에 !.env.example이 없다(예시 파일은 커밋한다)")

    def test_every_secret_pattern_ignored_and_denied(self) -> None:
        for p in guard.SECRET_NAME_PATTERNS:
            with self.subTest(pattern=p):
                self.assertIn(p, self.gitignore, f".gitignore에 {p}가 없다")
                self.assertIn(f"Read(./{p})", self.deny, f"settings.json deny에 Read(./{p})가 없다")
                self.assertIn(f"Read(**/{p})", self.deny, f"settings.json deny에 Read(**/{p})가 없다")

    def test_home_dirs_denied(self) -> None:
        for d in guard.SECRET_HOME_DIRS:
            with self.subTest(dir=d):
                self.assertIn(f"Read(~/{d}/**)", self.deny, f"settings.json deny에 Read(~/{d}/**)가 없다")


class ConfigTest(unittest.TestCase):
    def test_protected_branches(self) -> None:
        self.assertTrue(guard.PROTECTED_BRANCHES, "PROTECTED_BRANCHES가 비어 있다")

    def test_project_name_filled(self) -> None:
        # 자리표시자가 남아 있어도 훅은 동작한다. 채우는 것을 잊지 않게 건너뜀(skip) 이유로 알린다.
        if "{{" in guard.PROJECT_NAME:
            self.skipTest("guard.PROJECT_NAME이 아직 자리표시자다. 프로젝트 이름으로 바꾼다(README 설치 3단계)")


@unittest.skipUnless(guard.RECORD_QUOTE_RE, "RECORD_QUOTE_RE가 None이라 인용 검사 규칙이 꺼져 있다")
class RecordQuoteTest(GuardTestCase):
    """규칙 4: GitHub 기록(이슈·댓글·PR·커밋 메시지)에 사용자 채팅 응답 인용 금지(#87)."""

    QUOTED = '## 결정 (2026-12-11, 사용자 "진행")'

    def write(self, name: str, text: str) -> str:
        path = os.path.join(self.tmp, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return path

    def test_inline_body_blocked(self) -> None:
        q = f"'{self.QUOTED}'"
        for cmd in (
            f"gh issue comment 87 --body {q}",
            f"gh issue comment 87 -b {q}",
            f"gh pr create --title t --body {q}",
            f"gh pr edit 90 --body={q}",
            f"gh pr review 90 --comment -b {q}",
            f"gh issue create --title {q} --body x",
            f"git commit -m {q}",
            "git commit -m '작업자 채팅, \"그대로 진행\"'",
            "gh issue comment 87 --body '사용자: “계획대로”'",
            'bash -c "gh issue comment 87 --body \'사용자 \\"진행\\"\'"',
            f"cd /tmp && gh pr comment 90 --body {q}",
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd))

    def test_heredoc_body_blocked(self) -> None:
        for cmd in (
            f"gh pr create --title t --body \"$(cat <<'EOF'\n요약\n{self.QUOTED}\nEOF\n)\"",
            f"git commit -F - <<'EOF'\n{self.QUOTED}\nEOF",
            f"cat > body.md <<'EOF'\n{self.QUOTED}\nEOF\ngh issue comment 87 --body-file body.md",
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd))

    def test_body_file_blocked(self) -> None:
        self.write("body.md", f"본문\n\n{self.QUOTED}\n")
        for cmd in (
            "gh issue comment 87 --body-file body.md",
            "gh pr create --title t -F body.md",
            f"gh pr comment 90 --body-file={os.path.join(self.tmp, 'body.md')}",
            "git commit -F body.md",
            "gh api repos/o/r/issues/87/comments -F body=@body.md",
            "gh api repos/o/r/issues/comments/1 -X PATCH --input body.md",
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd))

    def test_json_and_stdin_blocked(self) -> None:
        self.write("body.json", '{"body": "## 결정\\n사용자 \\"진행\\""}')
        self.write("b2.md", f"셸 문법 $( 를 설명한다.\n\n{self.QUOTED}\n")
        for cmd in (
            "gh api repos/o/r/issues/1/comments --input body.json",
            "gh api repos/o/r/issues/1/comments --input - <<'EOF'\n{\"body\": \"사용자 \\\"진행\\\"\"}\nEOF",
            "gh api repos/o/r/issues/1/comments -f body='사용자 \"진행\"'",
            "gh api graphql -f query='mutation { addComment(input: {body: \"사용자 \\\"진행\\\"\"}) { clientMutationId } }'",
            "gh issue comment 1 --body-file - <<< '사용자 \"진행\"'",
            "printf '사용자 \"진행\"' | gh issue comment 1 --body-file -",
            "echo '사용자 \"진행\"' > new.md && gh issue comment 1 --body-file new.md",
            "gh issue comment 1 --body-file b2.md",  # 닫히지 않은 $( 뒤도 본다
        ):
            with self.subTest(cmd=cmd):
                self.assertBlocked(self.bash(cmd))

    def test_context_allowed(self) -> None:
        # 디스크에 남은 옛 본문 파일은, 같은 명령이 새로 쓰면 새 내용으로 판단한다
        self.write("body.md", f"{self.QUOTED}\n")
        self.write("ok.json", '{"body": "\\"사용자\\"·\\"채팅\\" 바로 뒤 따옴표"}')
        for cmd in (
            "cat > body.md <<'EOF'\n사용자가 정함\nEOF\ngh issue comment 1 --body-file body.md",
            # 기록 명령과 상관없는 heredoc은 보지 않는다
            f"cat > notes.txt <<'EOF'\n{self.QUOTED}\nEOF\ngit commit -m 'docs: ok'",
            "gh api repos/o/r/issues/1/comments --input ok.json",
            # 조회·검색 gh api는 검색어에 패턴이 있어도 막지 않는다
            "gh api search/issues -f q='사용자 \"진행\"'",
            "gh api -X GET search/issues -f q='사용자 \"진행\"'",
            "gh api -X GET repos/o/r/issues -f q='사용자 \"진행\"'",
            "gh api graphql -f query='query { search(query: \"사용자 \\\"진행\\\"\", type: ISSUE, first: 5) { issueCount } }'",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd))

    def test_allowed(self) -> None:
        self.write("ok.md", "## 결정\n\n무엇을·왜. 사용자가 정함.\n\n예: `## 결정 (날짜, 사용자 \"…\")`는 쓰지 않는다.\n")
        self.write("fence.md", "```text\n## 결정 (날짜, 사용자 \"…\")\n```\n")
        for cmd in (
            "gh issue comment 87 --body-file ok.md",
            "gh pr create --title t --body-file fence.md",
            "gh issue comment 87 --body-file missing.md",
            "gh issue comment 87 --body '사용자가 정함. 버린 대안: 넓은 패턴'",
            "gh pr comment 90 --body '사용자 결정 ([이슈 #68 \"## 결정\"](https://example.com))'",
            "gh pr create --title t --body '예: `## 결정 (날짜, 사용자 \"…\")`'",
            "git commit -m 'docs: 사용자가 정한 규칙'",
            # 낱말 자체를 감싼 닫는 따옴표는 인용이 아니다
            "git commit -m '\"사용자\"·\"채팅\" 바로 뒤 따옴표를 막는다'",
            "gh pr create --title t --body '\"작업자 채팅\"에서 정한 내용'",
            # GitHub 기록을 쓰지 않는 명령은 보지 않는다
            f"gh issue view 87 --json body --jq '.body' | grep '사용자 \"'",
            f"gh issue list --search '{self.QUOTED}'",
            f"grep -nE '(사용자|채팅)[ ,:]*[\"“]' notes.md",
            f"orca orchestration send --body '{self.QUOTED}'",
            f"echo '{self.QUOTED}'",
        ):
            with self.subTest(cmd=cmd):
                self.assertAllowed(self.bash(cmd))


class RobustnessTest(GuardTestCase):
    def test_unbalanced_quote_does_not_crash(self) -> None:
        self.assertAllowed(self.bash("echo 'unterminated"))
        self.assertBlocked(self.bash("cat key.pem 'unterminated"))

    def test_empty_input(self) -> None:
        self.assertAllowed(run_guard("Bash", {}, self.tmp))
        self.assertAllowed(run_guard("Bash", {"command": ""}, self.tmp))

    def test_missing_cwd_dir(self) -> None:
        self.assertAllowed(self.bash("git commit -m x", os.path.join(self.tmp, "nope")))


if __name__ == "__main__":
    unittest.main()

#!/usr/bin/env python3
"""Claude Code PreToolUse 훅: 예외 없는 프로젝트 규칙을 도구 실행 전에 막는다.

stdin으로 훅 입력 JSON(tool_name, tool_input, cwd)을 받아, 막을 때는 이유를 stderr에 쓰고 exit 2,
통과는 exit 0. 이 스크립트가 죽거나(exit 1 등) 시간을 넘기면 설정의 onFailure: "block" 때문에 도구 호출이 막힌다.
표준 라이브러리만 쓴다(설치 없이 로컬·CI에서 실행). 테스트는 test_guard.py, 실행은 `make hooks-test`.

규칙:
1. 생성 파일(GENERATED_FILE_PATTERNS) 직접 편집 금지(Edit|Write). 원본(백엔드 코드)을 고친 뒤 `make generate`를 실행한다.
2. 보호 브랜치(PROTECTED_BRANCHES)에서 git commit, 보호 브랜치로 가는 git push 금지.
3. 시크릿 파일(SECRET_FILE_PATTERNS, 홈의 SECRET_HOME_DIRS)을 여는 셸 명령 차단.
   문자열 검사라 우회할 수 있는 **보조 수단**이다. 스크립트(python 등) 안에서 파일을 열거나
   `find | xargs cat`처럼 이름 없이 읽는 경우는 못 잡는다. 1차 수단은 .claude/settings.json의 Read deny다.
   MELO는 `.env` 읽기를 허용하므로(루트 CLAUDE.md "시크릿 파일") SECRET_ENV_PATTERNS는 비워 둔다.
4. GitHub 기록(이슈·댓글·PR·커밋 메시지)에 사용자 채팅 응답을 인용하는 글(RECORD_QUOTE_RE) 차단(#87).
   gh issue·pr 쓰기, 쓰는 gh api(조회·검색 제외), git commit의 인자, 그 명령에 들어가는 heredoc·here-string·
   파이프 입력, 본문 파일(JSON 포함)을 본다. 백틱 코드 안은 보지 않는다.
   이것도 문자열 검사라 표현을 바꾸면 못 잡는 **보조 수단**이다. 1차 수단은 루트 CLAUDE.md 규칙이다.

프로젝트마다 바꾸는 값은 아래 "설정" 구역의 상수뿐이다. 상수를 바꾸면 `make hooks-test`로 확인한다.
"""

from __future__ import annotations

import fnmatch
import json
import os
import re
import shlex
import subprocess
import sys

# ================================================================ 설정 (프로젝트마다 바꾸는 값)

# 차단 메시지 앞머리에 붙는 프로젝트 이름. 여러 프로젝트를 오갈 때 어느 훅이 막았는지 알 수 있게 한다.
PROJECT_NAME = "MELO"

# 직접 커밋·push하지 않는 브랜치. 이슈 브랜치를 만들어 PR로 머지한다.
PROTECTED_BRANCHES = ("main",)

# 이슈 브랜치 이름 형식(차단 메시지의 안내용. 검사는 하지 않는다).
BRANCH_FORMAT = "<타입>/#<이슈번호>-<짧은-설명>"

# 생성 파일 경로 패턴(fnmatch). '/'가 없으면 파일 이름만, 있으면 경로 끝부분과 맞춘다.
#   예) "*.gen.go", "*.gen.ts", "internal/api/oapi/oapi.gen.go", "web/src/api/schema.gen.ts"
# 생성 코드가 없는 프로젝트면 빈 튜플 ()로 둔다(규칙 1이 꺼진다).
# MELO: 백엔드 코드(NestJS 데코레이터) → packages/api-types/openapi.json 추출 → *.gen.ts 생성. 둘 다 생성물이다.
GENERATED_FILE_PATTERNS: tuple[str, ...] = ("*.gen.ts", "packages/api-types/openapi.json")

# 생성 파일 편집을 막을 때 보여 줄 안내(어떻게 다시 만드는지).
GENERATED_FILE_HINT = "백엔드 컨트롤러·DTO의 Swagger 데코레이터를 고친 뒤 `make generate`를 실행한다"

# 시크릿 env 파일 이름. 이 패턴은 .gitignore·.claude/settings.json deny와 같아야 한다(test_guard.py가 검사).
# MELO는 .env 읽기를 허용하는 정책이라 비워 둔다. .gitignore의 env 항목은 커밋 방지용으로 남긴다
# (test_guard.py가 "gitignore에는 있고 deny·훅에는 없음"을 검사한다).
SECRET_ENV_PATTERNS: tuple[str, ...] = ()

# 그 밖의 시크릿 파일 이름 패턴(인증서·서명 키). .gitignore·settings.json deny와 같아야 한다.
# Apple(.p8 API 키, .p12 인증서, .mobileprovision), Android(.jks·.keystore 업로드 키), 서버 SSH 키(.pem).
SECRET_FILE_PATTERNS = ("*.pem", "*.p8", "*.p12", "*.mobileprovision", "*.jks", "*.keystore")

# 홈 폴더 아래 시크릿 폴더 이름(~/<이름>). 경로에 이 이름이 들어가면 막고, 홈을 포함한 재귀 검색도 막는다.
# settings.json deny에 Read(~/<이름>/**)가 있어야 한다(test_guard.py가 검사). 없으면 빈 튜플 ().
#   예) ".ssh", ".aws", 조직 인증서 폴더
SECRET_HOME_DIRS: tuple[str, ...] = (".ssh", ".aws")

# GitHub 기록에 넣지 않는 글 패턴(규칙 4). 공개 저장소라 사용자 채팅 응답을 인용하지 않는다(루트 CLAUDE.md 작업 절차).
# "사용자"·"채팅" 바로 뒤(공백·쉼표·콜론만 사이에 허용)의 따옴표만 본다. 과거 기록 약 1.4만 줄에서 적중 12건이
# 모두 실제 인용이고 오탐 0건이었던 좁은 패턴이다(#87). 사이 글자를 더 허용하면 규칙 설명 문장이 걸린다. 끄려면 None.
# \\?는 JSON 본문(gh api --input)의 \"를 함께 잡는다.
RECORD_QUOTE_RE: re.Pattern[str] | None = re.compile(r"(사용자|채팅)[ ,:]*\\?[\"“]")

# ================================================================ 설정 끝

BLOCK_PREFIX = f"[{PROJECT_NAME} 훅 차단]"
SECRET_NAME_PATTERNS = (*SECRET_ENV_PATTERNS, *SECRET_FILE_PATTERNS)
# 글롭(*.pem 등) 검사용 예시 이름. 패턴의 와일드카드를 글자로 바꿔 만든다.
SECRET_SAMPLES = tuple(p.replace("*", "x").replace("?", "x") for p in SECRET_NAME_PATTERNS)

# 시크릿 경로가 인자로 와도 내용을 출력하지 않는 명령(존재 확인·복사·이름 출력)
NAME_ONLY_COMMANDS = {"ls", "test", "[", "[[", "cp", "mv", "echo", "printf"}
NAME_ONLY_GIT = {"status", "check-ignore", "ls-files"}
FIND_ACTIONS = {"-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint", "-fprintf", "-fls"}
SHELLS = {"bash", "sh", "zsh", "dash"}
GREP_FAMILY = {"grep", "egrep", "fgrep"}

# 다른 명령을 감싸 실행하는 명령과, 그 명령에서 값을 받는 옵션(값을 명령 이름으로 착각하지 않게)
WRAPPERS: dict[str, set[str]] = {
    "sudo": {"-u", "-g", "-C", "-h", "-p", "-U", "-r", "-t", "-D"},
    "env": {"-u", "-C", "-S", "--unset", "--chdir", "--split-string"},
    "nice": {"-n", "--adjustment"},
    "timeout": {"-s", "-k", "--signal", "--kill-after"},
    "xargs": {"-n", "-I", "-P", "-L", "-s", "-E", "-d", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file"},
    "stdbuf": {"-i", "-o", "-e"},
    "command": set(),
    "exec": {"-a"},
    "time": set(),
    "nohup": set(),
    "builtin": set(),
    "!": set(),
}
WRAPPER_POSITIONALS = {"timeout": 1}  # timeout DURATION COMMAND

# 재귀 검색 범위에서 시크릿 파일을 찾을 때 건너뛰는 폴더(재생성 가능한 대용량 폴더)와 탐색 상한
WALK_PRUNE = {".git", "node_modules", ".venv", "__pycache__", ".ruff_cache", ".pytest_cache", ".mypy_cache"}
WALK_LIMIT = 200_000

GREP_VALUE_SHORT = "efmABCdD"
GREP_VALUE_LONG = {
    "--regexp", "--file", "--max-count", "--after-context", "--before-context", "--context",
    "--include", "--exclude", "--exclude-dir", "--exclude-from", "--directories", "--devices", "--label",
}
RG_VALUE_SHORT = "efgtTmABCjMrEd"
RG_VALUE_LONG = {
    "--regexp", "--file", "--glob", "--iglob", "--type", "--type-not", "--type-add", "--max-count",
    "--after-context", "--before-context", "--context", "--threads", "--max-columns", "--replace",
    "--max-depth", "--encoding", "--pre", "--sort", "--sortr", "--ignore-file", "--path-separator",
    "--context-separator", "--max-filesize",
}
GIT_PUSH_VALUE_SHORT = "o"
GIT_PUSH_VALUE_LONG = {"--push-option", "--receive-pack", "--exec", "--repo"}

HEREDOC_RE = re.compile(r"(?<!<)<<-?(?!<)\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1")
ASSIGN_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
SEPARATORS = set(";&|()")


class Blocked(Exception):
    """막을 이유. 메시지는 Claude에게 그대로 보인다."""


# ---------------------------------------------------------------- 진입점


def main() -> int:
    data = json.load(sys.stdin)
    tool = data.get("tool_name")
    tool_input = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    try:
        if tool in ("Edit", "Write"):
            check_file_edit(str(tool_input.get("file_path", "")))
        elif tool == "Bash":
            check_bash(str(tool_input.get("command", "")), cwd)
    except Blocked as e:
        print(f"{BLOCK_PREFIX} {e}", file=sys.stderr)
        return 2
    return 0


# ---------------------------------------------------------------- 1. 생성 파일


def is_generated(file_path: str) -> bool:
    path = file_path.replace("\\", "/")
    base = path.rsplit("/", 1)[-1]
    for pat in GENERATED_FILE_PATTERNS:
        if "/" in pat:
            pat = pat.lstrip("/")
            if path == pat or fnmatch.fnmatchcase(path, "*/" + pat):
                return True
        elif fnmatch.fnmatchcase(base, pat):
            return True
    return False


def check_file_edit(file_path: str) -> None:
    if is_generated(file_path):
        raise Blocked(f"생성 파일({file_path})은 직접 고치지 않는다. {GENERATED_FILE_HINT}(CLAUDE.md 구현 원칙).")


# ---------------------------------------------------------------- Bash 명령 분해


def strip_heredocs(command: str) -> str:
    """heredoc 본문(커밋 메시지·PR 본문 등)은 데이터라 검사에서 뺀다.

    단, 셸(bash <<EOF)에 넘기는 본문은 명령이므로 남긴다.
    """
    out: list[str] = []
    pending: list[tuple[str, bool]] = []  # (구분자, 본문을 명령으로 볼지)
    for line in command.split("\n"):
        if pending:
            delim, keep = pending[0]
            if line.strip() == delim:
                pending.pop(0)
            elif keep:
                out.append(line)
            continue
        out.append(line)
        for m in HEREDOC_RE.finditer(line):
            before = line[: m.start()].replace(";", " ").replace("|", " ").replace("&", " ").split()
            keep = any(os.path.basename(w) in SHELLS for w in before)
            pending.append((m.group(2), keep))
    return "\n".join(out)


def heredoc_bodies(command: str) -> list[tuple[str, str]]:
    """명령 속 heredoc의 (시작 줄, 본문) 목록. strip_heredocs와 같은 방식으로 줄 단위로 찾는다."""
    bodies: list[tuple[str, str]] = []
    pending: list[tuple[str, str, list[str]]] = []  # (구분자, 시작 줄, 본문 줄)
    for line in command.split("\n"):
        if pending:
            delim, head, lines = pending[0]
            if line.strip() == delim:
                bodies.append((head, "\n".join(lines)))
                pending.pop(0)
            else:
                lines.append(line)
            continue
        for m in HEREDOC_RE.finditer(line):
            pending.append((m.group(2), line, []))
    bodies += [(head, "\n".join(lines)) for _, head, lines in pending]  # 끝나지 않은 heredoc도 본다
    return bodies


def backticks_to_subst(command: str) -> str:
    """`cmd`를 $(cmd)로 바꿔 따옴표 안의 명령 치환도 같은 방법으로 찾는다(\\`는 글자 그대로)."""
    out: list[str] = []
    opened = False
    i = 0
    while i < len(command):
        c = command[i]
        if c == "\\" and i + 1 < len(command):
            out.append(command[i : i + 2])
            i += 2
            continue
        if c == "`":
            out.append(")" if opened else "$(")
            opened = not opened
        else:
            out.append(c)
        i += 1
    return "".join(out)


def tokenize(command: str) -> list[str]:
    command = backticks_to_subst(strip_heredocs(command)).replace("\\\n", " ")
    command = command.replace("\n", " ; ")  # 줄바꿈은 명령 구분자
    lex = shlex.shlex(command, posix=True, punctuation_chars=True)
    lex.whitespace_split = True
    lex.commenters = ""  # feat/#12 같은 브랜치 이름의 #을 주석으로 보지 않는다
    try:
        return list(lex)
    except ValueError:  # 따옴표 짝이 맞지 않으면 공백 기준으로라도 본다
        return command.split()


def substitutions(word: str) -> list[str]:
    """한 단어(따옴표 안 포함) 속 $(...) 명령 치환의 안쪽 명령들."""
    found: list[str] = []
    i = word.find("$(")
    while i != -1:
        depth = 0
        j = i + 1
        while j < len(word):
            if word[j] == "(":
                depth += 1
            elif word[j] == ")":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        found.append(word[i + 2 : j])
        i = word.find("$(", j)
    return found


def is_separator(tok: str) -> bool:
    return bool(tok) and all(c in SEPARATORS for c in tok)


def is_redirect(tok: str) -> bool:
    return bool(tok) and all(c in "<>&" for c in tok) and ("<" in tok or ">" in tok)


def split_segments(tokens: list[str]) -> list[tuple[list[str], list[str]]]:
    """토큰을 단순 명령 단위로 나눈다. (인자 토큰, 리다이렉션 대상) 목록."""
    segments: list[tuple[list[str], list[str]]] = []
    words: list[str] = []
    targets: list[str] = []
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if is_separator(tok):
            if words or targets:
                segments.append((words, targets))
            words, targets = [], []
        elif is_redirect(tok):
            if i + 1 < len(tokens) and not is_separator(tokens[i + 1]):
                if not tok.startswith("<<"):  # heredoc 구분자는 파일이 아니다
                    targets.append(tokens[i + 1])
                i += 1
        elif tok.startswith("#") and not words:
            # 줄 첫머리 주석: 다음 구분자까지 건너뛴다
            while i + 1 < len(tokens) and not is_separator(tokens[i + 1]):
                i += 1
        else:
            words.append(tok)
        i += 1
    if words or targets:
        segments.append((words, targets))
    return segments


def strip_prefix(words: list[str]) -> list[str]:
    """앞의 VAR=값 대입과 sudo·env·timeout·xargs 같은 감싸는 명령을 벗긴다."""
    i = 0
    while i < len(words):
        w = words[i]
        name = os.path.basename(w)
        if ASSIGN_RE.match(w):
            i += 1
        elif name in WRAPPERS:
            value_opts = WRAPPERS[name]
            i += 1
            while i < len(words) and words[i].startswith("-") and words[i] != "--":
                opt = words[i]
                i += 1
                if opt in value_opts and i < len(words):
                    i += 1
            if i < len(words) and words[i] == "--":
                i += 1
            i += WRAPPER_POSITIONALS.get(name, 0)
        else:
            break
    return words[i:]


def parse_opts(args: list[str], value_short: str, value_long: set[str]) -> tuple[list[tuple[str, str | None]], list[str]]:
    """getopt 비슷하게 (옵션, 값) 목록과 위치 인자를 나눈다. 값이 필요한 옵션만 알면 된다."""
    opts: list[tuple[str, str | None]] = []
    positionals: list[str] = []
    i = 0
    end = False
    while i < len(args):
        a = args[i]
        if end or a == "-" or not a.startswith("-"):
            positionals.append(a)
        elif a == "--":
            end = True
        elif a.startswith("--"):
            name, eq, val = a.partition("=")
            if eq:
                opts.append((name, val))
            elif name in value_long and i + 1 < len(args):
                i += 1
                opts.append((name, args[i]))
            else:
                opts.append((name, None))
        else:
            j = 1
            while j < len(a):
                c = a[j]
                if c in value_short:
                    val = a[j + 1 :]
                    if not val and i + 1 < len(args):
                        i += 1
                        val = args[i]
                    opts.append(("-" + c, val))
                    break
                opts.append(("-" + c, None))
                j += 1
        i += 1
    return opts, positionals


def resolve(path: str, cwd: str) -> str:
    path = os.path.expandvars(os.path.expanduser(path))
    return os.path.normpath(os.path.join(cwd, path))


# ---------------------------------------------------------------- 검사 본체


def check_bash(command: str, cwd: str) -> None:
    tokens = tokenize(command)
    segments = split_segments(tokens)
    record = RecordContext(command, tokens, segments, cwd)
    for words, targets in segments:
        # 따옴표 안의 명령 치환("$(cat .env)")은 한 단어로 남으므로 안쪽 명령을 따로 검사한다
        for w in words + targets:
            for inner in substitutions(w):
                check_bash(inner, cwd)
        for t in targets:
            if is_secret_path(t):
                raise Blocked(f"시크릿 파일({t})로 리다이렉션하는 명령은 막는다(CLAUDE.md 시크릿 파일).")
        words = strip_prefix(words)
        if not words:
            continue
        cmd = os.path.basename(words[0])
        args = words[1:]
        if cmd == "cd":
            # 같은 명령 안의 `cd X && git commit`을 따라간다(글자 그대로인 경로만)
            if args and not args[0].startswith("-"):
                cwd = resolve(args[0], cwd)
            elif not args:
                cwd = os.path.expanduser("~")
            continue
        if cmd in SHELLS:
            inner = shell_c_arg(args)
            if inner is not None:
                check_bash(inner, cwd)
                continue
        if cmd == "git":
            check_git(args, cwd)
        check_secret_command(cmd, args, cwd)
        check_record_quote(cmd, args, cwd, record)


def shell_c_arg(args: list[str]) -> str | None:
    """bash [옵션...] -c '명령'의 명령. -o pipefail처럼 값을 받는 옵션은 건너뛴다."""
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("-o", "+o", "-O", "+O"):
            i += 2
            continue
        if a.startswith("--"):
            i += 1
            continue
        if a[:1] in ("-", "+") and len(a) > 1:
            if "c" in a[1:]:
                return args[i + 1] if i + 1 < len(args) else None
            i += 2 if a[-1] in "oO" else 1  # -euo pipefail
            continue
        return None  # 스크립트 파일 이름
    return None


# ---- 2. 보호 브랜치


def git_global(args: list[str]) -> tuple[list[str], str | None, list[str]]:
    """git 전역 옵션, 하위 명령, 나머지 인자로 나눈다."""
    glob: list[str] = []
    i = 0
    while i < len(args):
        a = args[i]
        if a in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") and i + 1 < len(args):
            glob += [a, args[i + 1]]
            i += 2
        elif a.startswith("-"):
            glob.append(a)
            i += 1
        else:
            return glob, a, args[i + 1 :]
    return glob, None, []


def current_branch(glob: list[str], cwd: str) -> str | None:
    if not os.path.isdir(cwd):
        return None
    try:
        out = subprocess.run(
            ["git", *glob, "symbolic-ref", "--quiet", "--short", "HEAD"],
            cwd=cwd, capture_output=True, text=True, timeout=5, check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    return out.stdout.strip() or None


def check_git(args: list[str], cwd: str) -> None:
    glob, sub, rest = git_global(args)
    if sub == "commit":
        branch = current_branch(glob, cwd)
        if branch in PROTECTED_BRANCHES:
            raise Blocked(f"{branch} 브랜치에서는 커밋하지 않는다. 이슈 브랜치({BRANCH_FORMAT})를 만들어 PR로 올린다(CLAUDE.md 작업 절차).")
    elif sub == "push":
        check_push(rest, glob, cwd)
    elif sub == "grep" and ("--no-index" in rest or "--no-exclude-standard" in rest):
        # 이 옵션이면 git grep도 .gitignore 대상(*.pem 등)을 읽는다
        paths = rest[rest.index("--") + 1 :] if "--" in rest else ["."]
        for p in paths:
            found = find_secret_under(resolve(p, cwd), [], [])
            if found:
                raise Blocked(f"git grep --no-index·--no-exclude-standard 범위에 시크릿 파일({found})이 있어 막는다. 하위 폴더로 범위를 좁힌다.")


def check_push(args: list[str], glob: list[str], cwd: str) -> None:
    opts, positionals = parse_opts(args, GIT_PUSH_VALUE_SHORT, GIT_PUSH_VALUE_LONG)
    names = {name for name, _ in opts}
    protected = "·".join(PROTECTED_BRANCHES)
    msg = f"보호 브랜치({protected})로 push하지 않는다. 이슈 브랜치를 push하고 PR로 머지한다(CLAUDE.md 작업 절차)."
    if names & {"--all", "--mirror", "--branches"}:
        raise Blocked(msg + " (--all·--mirror는 보호 브랜치도 함께 올린다)")
    # --repo로 원격을 정했으면 위치 인자는 모두 refspec이다
    refspecs = positionals if "--repo" in names else positionals[1:]
    if not refspecs:
        matching = any(g.replace(" ", "") == "push.default=matching" for g in glob)
        if matching or current_branch(glob, cwd) in PROTECTED_BRANCHES:
            raise Blocked(msg + " (refspec 없는 push가 보호 브랜치를 올린다: 지금 브랜치가 보호 브랜치이거나 push.default=matching)")
        return
    for spec in refspecs:
        spec = spec.lstrip("+")
        if spec == ":":
            raise Blocked(msg + " (':'는 같은 이름의 브랜치를 모두 올린다)")
        src, colon, dst = spec.partition(":")
        if not colon:
            dst = src
        if dst in ("HEAD", "@") and not colon:
            dst = current_branch(glob, cwd) or ""
        dst = dst.removeprefix("refs/heads/")
        if dst in PROTECTED_BRANCHES or ("*" in dst and any(fnmatch.fnmatchcase(b, dst) for b in PROTECTED_BRANCHES)):
            raise Blocked(msg + f" (refspec {spec})")


# ---- 3. 시크릿 파일


def is_secret_path(token: str) -> bool:
    if token.startswith("-") and "=" in token:
        token = token.partition("=")[2]
    if any(c.isspace() for c in token):
        return False  # 공백이 든 인자는 경로가 아니라 글(커밋 메시지·PR 본문 등)로 본다
    if ":" in token:  # git show HEAD:.env, scp host:path 같은 rev:path 형식
        token = token.rpartition(":")[2]
    path = token.rstrip("/")
    if not path:
        return False
    parts = path.split("/")
    if any(d in parts for d in SECRET_HOME_DIRS):
        return True
    base = parts[-1]
    if any(c in base for c in "*?["):
        # *.pem·*.p8 처럼 시크릿 이름으로 펼쳐질 글롭. 글자 없는 일반 글롭(*, *.*)은 보지 않는다
        literal = re.sub(r"\[[^\]]*\]|[*?]", "", base).strip(".")
        if not literal:
            return False
        return any(fnmatch.fnmatchcase(s, base) for s in SECRET_SAMPLES)
    return is_secret_name(base)


def is_secret_name(name: str) -> bool:
    return any(fnmatch.fnmatchcase(name, p) for p in SECRET_NAME_PATTERNS)


def check_secret_command(cmd: str, args: list[str], cwd: str) -> None:
    if cmd in GREP_FAMILY or cmd == "rg":
        check_search(cmd, args, cwd)
        return
    secrets = [a for a in args if is_secret_path(a)]
    if not secrets:
        return
    if cmd in NAME_ONLY_COMMANDS:
        return
    if cmd == "find" and not any(a in FIND_ACTIONS for a in args):
        return
    if cmd == "git":
        _, sub, _ = git_global(args)
        if sub in NAME_ONLY_GIT:
            return
    raise Blocked(
        f"시크릿 파일({secrets[0]})을 여는 명령은 막는다(CLAUDE.md 시크릿 파일). "
        "존재 여부는 `ls`·`test -f`처럼 이름만으로 확인한다."
    )


def check_search(cmd: str, args: list[str], cwd: str) -> None:
    if cmd == "rg":
        opts, positionals = parse_opts(args, RG_VALUE_SHORT, RG_VALUE_LONG)
    else:
        opts, positionals = parse_opts(args, GREP_VALUE_SHORT, GREP_VALUE_LONG)
    names = [n for n, _ in opts]
    has_pattern_opt = any(n in ("-e", "--regexp", "-f", "--file") for n in names)
    paths = positionals if has_pattern_opt else positionals[1:]
    pattern_files = [v for n, v in opts if n in ("-f", "--file") and v]
    for p in paths + pattern_files:
        if is_secret_path(p):
            raise Blocked(f"시크릿 파일({p})을 검색하는 명령은 막는다(CLAUDE.md 시크릿 파일).")

    excludes: list[str] = []
    exclude_dirs: list[str] = []
    for n, v in opts:
        if not v:
            continue
        if n == "--exclude":
            excludes.append(v)
        elif n == "--exclude-dir":
            exclude_dirs.append(v)
        elif n in ("-g", "--glob", "--iglob") and v.startswith("!"):
            excludes.append(v[1:].rstrip("/"))
            exclude_dirs.append(v[1:].rstrip("/"))

    skip_hidden = False
    respect_gitignore = False
    if cmd == "rg":
        # rg는 기본으로 숨김 파일과 .gitignore 대상을 건너뛴다. 실제로 무시되는 시크릿 파일만 통과시킨다
        unrestricted = sum(1 for n in names if n == "-u") + sum(2 for n in names if n == "--unrestricted")
        no_ignore = unrestricted >= 1 or any(n.startswith("--no-ignore") for n in names)
        hidden = unrestricted >= 2 or any(n in ("--hidden", "-.") for n in names)
        skip_hidden = not hidden
        respect_gitignore = not no_ignore
    else:
        recursive = any(n in ("-r", "-R", "--recursive", "--dereference-recursive") for n in names) or any(
            n in ("-d", "--directories") and v == "recurse" for n, v in opts
        )
        if not recursive:
            return

    for t in paths or ["."]:
        found = find_secret_under(resolve(t, cwd), excludes, exclude_dirs, skip_hidden, respect_gitignore)
        if found:
            raise Blocked(
                f"재귀 검색 범위에 시크릿 파일({found})이 있어 막는다(Read deny는 이름 없이 읽는 재귀 검색을 못 막는다). "
                "하위 폴더로 범위를 좁히거나 --exclude로 뺀다(예: --exclude='*.pem' --exclude='*.p8'). Grep 도구도 쓸 수 있다."
            )


def git_ignored(path: str) -> bool:
    try:
        out = subprocess.run(
            ["git", "check-ignore", "-q", path], cwd=os.path.dirname(path), capture_output=True, timeout=5, check=False
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return out.returncode == 0


def find_secret_under(
    target: str,
    excludes: list[str],
    exclude_dirs: list[str],
    skip_hidden: bool = False,
    respect_gitignore: bool = False,
) -> str | None:
    """target 아래에서 검색 도구가 읽게 될 시크릿 파일 하나를 찾는다(없으면 None)."""
    if not os.path.isdir(target):
        return None
    real = os.path.realpath(target)

    def excluded(name: str, pats: list[str]) -> bool:
        return any(fnmatch.fnmatchcase(name, p) for p in pats)

    for name in SECRET_HOME_DIRS:
        secret_dir = os.path.realpath(os.path.expanduser("~/" + name))
        if (
            os.path.exists(secret_dir)
            and (secret_dir + os.sep).startswith(real.rstrip(os.sep) + os.sep)
            and not excluded(name, exclude_dirs)
            and not (skip_hidden and name.startswith("."))
        ):
            return "~/" + name

    seen = 0
    for root, dirs, files in os.walk(real):
        dirs[:] = [
            d for d in dirs
            if d not in WALK_PRUNE and not excluded(d, exclude_dirs) and not (skip_hidden and d.startswith("."))
        ]
        for d in dirs:
            if d in SECRET_HOME_DIRS:  # 홈 밖에 있는 같은 이름의 시크릿 폴더(예: 복사해 둔 .ssh)
                return os.path.relpath(os.path.join(root, d), real)
        seen += len(dirs) + len(files)
        if seen > WALK_LIMIT:
            raise Blocked(f"재귀 검색 범위({target})가 너무 넓어 시크릿 파일이 있는지 확인하지 못했다. 하위 폴더로 범위를 좁힌다.")
        for f in files:
            if not is_secret_name(f) or excluded(f, excludes) or (skip_hidden and f.startswith(".")):
                continue
            full = os.path.join(root, f)
            if respect_gitignore and git_ignored(full):
                continue
            return os.path.relpath(full, real)
    return None


# ---- 4. GitHub 기록의 사용자 응답 인용

# 본문을 받는 gh 하위 명령(읽기 명령 view·list 등의 검색어는 보지 않는다)
GH_RECORD_ACTIONS = {
    "issue": {"create", "comment", "edit", "close", "reopen"},
    "pr": {"create", "comment", "edit", "close", "reopen", "review", "merge"},
}
RECORD_CODE_RE = re.compile(r"```.*?```|`[^`\n]*`", re.S)
RECORD_FILE_MAX = 1_000_000
GH_API_VALUE_LONG = {
    "--method", "--field", "--raw-field", "--header", "--input", "--jq", "--template", "--preview", "--hostname", "--cache",
}


def strip_code(text: str, subst: bool) -> str:
    """검사에서 빼는 코드: ``` 블록과 `코드 스팬`.

    subst=True(명령 인자)이면 tokenize가 백틱을 바꾼 $(…)도 뺀다. 짝이 맞는 )가 있을 때만 빼고,
    heredoc·파일 본문의 $(는 글자 그대로라 건드리지 않는다.
    """
    text = RECORD_CODE_RE.sub("", text)
    if not subst:
        return text
    out: list[str] = []
    i = 0
    j = text.find("$(")
    while j != -1:
        depth = 0
        k = j + 1
        while k < len(text):
            if text[k] == "(":
                depth += 1
            elif text[k] == ")":
                depth -= 1
                if depth == 0:
                    break
            k += 1
        if k >= len(text):  # 닫히지 않은 $( 는 그대로 둔다
            break
        out.append(text[i:j])
        i = k + 1
        j = text.find("$(", i)
    out.append(text[i:])
    return "".join(out)


def option_values(args: list[str], names: set[str]) -> list[str]:
    """`--name 값`, `--name=값`, `-X값` 형식에서 names에 든 옵션의 값들."""
    values: list[str] = []
    i = 0
    while i < len(args):
        a = args[i]
        name, eq, val = a.partition("=")
        if a in names and i + 1 < len(args):
            values.append(args[i + 1])
            i += 1
        elif a.startswith("--") and eq and name in names:
            values.append(val)
        elif not a.startswith("--") and a[:2] in names and len(a) > 2:
            values.append(a[2:])
        i += 1
    return values


def find_record_quote(text: str) -> str | None:
    """인용이 시작되는 곳(앞뒤 글자 포함) 또는 None.

    곧은 따옴표(")는 같은 줄 앞쪽 따옴표 수가 짝수일 때(여는 따옴표)만 본다.
    `"사용자"·"채팅"`처럼 낱말 자체를 감싼 닫는 따옴표는 인용이 아니다.
    JSON 본문(gh api --input)의 \\"는 \\" 끼리만 센다(JSON 구분 따옴표와 섞지 않는다).
    """
    assert RECORD_QUOTE_RE is not None
    for line in text.split("\n"):
        for m in RECORD_QUOTE_RE.finditer(line):
            q = m.end() - 1
            if line[q] == '"':
                escaped = q > 0 and line[q - 1] == "\\"
                before = line[: q - 1] if escaped else line[:q]
                n_escaped = before.count('\\"')
                if (n_escaped if escaped else before.count('"') - n_escaped) % 2:
                    continue
            return line[max(m.start() - 10, 0) : m.end() + 10]
    return None


def record_files(cmd: str, args: list[str]) -> list[str] | None:
    """GitHub 기록을 쓰는 명령이면 본문을 담은 파일 경로 목록(없으면 []), 아니면 None."""
    if cmd == "git":
        _, sub, rest = git_global(args)
        return option_values(rest, {"-F", "--file"}) if sub == "commit" else None
    if cmd != "gh" or not args:
        return None
    if args[0] == "api":
        rest = args[1:]
        if not gh_api_writes(rest):
            return None
        files = option_values(rest, {"--input"})
        for field in option_values(rest, {"-F", "--field"}):
            value = field.partition("=")[2]
            if value.startswith("@"):  # -F body=@파일 은 파일 내용을 보낸다
                files.append(value[1:])
        return files
    if len(args) > 1 and args[1] in GH_RECORD_ACTIONS.get(args[0], ()):
        return option_values(args[2:], {"-F", "--body-file"})
    return None


def gh_api_writes(rest: list[str]) -> bool:
    """gh api가 기록을 쓰는 호출인지. 검색·조회(GET)는 검색어에 패턴이 있어도 막지 않는다."""
    _, positionals = parse_opts(rest, "XfFHqtp", GH_API_VALUE_LONG)
    endpoint = positionals[0] if positionals else ""
    if endpoint == "graphql":
        return any("mutation" in a for a in rest)
    if endpoint.lstrip("/").startswith("search/"):
        return False
    methods = option_values(rest, {"-X", "--method"})
    if methods:
        return methods[-1].upper() != "GET"
    # 메서드를 안 주면 gh는 필드·--input이 있을 때 POST, 없으면 GET으로 보낸다
    return bool(option_values(rest, {"-f", "-F", "--field", "--raw-field", "--input"}))


def is_record_segment(words: list[str]) -> bool:
    words = strip_prefix(words)
    return bool(words) and record_files(os.path.basename(words[0]), words[1:]) is not None


class RecordContext:
    """한 Bash 명령 전체에서 규칙 4가 함께 보는 것: heredoc, here-string, 리다이렉션 대상, 다른 명령의 인자."""

    def __init__(self, command: str, tokens: list[str], segments: list[tuple[list[str], list[str]]], cwd: str) -> None:
        self.cwd = cwd
        self.segments = segments
        self.heredocs = heredoc_bodies(command) if "<<" in command else []
        self.here_strings = [tokens[i + 1] for i, t in enumerate(tokens[:-1]) if t == "<<<"]
        self.written = {resolve(t, cwd) for _, targets in segments for t in targets}


def record_texts(args: list[str], files: list[str], cwd: str, ctx: RecordContext) -> list[tuple[str, bool]]:
    """기록 명령이 보낼 글들. (글, 명령 인자인지)."""
    texts = [(a, True) for a in args]
    paths = {resolve(f, cwd) for f in files if f != "-"}
    # 같은 명령이 본문 파일을 만드는 곳(echo … > body.md)의 인자
    for words, targets in ctx.segments:
        if any(resolve(t, ctx.cwd) in paths for t in targets):
            texts += [(w, True) for w in words]
    # 이 기록 명령에 들어가거나 본문 파일을 만드는 heredoc만 본다(다른 명령의 heredoc은 보지 않는다)
    for head, body in ctx.heredocs:
        head_segments = split_segments(tokenize(head))
        if any(is_record_segment(w) for w, _ in head_segments) or any(
            resolve(t, ctx.cwd) in paths for _, targets in head_segments for t in targets
        ):
            texts.append((body, False))
    if "-" in files:
        # 표준 입력 본문: here-string(<<<)과 파이프로 넘기는 echo·printf 등의 인자
        texts += [(s, True) for s in ctx.here_strings]
        texts += [(w, True) for words, _ in ctx.segments for w in words]
    for p in paths:
        if p in ctx.written or is_secret_path(p):
            continue  # 같은 명령이 새로 쓰는 파일은 디스크의 옛 내용이 아니라 위에서 본 글로 판단한다
        try:
            with open(p, encoding="utf-8", errors="replace") as fh:
                texts.append((fh.read(RECORD_FILE_MAX), False))
        except OSError:
            continue
    return texts


def check_record_quote(cmd: str, args: list[str], cwd: str, ctx: RecordContext) -> None:
    if RECORD_QUOTE_RE is None:
        return
    files = record_files(cmd, args)
    if files is None:
        return
    for text, is_arg in record_texts(args, files, cwd, ctx):
        found = find_record_quote(strip_code(text, is_arg))
        if found:
            raise Blocked(
                f"GitHub 기록(이슈·댓글·PR·커밋 메시지)에 사용자 채팅 응답을 인용하지 않는다(루트 CLAUDE.md 작업 절차, #87). "
                f"걸린 곳: …{found}… "
                "출처는 \"사용자가 정함\"까지만 쓰고 무엇을·왜 정했는지를 문장으로 쓴다. 규칙 설명 예시라면 백틱 코드로 감싼다."
            )


if __name__ == "__main__":
    sys.exit(main())

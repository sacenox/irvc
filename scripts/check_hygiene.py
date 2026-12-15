import hashlib
import pathlib
import re
import subprocess
import sys

BANNED_STEMS = {"utils", "util", "helpers", "helper", "common", "misc"}

RAW_COLOR_RE = re.compile(
    r"(?:\b(?:rgb|rgba|hsl|hsla)\s*\(|(?<=[\['\"\s:(,=`])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b)"
)

HOME_PATH_RE = re.compile(r"/home/[a-zA-Z0-9._-]+")
IPV4_RE = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
DOMAIN_RE = re.compile(r"[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+")
WORD_RE = re.compile(r"[a-zA-Z0-9_-]+")

PRIVATE_HASH_SALT = "irvc-hygiene:"
PRIVATE_HASHES = {
    "dbed455230be2cc3e426a217": "private home path",
    "11d9f9804dfd93fd885db3f2": "private domain",
    "63902e37cdb7c9f2152cddc3": "private host address",
    "6cd6950bbb1ab525bb595e5b": "private hostname",
    "5d0ff8bd23031f0e3b2a2b75": "private dns provider",
}

PRIVATE_EXEMPT = {".github/workflows/deploy.yml"}

BINARY_EXTS = {".mp4", ".webp", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".woff", ".woff2"}

TS_REGEX_AFTER = {"START", "PUNCT", "KEYWORD"}
TS_KEYWORDS = {
    "return",
    "case",
    "throw",
    "in",
    "of",
    "typeof",
    "void",
    "delete",
    "new",
    "yield",
    "await",
    "else",
    "do",
}


def token_hash(value: str) -> str:
    return hashlib.sha256((PRIVATE_HASH_SALT + value.lower()).encode()).hexdigest()[:24]


def scan_go_comments(src: str) -> list[int]:
    lines: list[int] = []
    i = 0
    n = len(src)
    line = 1
    while i < n:
        c = src[i]
        if c == "\n":
            line += 1
            i += 1
        elif c == "`":
            i += 1
            while i < n and src[i] != "`":
                if src[i] == "\n":
                    line += 1
                i += 1
            i += 1
        elif c in ('"', "'"):
            q = c
            i += 1
            while i < n and src[i] != q:
                if src[i] == "\\":
                    i += 2
                    continue
                if src[i] == "\n":
                    line += 1
                i += 1
            i += 1
        elif c == "/" and i + 1 < n and src[i + 1] == "/":
            start = i
            start_line = line
            while i < n and src[i] != "\n":
                i += 1
            if not src[start:i].startswith("//go:"):
                lines.append(start_line)
        elif c == "/" and i + 1 < n and src[i + 1] == "*":
            lines.append(line)
            i += 2
            while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                if src[i] == "\n":
                    line += 1
                i += 1
            i += 2
        else:
            i += 1
    return lines


def try_consume_regex(src: str, start: int) -> int:
    n = len(src)
    i = start + 1
    in_class = False
    while i < n and src[i] != "\n":
        if src[i] == "\\":
            if i + 1 < n and src[i + 1] == "\n":
                return -1
            i += 2
            continue
        if src[i] == "[":
            in_class = True
        elif src[i] == "]":
            in_class = False
        elif src[i] == "/" and not in_class:
            i += 1
            while i < n and src[i].isalpha():
                i += 1
            return i
        i += 1
    return -1


def scan_ts_range(src: str, i: int, line: int, stop_on_brace: bool, out: list[int]) -> tuple[int, int]:
    n = len(src)
    prev_tok = "START"
    brace_depth = 0
    while i < n:
        c = src[i]
        if c == "\n":
            line += 1
            i += 1
        elif c in " \t\r":
            i += 1
        elif c in ('"', "'"):
            q = c
            i += 1
            while i < n and src[i] != q:
                if src[i] == "\\":
                    if i + 1 < n and src[i + 1] == "\n":
                        line += 1
                    i += 2
                    continue
                if src[i] == "\n":
                    line += 1
                i += 1
            i += 1
            prev_tok = "LITERAL"
        elif c == "`":
            i += 1
            while i < n:
                if src[i] == "\\":
                    if i + 1 < n and src[i + 1] == "\n":
                        line += 1
                    i += 2
                    continue
                if src[i] == "\n":
                    line += 1
                    i += 1
                    continue
                if src[i] == "`":
                    i += 1
                    break
                if src[i] == "$" and i + 1 < n and src[i + 1] == "{":
                    i, line = scan_ts_range(src, i + 2, line, True, out)
                    continue
                i += 1
            prev_tok = "LITERAL"
        elif c == "/" and i + 1 < n and src[i + 1] == "/":
            out.append(line)
            while i < n and src[i] != "\n":
                i += 1
        elif c == "/" and i + 1 < n and src[i + 1] == "*":
            out.append(line)
            i += 2
            while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                if src[i] == "\n":
                    line += 1
                i += 1
            i += 2
        elif c == "/" and i > 0 and src[i - 1] == "<":
            prev_tok = "PUNCT"
            i += 1
        elif c == "/" and i + 1 < n and src[i + 1] == ">":
            prev_tok = "CLOSE"
            i += 2
        elif c == "/" and prev_tok in TS_REGEX_AFTER:
            end = try_consume_regex(src, i)
            if end != -1:
                i = end
                prev_tok = "LITERAL"
            else:
                prev_tok = "PUNCT"
                i += 1
        elif c == "{":
            brace_depth += 1
            prev_tok = "PUNCT"
            i += 1
        elif c == "}":
            if stop_on_brace and brace_depth == 0:
                return i + 1, line
            if brace_depth > 0:
                brace_depth -= 1
            prev_tok = "CLOSE"
            i += 1
        elif c.isalpha() or c in "_$":
            start = i
            while i < n and (src[i].isalnum() or src[i] in "_$"):
                i += 1
            word = src[start:i]
            prev_tok = "KEYWORD" if word in TS_KEYWORDS else "IDENT"
        elif c.isdigit():
            while i < n and (src[i].isalnum() or src[i] in "._"):
                i += 1
            prev_tok = "LITERAL"
        elif c in ")]":
            prev_tok = "CLOSE"
            i += 1
        elif c in "+-":
            if i + 1 < n and src[i + 1] == c:
                prev_tok = "CLOSE"
                i += 2
            else:
                prev_tok = "PUNCT"
                i += 1
        else:
            prev_tok = "PUNCT"
            i += 1
    return i, line


def scan_ts_comments(src: str) -> list[int]:
    out: list[int] = []
    scan_ts_range(src, 0, 1, False, out)
    return out


def check_private_leaks(rel: str, text: str) -> list[str]:
    errors: list[str] = []
    if rel in PRIVATE_EXEMPT:
        return errors
    for line_no, line in enumerate(text.splitlines(), 1):
        candidates: set[str] = set()
        for m in HOME_PATH_RE.finditer(line):
            candidates.add(m.group(0))
        for m in IPV4_RE.finditer(line):
            candidates.add(m.group(0))
        for m in DOMAIN_RE.finditer(line):
            parts = m.group(0).split(".")
            for idx in range(len(parts) - 1):
                candidates.add(".".join(parts[idx:]))
        for m in WORD_RE.finditer(line):
            candidates.add(m.group(0))
        matched: set[str] = set()
        for token in candidates:
            label = PRIVATE_HASHES.get(token_hash(token))
            if label and label not in matched:
                matched.add(label)
                errors.append(f"{rel}:{line_no}: forbidden {label}")
    return errors


def main() -> int:
    repo = pathlib.Path(__file__).resolve().parent.parent
    files = subprocess.check_output(
        ["git", "-C", str(repo), "ls-files"], text=True
    ).splitlines()
    errors: list[str] = []

    for rel in files:
        path = repo / rel
        if not path.is_file():
            continue

        stem = path.stem.lower()
        if stem in BANNED_STEMS:
            errors.append(f"{rel}:1: banned generic filename '{path.name}'")

        if path.suffix.lower() in BINARY_EXTS:
            continue

        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue

        if rel.endswith(".go"):
            for ln in scan_go_comments(text):
                errors.append(f"{rel}:{ln}: comment not allowed in Go file")
        elif rel.endswith((".ts", ".tsx")):
            for ln in scan_ts_comments(text):
                errors.append(f"{rel}:{ln}: comment not allowed in TypeScript file")

        if rel.startswith(
            (
                "web/src/components/",
                "web/src/views/",
                "packages/ui/src/components/",
                "packages/ui/src/views/",
                "desktop/src/renderer/",
            )
        ):
            for ln, line in enumerate(text.splitlines(), 1):
                m = RAW_COLOR_RE.search(line)
                if m:
                    errors.append(f"{rel}:{ln}: raw color literal '{m.group(0)}'")

        if rel.endswith(".md"):
            for ln, line in enumerate(text.splitlines(), 1):
                if "\u2014" in line:
                    errors.append(f"{rel}:{ln}: em dash not allowed in Markdown")

        errors.extend(check_private_leaks(rel, text))

    if errors:
        for err in errors:
            print(err, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

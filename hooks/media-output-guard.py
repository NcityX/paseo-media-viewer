#!/usr/bin/env python3
"""Standalone Stop and --pretool hooks for the Paseo media viewer."""
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlsplit

DEFAULT = "~/.paseo/plugin-settings/paseo-media-viewer/tailscale.json"
EXT = r"\.(?:png|jpe?g|webp|gif|avif|bmp|mp4|mov|webm|m4v|mkv)"
MEDIA = re.compile(EXT + r"\Z", re.I)
SENSITIVE_SEGMENTS = {
    ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".netrc", ".npmrc",
    ".pypirc", ".git-credentials", ".agy-accounts", ".password-store", "keychains",
    "local-credential", "credentials", "credentials.json", "secrets.yaml",
    "secrets.yml", "secrets.json", "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
}
SENSITIVE_PATTERNS = (
    re.compile(r"^\.env(?:\..*)?$", re.I),
    re.compile(r"\.(?:pem|key|p12|pfx|keystore|jks|kdbx|ppk)$", re.I),
    re.compile(r"^id_(?:rsa|ed25519|ecdsa|dsa)(?:\..*)?$", re.I),
    re.compile(r"(?:^|[._-])(?:secrets?|credentials?|passwords?|passwd|tokens?|api[_-]?keys?|private[_-]?keys?)(?:[._-]|$)", re.I),
)


def is_sensitive(path):
    for seg in re.split(r"[\\/]+", path):
        if not seg:
            continue
        if seg.lower() in SENSITIVE_SEGMENTS or any(p.search(seg) for p in SENSITIVE_PATTERNS):
            return True
    return False
OPEN_REASON = ("Do not open local media. Publish shareable files via safe-media:publish_media_url "
               "(or publish_media_url) and send the Tailscale Markdown lines.")


def base_url():
    try:
        settings = Path(os.getenv("PASEO_MEDIA_SETTINGS_PATH") or DEFAULT).expanduser()
        v = json.loads(settings.read_text(encoding="utf-8"))["values"]
        if v["enabled"] is not True or v.get("enforceTailscaleLinks") is False:
            return None
        url = v["baseUrl"]
        if not isinstance(url, str) or not url.startswith("https://") or re.search(r"[\s\\?#]", url):
            return None
        parsed = urlsplit(url)
        host = parsed.hostname
        if not host or parsed.username is not None or parsed.port == 0 or parsed.netloc.endswith(":"):
            return None
        if ":" in host or re.fullmatch(r"[\d.]+", host):
            ipaddress.ip_address(host)
        else:
            labels = (host[:-1] if host.endswith(".") else host).encode("idna").decode().split(".")
            if len(host) > 253 or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", x, re.I) for x in labels):
                return None
        return url.rstrip("/")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError):
        return None


def skip_agent():
    agent = os.getenv("PASEO_AGENT_ID")
    if not agent:
        return False
    if not re.fullmatch(r"[\w.-]+", agent):
        return True
    cache = Path(tempfile.gettempdir()) / ("paseo-media-parent-" + agent)
    try:
        parent = cache.read_text(encoding="utf-8").strip()
    except (OSError, ValueError):
        parent = ""
    if parent:
        return parent != "null"
    try:
        out = subprocess.run([os.getenv("PASEO_CLI") or "paseo", "inspect", agent],
                             capture_output=True, text=True, timeout=5, check=True).stdout
        match = re.search(r"(?m)^\s*ParentAgentId:?\s+(\S+)\s*$", out)
        if match:
            try:
                cache.write_text(match.group(1) + "\n", encoding="utf-8")
            except OSError:
                pass
            return match.group(1) != "null"
        return True
    except (OSError, ValueError, subprocess.SubprocessError):
        return True


def transcript_text(path):
    # Read a block at a time so long sessions do not load the entire history.
    with open(path, "rb") as f:
        pos = f.seek(0, 2)
        tail = b""
        while pos:
            size = min(pos, 65536)
            pos -= size
            f.seek(pos)
            lines = (f.read(size) + tail).split(b"\n")
            tail = lines.pop(0) if pos else b""
            for line in reversed(lines):
                try:
                    step = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(step, dict):
                    continue
                source, kind = step.get("source"), step.get("type")
                if source == "USER" or kind == "USER_INPUT":
                    return ""
                if source == "MODEL" and kind == "PLANNER_RESPONSE" and isinstance(step.get("content"), str):
                    return step["content"]
    return ""


def local_path(value):
    if value.lower().startswith("file://"):
        url = urlsplit(value)
        return unquote(url.path) if url.netloc.lower() in ("", "localhost") else ""
    if re.match(r"^[a-z][\w+.-]*://", value, re.I):
        return ""
    return os.path.expanduser(value)


def shareable(path):
    if not MEDIA.search(path) or not os.path.isfile(path):
        return False
    paths = (os.path.abspath(path), os.path.realpath(path))
    if any(is_sensitive(p) for p in (path, *paths)):
        return False
    roots = [os.path.expanduser("~/.paseo/" + name) for name in
             ("media-offload", "uploads", "paseo-attachments", "desktop-attachments", "reply-offload")]
    if os.getenv("PASEO_AGY_MEDIA_OFFLOAD_DIR"):
        roots.append(os.path.expanduser(os.environ["PASEO_AGY_MEDIA_OFFLOAD_DIR"]))
    return not any(p.startswith(root.rstrip("/") + "/") for p in paths
                   for d in roots for root in (os.path.abspath(d), os.path.realpath(d)))


LINK = re.compile(r'\]\(\s*<?((?:file://|~/|/|\.{1,2}/|[^\s():/]+)[^\n]*?' + EXT +
                  r')>?(?:\s+["\'][^\n]*?["\'])?\s*\)', re.I)
BARE = re.compile(r'(?<![\w/:~])(?:file://|~/|/)[^\s<>"\']+?' + EXT + r'(?![\w/])', re.I)


def unpublished(text, base, cwd):
    text = re.sub(r"```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z)|`[^`\n]*`", " ", text, flags=re.S)
    # Literal spaces occur in Markdown destinations. Only accept them as
    # part of the exact filename, never as a separator before another URL.
    reply = text
    urls = list(re.finditer(re.escape(base) + r'/[^\s<>"]*', reply))

    def published(name):
        raw = re.compile(r'[^\s<>"]*' + re.escape(name))
        return any(name in unquote(url.group()) or raw.match(reply, url.start()) for url in urls)

    text = re.sub(r"https?://[^\s<>)]*", " ", text)
    candidates = LINK.findall(text)
    candidates.extend(BARE.findall(LINK.sub(" ", text)))
    seen = set()
    for value in candidates:
        try:
            path = local_path(value)
            if not path:
                continue
            path = os.path.join(cwd, path)
            if not os.path.exists(path) and not value.lower().startswith("file://"):
                path = unquote(path)
            if path not in seen and shareable(path) and not published(os.path.basename(path)):
                seen.add(path)
                yield path
        except (OSError, ValueError):
            continue


def stop(data, cwd, base):
    if any(data.get(k) for k in ("stop_hook_active", "stopHookActive", "continuationActive", "subagentType")):
        return
    if data.get("terminationReason", "NO_TOOL_CALL") != "NO_TOOL_CALL" or skip_agent():
        return
    direct = ("last_assistant_message", "lastAssistantMessage")
    agy = (data.get("hookEventName") == "Stop" and not any(k in data for k in direct)
           and any(k in data for k in ("continuationActive", "terminationReason", "transcriptPath")))
    text = next((data[k] for k in direct if k in data), None)
    if not any(k in data for k in direct) and data.get("transcriptPath"):
        text = transcript_text(data["transcriptPath"])
    if isinstance(text, str) and text:
        paths = list(unpublished(text, base, cwd))
        if paths:
            reason = ("Publish these files via safe-media:publish_media_url (or publish_media_url) and resend "
                      "the reply with the Tailscale Markdown lines. Files " + json.dumps(paths, ensure_ascii=False))
            print(json.dumps(dict(decision="continue" if agy else "block", reason=reason)))


def open_media(args, cwd):
    options = True
    words = iter(args)
    for word in words:
        if options and word == "--args":
            break
        if options and word == "--":
            options = False
            continue
        if options and word.startswith("-"):
            if word in ("--stdin", "--stdout", "--stderr", "--env", "--arch") or re.fullmatch(
                    r"-[etfFWngjhR]*[ab]", word):
                next(words, None)
            continue
        path = local_path(word)
        if MEDIA.search(path) and not os.path.isdir(os.path.join(cwd or ".", path)):
            return True
    return False


# Keep command tokenization self-contained.
OPS = {";", "&&", "||", "|", "&", "(", ")", "|&", ";;", "{", "}"}
SHELLS = {"bash", "sh", "zsh", "dash", "ksh"}
KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!"}
PREFIX_ARG_OPTS = {"sudo": {"-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U"}, "nice": {"-n"},
                   "xargs": {"-I", "-n", "-P", "-L", "-s", "-d", "-E", "-J", "-R", "-S"}, "env": {"-u", "-C", "-S"}}


# `<<WORD` / `<<-WORD` / `<<'WORD'`; not a here-string (`<<<`) and not a shift inside $(( )) or (( )).
HEREDOC = re.compile(r"(?<!<)<<-?(?!<)\s*(['\"]?)([A-Za-z_][\w.-]*)\1")


def strip_heredocs(cmd):
    """Drop here-document bodies: their text is data for a command, not commands."""
    out, ends = [], []
    for line in cmd.split("\n"):
        if ends:
            if line.strip() == ends[0]:
                ends.pop(0)
            continue
        out.append(line)
        if "((" not in line:  # arithmetic shifts are not here-documents
            ends.extend(m.group(2) for m in HEREDOC.finditer(line))
    return "\n".join(out)


def tokens(cmd):
    text = strip_heredocs(cmd).replace("\n", " ; ")
    try:
        lx = shlex.shlex(text, posix=True, punctuation_chars=";&|()")
        lx.whitespace_split = True
        return list(lx)
    except ValueError:
        return text.split()


def simple_commands(cmd, marks=False):
    """Yield each simple command's words; with marks=True also yield "(" and ")" for subshell bounds."""
    cur = []
    for t in tokens(cmd):
        if t in OPS:
            if cur:
                yield cur
            cur = []
            if marks and t in ("(", ")"):
                yield t
        else:
            cur.append(t)
    if cur:
        yield cur


def strip_prefixes(words):
    """Drop VAR=value assignments and wrapper commands; return the real command's words."""
    i = 0
    while i < len(words):
        w = words[i].lstrip("`").lstrip("$")
        base = os.path.basename(w)
        if "=" in w and not w.startswith("-") and w.split("=", 1)[0].replace("_", "a").isalnum():
            i += 1
            continue
        if w in KEYWORDS:
            i += 1
            continue
        if base in ("sudo", "env", "nohup", "time", "nice", "command", "exec", "xargs", "timeout", "gtimeout"):
            i += 1
            arg_opts = PREFIX_ARG_OPTS.get(base, set())
            while i < len(words) and (words[i].startswith("-") or (base == "env" and "=" in words[i])):
                i += 2 if words[i] in arg_opts else 1
            if base in ("timeout", "gtimeout") and i < len(words):
                i += 1  # the duration
            continue
        break
    return words[i:]


def blocks_command(cmd, cwd, depth=0):
    if depth > 3:
        return False
    outer = []
    for words in simple_commands(cmd, marks=True):
        if words == "(":
            outer.append(cwd)
            continue
        if words == ")":
            cwd = outer.pop() if outer else cwd
            continue
        words = strip_prefixes(words)
        if not words:
            continue
        head, args = os.path.basename(words[0]), words[1:]
        if head in ("cd", "pushd"):
            cwd = os.path.join(cwd, os.path.expanduser(args[-1] if args else "~"))
        elif head == "open" and open_media(args, cwd):
            return True
        elif head == "eval" and blocks_command(" ".join(args), cwd, depth + 1):
            return True
        elif head in SHELLS:
            for i, arg in enumerate(args[:-1]):
                if re.fullmatch("-[^-]*c.*", arg):
                    if blocks_command(args[i + 1], cwd, depth + 1):
                        return True
                    break
    return False


def main():
    data = json.load(sys.stdin)
    cwd = data.get("cwd") or os.getcwd()
    base = base_url()
    if "--pretool" not in sys.argv:
        if base:
            stop(data, cwd, base)
        return 0
    call = data.get("toolCall")
    if isinstance(call, dict):
        args = call.get("args")
        cmd = args.get("CommandLine") if isinstance(args, dict) and call.get("name") == "run_command" else ""
        deny = base and isinstance(cmd, str) and blocks_command(cmd, cwd)
        print(json.dumps(dict(decision="deny", reason=OPEN_REASON) if deny else dict(decision="allow")))
    elif base:
        cmd = data.get("tool_input", {}).get("command")
        if isinstance(cmd, str) and blocks_command(cmd, cwd):
            print(OPEN_REASON, file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, TypeError, AttributeError, RuntimeError):
        pass  # Malformed hook inputs must not interrupt the session.

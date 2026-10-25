"""The writing agent: one Codex CLI turn that reads the grid (and any pasted lyrics)
and answers with the bars it wants to rewrite.

Codex runs locked in bubblewrap: it sees the system, its own Node install and the login
files of one Codex home, nothing else; environment cleared; network kept (it talks to
OpenAI); every Codex tool switched off, so it can only read the prompt and write an answer.

Configuration lives in `local.env` next to the repo root (not committed):
    HFL_CODEX_HOME=/path/to/a/codex/home     required; the agent is off without it
    HFL_CODEX_MODEL=gpt-5.6-sol              optional
    HFL_CODEX_TIMEOUT=300                    optional, seconds
Every call is appended to data/agent-log.jsonl.
"""

import json
import os
import shutil
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "data" / "agent-log.jsonl"

HOME_KEEP = ("auth.json", "version.json", "installation_id", "models_cache.json")
DISABLED = (
    "code_mode_host", "goals", "multi_agent", "in_app_local_automation",
    "realtime_conversation", "worktrees", "workspace_dependencies",
    "tool_call_mcp_elicitation", "mentions_v2", "shell_tool", "unified_exec", "apps",
    "browser_use", "browser_use_external", "browser_use_full_cdp_access", "computer_use",
    "in_app_browser", "plugins", "remote_plugin", "hooks", "image_generation",
    "view_image", "skill_search", "tool_suggest", "sleep_tool",
    "skill_mcp_dependency_install", "shell_snapshot",
)

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["reply", "bars", "markers", "rests"],
    "properties": {
        "reply": {"type": "string"},
        "bars": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["bar", "beats"],
            "properties": {
                "bar": {"type": "integer"},
                "beats": {"type": "array", "items": {"type": "string"}, "minItems": 4, "maxItems": 4},
            }}},
        "markers": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["bar", "beat", "name"],
            "properties": {"bar": {"type": "integer"}, "beat": {"type": "integer"}, "name": {"type": "string"}}}},
        "rests": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["from", "to"],
            "properties": {"from": {"type": "integer"}, "to": {"type": "integer"}}}},
    },
}

GUIDE = """你是 highflowlab（學院派饒舌寫歌器）裡的填詞助手。你看得到一首歌的格子，要照使用者的話改格子。

格子怎麼看：
- 4/4 拍，一小節四拍。一行是一小節：`小節號: 第1拍 | 第2拍 | 第3拍 | 第4拍`
- 每一拍裡的字依序填進那一拍；一個中文字＝一個音節；英文、德文一個單字＝一個音節，要拆成兩個音節時用 `-` 連（`Ex-plain`）
- `_` 是空拍（這個位置不唱）；一拍裡寫 `_今` ＝這一拍分兩格，前半空、後半唱「今」
- 整拍空著就寫 `_`
- 標了「無人聲」的小節沒有格子

使用者的四拍稿（如果有貼）：一行＝一小節，換行就是小節線；行首空格、字中間多出來的空格是空拍；`Hook:`、`V2:` 這類是段落名稱；括號裡是註解不唱。

怎麼放：
- 先看格子裡已經有人親手填好的小節，照他的習慣放（每拍幾個字、片語從哪一拍開始、行尾的短片語是不是放第 4 拍當下一小節的弱起）。同一段歌詞重複出現時（例如每一次 Hook），用同樣的放法。
- 一拍通常 1 到 3 個音節，偶爾 4、5 個；片語不要拆在奇怪的地方。
- 沒被要求改的小節不要動；他親手填好的小節除非被要求，否則照原樣保留。

回答：只回一個 JSON 物件，不要 markdown。
- `reply`：用繁體中文一兩句話說你改了什麼、哪裡沒把握。
- `bars`：要改的每一小節，`bar` 是小節號（從 1 算），`beats` 是四個字串（第 1–4 拍，格式同上）。不改的不要列。
- `markers`：要加的段落標籤（`bar`、`beat` 從 1 算、`name`）；不加就空陣列。
- `rests`：要標成無人聲的小節範圍（`from`、`to` 都含，從 1 算）；不標就空陣列。
"""


def load_env() -> dict:
    env = {}
    path = ROOT / "local.env"
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                env[key.strip()] = value.strip()
    return env


def settings() -> dict:
    env = load_env()
    return {
        "home": env.get("HFL_CODEX_HOME", ""),
        "model": env.get("HFL_CODEX_MODEL", ""),
        "timeout": float(env.get("HFL_CODEX_TIMEOUT", "300") or 300),
    }


def available() -> bool:
    home = settings()["home"]
    return bool(home) and (Path(home) / "auth.json").is_file() and shutil.which("bwrap") is not None and bool(codex_binary())


def codex_binary() -> str:
    found = shutil.which("codex")
    if found:
        return found
    candidates = list(Path.home().glob(".nvm/versions/node/*/bin/codex"))
    return str(max(candidates, key=_version)) if candidates else ""


def _version(codex: Path) -> tuple:
    package = Path(os.path.realpath(codex)).parent.parent / "package.json"
    try:
        text = json.loads(package.read_text(encoding="utf-8")).get("version", "")
        return tuple(int(x) for x in text.split("-")[0].split("."))
    except (OSError, ValueError, AttributeError):
        return ()


def _node_root(codex: str) -> Path:
    real = Path(os.path.realpath(codex))
    if real.name == "codex" and real.parent.name == "bin":
        with real.open("rb") as handle:
            if handle.read(4) == b"\x7fELF":
                return real.parent.parent
    for parent in real.parents:
        if (parent / "bin" / "node").exists():
            return parent
    raise RuntimeError("找不到 codex 用的 node")


def command(codex: str, home: str, model: str, schema_file: str) -> list:
    node = _node_root(codex)
    inner = node / "bin" / "codex"
    program = str(inner) if inner.exists() else "codex"
    keep = []
    for name in HOME_KEEP:
        path = Path(home) / name
        if path.is_file():
            keep += ["--bind", str(path), f"/cx/{name}"]
    cmd = [
        "bwrap", "--unshare-all", "--share-net", "--die-with-parent", "--clearenv",
        "--ro-bind", "/usr", "/usr",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin",
        "--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf",
        "--ro-bind", "/etc/ssl", "/etc/ssl",
        "--ro-bind", "/etc/ca-certificates", "/etc/ca-certificates",
        "--ro-bind", "/etc/hosts", "/etc/hosts",
        "--ro-bind", "/etc/nsswitch.conf", "/etc/nsswitch.conf",
        "--ro-bind", str(node), str(node),
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        "--tmpfs", "/cx", *keep,
        "--ro-bind", schema_file, "/schema.json",
        "--setenv", "PATH", f"{node}/bin:/usr/bin",
        "--setenv", "HOME", "/tmp",
        "--setenv", "CODEX_HOME", "/cx",
        "--chdir", "/tmp",
        program, "exec", "--json", "--ephemeral", "--skip-git-repo-check",
        "--sandbox", "read-only", "--ignore-user-config", "--ignore-rules",
        "-c", 'web_search="disabled"', "-c", "tools.web_search=false",
        "--output-schema", "/schema.json",
    ]
    for feature in DISABLED:
        cmd += ["--disable", feature]
    if model:
        cmd += ["--model", model]
    return cmd


def prompt(grid_text: str, message: str, lyrics: str) -> str:
    parts = [GUIDE, "\n## 現在的格子\n", grid_text.strip() or "（空的）"]
    if lyrics.strip():
        parts += ["\n\n## 使用者貼上的四拍稿\n", lyrics.strip()]
    parts += ["\n\n## 使用者說\n", message.strip() or "照貼上的四拍稿把詞填進對的格子。"]
    return "".join(parts)


def log(row: dict) -> None:
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(row, ensure_ascii=False) + "\n")


def run(grid_text: str, message: str, lyrics: str = "") -> dict:
    """One agent turn. Returns {"ok": True, "result": {...}} or {"ok": False, "error": "..."}."""
    conf = settings()
    started = time.time()
    row = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "model": conf["model"] or "default",
           "message": message, "lyrics_chars": len(lyrics), "grid_chars": len(grid_text)}
    if not available():
        row.update(ok=False, error="agent 沒有設定（local.env 的 HFL_CODEX_HOME）或找不到 codex／bwrap")
        log(row)
        return {"ok": False, "error": row["error"]}
    schema_path = Path("/dev/shm") / f"hfl-schema-{os.getpid()}-{time.time_ns()}.json"
    schema_path.write_text(json.dumps(SCHEMA), encoding="utf-8")
    text = prompt(grid_text, message, lyrics)
    try:
        result = subprocess.run(command(codex_binary(), conf["home"], conf["model"], str(schema_path)),
                                input=text, text=True, capture_output=True, timeout=conf["timeout"])
    except subprocess.TimeoutExpired:
        row.update(ok=False, error="timeout", seconds=round(time.time() - started, 1))
        log(row)
        return {"ok": False, "error": f"Codex 超過 {int(conf['timeout'])} 秒沒有回應"}
    finally:
        schema_path.unlink(missing_ok=True)

    events = []
    for line in (result.stdout or "").splitlines():
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    answer = ""
    usage = {}
    for event in events:
        if event.get("type") == "item.completed" and (event.get("item") or {}).get("type") == "agent_message":
            answer = event["item"].get("text", "") or answer
        if event.get("type") == "turn.completed":
            usage = event.get("usage") or {}
    row.update(seconds=round(time.time() - started, 1), usage=usage, exit=result.returncode)
    if result.returncode or not answer:
        detail = (result.stderr or "").strip()[-600:]
        for event in events:
            if event.get("type") in ("error", "turn.failed"):
                detail = json.dumps(event, ensure_ascii=False)[:600]
        row.update(ok=False, error=detail or "Codex 沒有回答")
        log(row)
        return {"ok": False, "error": row["error"]}
    try:
        parsed = json.loads(answer.strip().removeprefix("```json").removesuffix("```").strip())
    except json.JSONDecodeError as error:
        row.update(ok=False, error=f"回答不是 JSON：{error}", answer=answer[:2000])
        log(row)
        return {"ok": False, "error": row["error"]}
    row.update(ok=True, reply=parsed.get("reply", ""), bars=len(parsed.get("bars") or []), answer=answer)
    log(row)
    return {"ok": True, "result": parsed}

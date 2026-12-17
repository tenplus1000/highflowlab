"""The writing agent: one turn of Codex or Claude that reads the grid (any pasted lyrics, the
beats the writer picked) and answers with the bars it wants to rewrite.

Backends: one per login the user names in local.env (accounts.py; a trailing number shows as
"… 2" on the page). Codex runs through codex_run.py: none of the user's own Codex setup, no tools,
the login files of one Codex home (bubblewrap where it exists, a private home elsewhere). Claude runs with no tools, no MCP servers and no settings (so no hooks), in an
empty folder, answering once into a JSON schema.

Configuration lives in `local.env` next to the repo root (not committed), all optional:
    HFL_CODEX_HOMES=mycodex=/home/me/.codex:other=/path/to/another/codex/home
    HFL_CLAUDE_HOMES=main=:work=/path/to/another/claude/config    (empty = the default ~/.claude)
    HFL_CODEX_MODEL=gpt-5.6-sol    HFL_CLAUDE_MODEL=sonnet    HFL_AGENT_TIMEOUT=300
Every call is appended to data/agent-log.jsonl.
"""

import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

import accounts
import codex_run
import convs

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "data" / "agent-log.jsonl"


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
- 先看格子裡已經有人親手填好的小節，照他的習慣放。同一段歌詞重複出現時（例如每一次 Hook），用同樣的放法。
- 沒被要求改的小節不要動；他親手填好的小節除非被要求，否則照原樣保留。

他的排法（從他親手排好的歌歸納；下面的例句是編的，只示範形狀）：
1. 一行稿常見的形狀是「主句＋行尾弱起」。先定兩個位置再填其他的：
   - 行尾那一兩三個字（屬於下一句的開頭，例如「我說」「如果」「需要你」）放第 4 拍，當下一小節的弱起。
   - 主句的最後一個字（通常是韻腳）單獨放第 3 拍，就算要把一個詞切開也一樣：`走在 | 路上的 | 人 | 我說`，不是 `走在 | 路上的人 | _ | 我說`。
2. 主句剩下的字分給第 1、2 拍，一拍 2～3 個，大致平均：4 個 2+2，6 個 3+3，5 個多半 2+3（詞界很明顯時照詞分，例如 `我們在 | 這裡`）。原稿的空格不是拍子分界，字照順序一路填過去：「慢慢 再往前 走去」排成 `慢慢再 | 往前走 | 去`。
3. 弱起只有一個字時放第 4 拍的後半拍：`_那`。
4. 主句以語氣詞結尾（啊、呢、喔、吧）時，句子落在第 1、2 拍，第 3 拍空或放下一句：`好不 | 好呢 | _ | 只想`。「A不A呢」拆 2+2。
5. 一行只有「上一句甩過來的韻腳＋弱起」（例如「走 跟誰」）：韻腳在第 1 拍，第 2、3 拍空，弱起在第 4 拍：`走 | _ | _ | 跟誰`。
6. 段落標題下第一行如果只有兩三個字、看起來是弱起，它屬於上一小節的第 4 拍。
7. 下一段（例如 Hook）要開始前的最後一小節，原稿行尾沒有弱起時，第 4 拍留空，不要硬塞字。
8. 字很少、字間有好幾個空格的行，可能是放慢、一字一頓，一行可以撐成兩小節。這種行沒把握，照最短的放法排，並在 reply 裡點出哪幾行。
9. 他有時會例外：把弱起的第一個字往前擠進第 3 拍（`做這 | 件事`），或照語意分組不照 3 個一拍。這些從文字看不出來，不要猜，照 1～2 條排就好。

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


def _homes(value: str, default: dict) -> dict:
    if not value:
        return default
    return accounts.parse_homes(value)


def settings() -> dict:
    env = load_env()
    home = Path.home()
    return {
        "codex": _homes(env.get("HFL_CODEX_HOMES", ""), {"codex": str(home / ".codex")}),
        "claude": _homes(env.get("HFL_CLAUDE_HOMES", ""), {"claude": ""}),
        "codex_model": env.get("HFL_CODEX_MODEL", ""),
        "claude_model": env.get("HFL_CLAUDE_MODEL", "sonnet"),
        "claude_model_set": bool(env.get("HFL_CLAUDE_MODEL")),
        "timeout": float(env.get("HFL_AGENT_TIMEOUT", env.get("HFL_CODEX_TIMEOUT", "300")) or 300),
    }


def label(key: str) -> str:
    return re.sub(r"(\D)(\d+)$", r"\1 \2", key)


def backends() -> list:
    """[{key, label, vendor, ok, models, default}] in the order the page shows them (accounts.py)."""
    conf = settings()
    # a name both vendors use cannot say which folder it means: neither is offered (see same_names())
    both = same_names()
    rows = accounts.accounts({k: v for k, v in conf["claude"].items() if k not in both},
                             {k: v for k, v in conf["codex"].items() if k not in both},
                             claude_ok=lambda home: bool(claude_binary()),
                             codex_ok=lambda home: bool(codex_binary()))
    for r in rows:   # a model set in local.env wins over the account's own default
        if r["vendor"] == "claude" and conf.get("claude_model_set"):
            r["default"] = conf["claude_model"]
        if r["vendor"] == "codex" and conf["codex_model"]:
            r["default"] = conf["codex_model"]
        if r["default"] and r["default"] not in {m["id"] for m in r["models"]}:
            r["models"] = [{"id": r["default"], "label": r["default"]}] + r["models"]
    return rows


def same_names() -> set:
    """Account names set for both Claude and Codex in local.env."""
    conf = settings()
    return set(conf["claude"]) & set(conf["codex"])


def problems() -> list:
    """What the page should tell about the account settings."""
    return [f"Claude 和 Codex 都有叫「{n}」的帳號，分不出是哪一個，兩個都先不列：請在 local.env 把其中一個改名"
            for n in sorted(same_names())]


def available() -> bool:
    return any(b["ok"] for b in backends())


def claude_binary() -> str:
    """The claude program; a launcher that starts this without a login shell has no ~/.local/bin on PATH."""
    return accounts.find_program("claude")


def codex_binary() -> str:
    found = accounts.find_program("codex")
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


def prompt(grid_text: str, message: str, lyrics: str, selection: str = "") -> str:
    parts = [GUIDE, "\n## 現在的格子\n", grid_text.strip() or "（空的）"]
    if selection.strip():
        parts += ["\n\n## 使用者選的格子（他說的「這段」「這幾格」就是這些；【】括起來的是選到的拍）\n", selection.strip()]
    if lyrics.strip():
        parts += ["\n\n## 使用者貼上的四拍稿\n", lyrics.strip()]
    parts += ["\n\n## 使用者說\n", message.strip() or "照貼上的四拍稿把詞填進對的格子。"]
    return "".join(parts)


INSTALL_GUIDE = """我在 highflowlab（寫歌器）裡，幫使用者在他這台電腦裝本機的分軌模型：把歌曲拆成 beat 和人聲兩軌。

我自己不能執行任何東西。要在他電腦上跑的指令，我寫在回覆裡、放進 ```run 開頭的區塊（一個區塊一個指令，一次只給一個）；
他看過按「執行」，寫歌器在他電腦上執行，結果自動傳回給我，我再決定下一步。他沒按就不會執行。

寫歌器怎麼找本機模型（照這個裝，裝好寫歌器就會自己用到）：
- 獨立的 Python 環境在：{home}（python -m venv 建立；不動系統的 Python）
- 裝進這個環境的套件：audio-separator（照顯示卡選：NVIDIA 用 audio-separator[gpu]，其他用 audio-separator[cpu]；Apple 晶片用 [cpu] 也會用到 MPS）
- 寫歌器呼叫的程式：{program}
- 模型：{model}，放在 {models}（用 --model_file_dir 指定；第一次跑會自己下載，約 900MB）
- 寫歌器這樣呼叫：{program} <音檔> --model_filename {model} --model_file_dir {models} --output_dir <資料夾> --output_format WAV
  產出檔名含 (Vocals) 和 (Instrumental) 的兩個 WAV。

這台電腦：{system}；寫歌器用的 shell：{shell}。現在{installed}。

做法：
1. 先只讀資訊（作業系統、顯示卡、Python 版本、磁碟空間），不改任何東西。
2. 會改動電腦的指令（建環境、安裝、下載）先說明會做什麼、大概多大、要多久，再給指令。
3. 裝好後用上面那行呼叫方式拿一段音檔實測（可以先用 ffmpeg 產生或截一段 30 秒的），確認兩個 WAV 都出來。
4. 出錯就讀結果找原因，換做法；不要叫他自己去查。
5. 全部好了，告訴他：回到寫歌器按「分軌」，雲端不能用時就會改用這台電腦的模型。

回覆用繁體中文，簡短。只用 reply 欄位說話；bars、markers、rests 一律給空陣列。"""


def install_prompt(message: str) -> str:
    import platform
    import runner
    import stems
    info = stems.setup()
    text = INSTALL_GUIDE.format(home=info["home"], program=info["program"], model=info["model"], models=info["models"],
                                system=f"{platform.system()} {platform.release()} {platform.machine()}",
                                shell=runner.shell("…")[0], installed="已經裝好了（可以直接實測）" if info["installed"] else "還沒裝")
    return text + "\n\n## 使用者說\n" + message.strip()


def log(row: dict) -> None:
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(row, ensure_ascii=False) + "\n")


def _claude(text: str, home: str, model: str, timeout: float, session: str = "", cwd: str = "", resume: bool = False):
    """(answer JSON text, usage, error). session: keep the conversation under this id (resume: it exists)."""
    env = {k: v for k, v in os.environ.items()
           if k not in ("CLAUDE_CONFIG_DIR", "CLAUDECODE", "CLAUDE_PID") and not k.startswith("CLAUDE_CODE_")}
    if home:
        env["CLAUDE_CONFIG_DIR"] = home
    cmd = [claude_binary() or "claude", "-p", "--output-format", "json", "--json-schema", json.dumps(SCHEMA),
           "--tools", "", "--strict-mcp-config", "--setting-sources", ""]
    if session:
        cmd += ["--resume", session] if resume else ["--session-id", session]
    else:
        cmd += ["--no-session-persistence"]
    if model:
        cmd += ["--model", model]
    if cwd:
        result = subprocess.run(cmd, input=text, text=True, capture_output=True, timeout=timeout, cwd=cwd, env=env)
    else:
        with tempfile.TemporaryDirectory(prefix="hfl-claude-") as tmp:
            result = subprocess.run(cmd, input=text, text=True, capture_output=True, timeout=timeout, cwd=tmp, env=env)
    try:
        out = json.loads(result.stdout or "{}")
    except json.JSONDecodeError:
        return "", {}, (result.stderr or result.stdout or "Claude 沒有回答").strip()[-600:]
    if out.get("is_error") or not out.get("structured_output"):
        return "", out.get("usage") or {}, str(out.get("result") or result.stderr or "Claude 沒有回答")[-600:]
    return json.dumps(out["structured_output"], ensure_ascii=False), {**(out.get("usage") or {}), "cost_usd": out.get("total_cost_usd")}, ""


def _codex(text: str, home: str, model: str, timeout: float, thread: str = "", persist: bool = False):
    """(answer JSON text, usage, error, thread id)."""
    result = codex_run.run(codex_binary(), home or str(Path.home() / ".codex"), text, timeout, model=model,
                           thread=thread, persist=persist, schema=SCHEMA)
    events = []
    for line in (result.stdout or "").splitlines():
        try:
            events.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    answer, usage, tid = "", {}, thread
    for event in events:
        if event.get("type") == "thread.started":
            tid = event.get("thread_id") or tid
        if event.get("type") == "item.completed" and (event.get("item") or {}).get("type") == "agent_message":
            answer = event["item"].get("text", "") or answer
        if event.get("type") == "turn.completed":
            usage = event.get("usage") or {}
    if result.returncode or not answer:
        detail = (result.stderr or "").strip()[-600:]
        for event in events:
            if event.get("type") in ("error", "turn.failed"):
                detail = json.dumps(event, ensure_ascii=False)[:600]
        return "", usage, detail or "Codex 沒有回答", tid
    return answer, usage, "", tid


def run(grid_text: str, message: str, lyrics: str = "", backend: str = "codex", selection: str = "",
        model: str = "", conv: str = "", single: bool = True, history: str = "", keep: bool = False,
        purpose: str = "") -> dict:
    """One agent turn. single: answer once and forget (the old way). Otherwise the turn belongs to a
    conversation: `conv` continues one, no `conv` starts one (named from the message).
    history: earlier single-shot exchanges to carry into a conversation that starts now.
    keep: a conversation that starts now is saved at once (the writer asked); otherwise it goes on unsaved.
    Returns {"ok": True, "result": {...}, "conv": {...}?} or {"ok": False, "error": "..."}."""
    conf = settings()
    started = time.time()
    if backend in same_names():
        return {"ok": False, "error": problems()[0] if len(problems()) == 1 else "；".join(problems())}
    rows = {b["key"]: b for b in backends()}
    current = None
    if conv:
        try:
            current = convs.get(conv)
        except (OSError, ValueError):
            return {"ok": False, "error": "找不到這個對話"}
        if current.get("room"):
            return {"ok": False, "error": f"這個對話已經在房間裡（{current['room']['member']}），從房間成員跟它講"}
        backend = current["backend"]
        purpose = current.get("purpose") or purpose
    info = rows.get(backend)
    if not info or not info["ok"]:
        return {"ok": False, "error": f"{label(backend)} 沒有設定好（找不到登入檔或指令）"}
    is_claude = info["vendor"] == "claude"
    if current and current["vendor"] != info["vendor"]:
        return {"ok": False, "error": "對話不能換廠商"}
    model = model or (current or {}).get("model") or info["default"]
    row = {"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "backend": backend, "model": model or "default",
           "message": message, "lyrics_chars": len(lyrics), "grid_chars": len(grid_text), "selection": selection,
           "single": single, "conv": conv}
    # install: the helper that sets up local stems (no grid; it proposes commands the person runs)
    text = install_prompt(message) if purpose == "install" else prompt(grid_text, message, lyrics, selection)
    if history.strip() and not conv:
        text = "## 先前的對話（照這個脈絡接著聊）\n" + history.strip() + "\n\n" + text
    if not single and not current:
        current = convs.create(backend, info["vendor"], model,
                               "安裝本機分軌" if purpose == "install" else convs.name_from(message or lyrics), kept=keep)
        if purpose:
            current = convs.save({**current, "purpose": purpose})   # reopened later, it is still the install helper
        row["conv"] = current["id"]
    name = "Claude" if is_claude else "Codex"
    home = conf["claude" if is_claude else "codex"][backend]
    try:
        if is_claude:
            session, resume = "", False
            if current:
                resume = bool(current["session"])
                session = current["session"] or str(uuid.uuid4())
            answer, usage, error = _claude(text, home, model, conf["timeout"], session, current["cwd"] if current else "", resume)
            if current and not error:
                current["session"] = session
        else:
            answer, usage, error, tid = _codex(text, home, model, conf["timeout"],
                                               current["session"] if current else "", persist=bool(current))
            if current and tid:
                current["session"] = tid
    except subprocess.TimeoutExpired:
        row.update(ok=False, error="timeout", seconds=round(time.time() - started, 1))
        log(row)
        return {"ok": False, "error": f"{name} 超過 {int(conf['timeout'])} 秒沒有回應"}
    row.update(seconds=round(time.time() - started, 1), usage=usage)
    if current:
        current = convs.after_turn(current["id"], current["session"], model)
        if current is None:   # dropped while the model was answering: the answer belongs to nothing now
            row.update(ok=False, error="dropped")
            log(row)
            return {"ok": False, "dropped": True, "error": "這段對話在回覆前被捨棄了，回覆不套用"}
    if error:
        row.update(ok=False, error=error)
        log(row)
        return {"ok": False, "error": error, "conv": current}
    try:
        parsed = json.loads(answer.strip().removeprefix("```json").removesuffix("```").strip())
    except json.JSONDecodeError as err:
        row.update(ok=False, error=f"回答不是 JSON：{err}", answer=answer[:2000])
        log(row)
        return {"ok": False, "error": row["error"], "conv": current}
    row.update(ok=True, reply=parsed.get("reply", ""), bars=len(parsed.get("bars") or []), answer=answer)
    log(row)
    return {"ok": True, "result": parsed, "conv": current}

"""Guards over the whole repo, one per kind of mistake that was fixed in one place and left in another.

A fix for a bug of one of these kinds is not done until the rule here covers it; a new kind of bug
gets a new rule here, written so it fails anywhere in the code, not only where it was first found.
"""
import ast
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = sorted((ROOT / "tools").glob("*.py"))
APP = (ROOT / "src" / "app.js").read_text(encoding="utf-8")
CROSS = (ROOT / "tests" / "test_cross_system.py").read_text(encoding="utf-8")


def source(path):
    return path.read_text(encoding="utf-8")


def functions_with(pattern):
    """(file, function) for every Python function in tools/ whose body matches pattern; code outside
    any function that matches is reported with function None."""
    hits = []
    for path in TOOLS:
        text = source(path)
        tree = ast.parse(text)
        covered = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                body = ast.get_source_segment(text, node) or ""
                if re.search(pattern, body):
                    hits.append((path.name, node.name))
                covered.update(range(node.lineno, (node.end_lineno or node.lineno) + 1))
        for n, line in enumerate(text.splitlines(), 1):
            if n not in covered and re.search(pattern, line) and not line.lstrip().startswith("#"):
                hits.append((path.name, None))
    return hits


# What depends on the system it runs on.
SYSTEM = r'sys\.platform|os\.name\b|/proc/|"bwrap"|/usr/bin/security|os\.symlink|os\.pathsep|\.exe"'


def test_system_specific_code_lives_in_functions_each_tested_for_other_systems():
    hits = functions_with(SYSTEM)
    assert all(fn for _, fn in hits), f"system-specific code outside a function: {hits}"
    untested = sorted({f"{f}:{fn}" for f, fn in hits if fn and not re.search(rf"\b{fn}\b", CROSS)})
    assert not untested, ("these depend on the system but tests/test_cross_system.py never exercises "
                          f"them (pretend to be the other systems there): {untested}")


def test_lists_of_folders_are_not_split_on_a_colon():
    # "name=C:\\x" on Windows: lists of folders are split like PATH (os.pathsep / accounts.parse_homes)
    bad = [p.name for p in TOOLS if re.search(r"""\.split\(\s*["']:["']\s*\)""", source(p))]
    assert not bad, f'split(":") on a list (use os.pathsep / accounts.parse_homes): {bad}'


def test_virtual_env_programs_come_from_one_place():
    bad = [f"{f}:{fn}" for f, fn in functions_with(r'"\.venv"') if fn != "venv_program"]
    assert not bad, f'.venv paths built by hand (bin/ vs Scripts\\ on Windows; use accounts.venv_program): {bad}'


def test_no_built_in_account_names():
    # accounts are whatever the user names in their own settings
    pattern = re.compile(r"\b(claude|codex)[-_ ]?([0-9]+|alt|b)\b", re.I)
    files = TOOLS + [ROOT / "src" / "app.js", ROOT / "index.html", ROOT / "README.md", ROOT / "README.zh-TW.md"]
    bad = [f"{p.name}:{m.group(0)}" for p in files for m in pattern.finditer(source(p))]
    assert not bad, f"account names written into the code (they come from settings): {bad}"


def test_shared_files_match_the_sample_picker_copy():
    other = ROOT.parent / "samplepick"
    for name in ("accounts.py", "codex_run.py"):
        theirs = other / name
        if theirs.exists():
            assert theirs.read_bytes() == (ROOT / "tools" / name).read_bytes(), \
                f"{name} differs from {theirs}: the two copies are one file, change both"


def js_blocks():
    """name -> body for each top-level function in app.js, plus each event handler."""
    blocks = {}
    starts = [(m.start(), m.group(2)) for m in re.finditer(r"^(async )?function (\w+)", APP, re.M)]
    starts += [(m.start(), f"handler:{m.group(1)}:{m.group(2)}")
               for m in re.finditer(r"^\$\('([^']+)'\)\.addEventListener\('(\w+)'", APP, re.M)]
    starts.sort()
    for (pos, name), nxt in zip(starts, starts[1:] + [(len(APP), "")]):
        body = APP[pos:nxt[0]]
        end = re.search(r"\n\}\)?;?\n", body)          # the block closes at a top-level } or });
        blocks[name] = body[:end.end()] if end else body
    return blocks


# Helpers only ever called from guarded entries, and the reply handler itself.
NOT_AN_ENTRY = {"leaveConv", "useConv", "loadAgents", "sendAgent", "leaveUnsaved", "busyNow", "callIntoRoom"}


def test_every_switch_waits_while_the_agent_answers():
    # changing who answers or which conversation goes on while a reply is coming undid saves and
    # mixed conversations; every entry that does it must ask busyNow (or leaveUnsaved, which does)
    unguarded = [name for name, body in js_blocks().items()
                 if name not in NOT_AN_ENTRY
                 and re.search(r"\bleaveConv\(|\bagentWho = |\buseConv\(|\bagentSingle = ", body)
                 and not re.search(r"\bbusyNow\(|\bleaveUnsaved\(", body)]
    assert not unguarded, f"switches the agent or conversation without waiting for a reply: {unguarded}"


def test_the_shared_checks_exist():
    # the rule above only means something if the checks it asks for are there
    for name in ("busyNow", "leaveUnsaved"):
        assert re.search(rf"^(async )?function {name}\(", APP, re.M), f"{name} is called but not defined in app.js"


def test_every_agent_button_checks_before_it_opens():
    # a menu that opens while a reply is coming lets a switch be picked and only refused after;
    # each button's own handler asks busyNow first
    blocks = js_blocks()
    for name in ("acctMenu", "modelMenu", "memberMenu", "convMenu", "startSaving", "sendAgent"):
        body = blocks.get(name, "")
        assert body, f"{name} is gone"
        first = [ln.strip() for ln in body.splitlines()[1:] if ln.strip() and not ln.strip().startswith("//")]
        assert any("busyNow()" in ln for ln in first[:2]), f"{name} does not ask busyNow first: {first[:2]}"


def test_busy_covers_everything_in_flight():
    body = js_blocks()["busyNow"]
    for flag in ("agentBusy", "roomPosting"):
        assert flag in body, f"busyNow does not look at {flag}"
    assert re.search(r"finally \{\s*roomPosting = false", APP), "roomPosting is not cleared when the post ends"


def test_sending_to_the_room_is_busy_before_anything_is_awaited():
    body = js_blocks()["sendToRoom"]
    assert body.index("roomPosting = true") < body.index("await "), "something is awaited before sending counts as busy"


def test_every_room_command_result_is_checked():
    # a second room command whose exit status is ignored reports success for a half-done change
    text = source(ROOT / "tools" / "convs.py")
    for m in re.finditer(r"(\w+) = subprocess\.run\(\[str\(ROOM_BIN\)", text):
        assert re.search(rf"\b{m.group(1)}\.returncode", text[m.end():m.end() + 800]), \
            f"the result of a room command ({m.group(1)}) is not checked"
    assert not re.search(r"^\s+subprocess\.run\(\[str\(ROOM_BIN\)", text, re.M), "a room command whose result is dropped"


def test_a_conversation_from_the_server_is_taken_in_one_place():
    # updating only the conversation going on left the list and the room state behind
    outside = [name for name, body in js_blocks().items()
               if name not in ("takeConv", "useConv", "leaveConv", "loadAgents", "setConv")
               and re.search(r"\bagentConv = (?!null)|\bagentConvs = \[", body)]
    assert not outside, f"conversations taken from the server outside takeConv: {outside}"


def test_the_file_follows_the_title_from_every_way_it_can_change():
    # the title once followed only typing; a title an agent wrote stayed filed as 未命名
    blocks = js_blocks()
    assert "followTitle" in blocks["persist"], "saving does not check the file name against the title"
    assert "followTitle" in blocks["connectFiles"], "opening a song does not check its file name"
    assert re.search(r"onRemote:[\s\S]{0,400}followTitle\(", APP), "a file changed by another program is not checked"
    assert "renameToTitle" not in re.sub(r"function (followTitle|renameToTitle)[\s\S]*?\n}\n", "", APP).replace(
        "$('#title').addEventListener('change', () => { clearTimeout(renameTimer); renameToTitle(); });", ""), \
        "renaming started from somewhere other than followTitle"


def test_the_install_helper_never_goes_to_a_room_member():
    # it proposes commands that run on this computer when pressed: only the writer's own account answers
    app = source(ROOT / "src" / "app.js")
    send = app[app.index("async function sendAgent()"):]
    assert "install && choice.room" in send[:send.index("fetch(")], "sendAgent must refuse install turns to a room member"
    for fn in ("async function pickRoom(", "async function callIntoRoom("):
        body = app[app.index(fn):]
        assert "installing()" in body[:body.index("\n}\n")], f"{fn} must refuse while the install helper is open"


def test_commands_belong_to_their_install_conversation():
    # a command left behind by a conversation that was left or dropped never runs, and its output goes nowhere
    app = source(ROOT / "src" / "app.js")
    run = app[app.index("async function runCommand("):]
    run = run[:run.index("\n}\n")]
    assert run.count("runStillHere(bar)") >= 2, "check the conversation before running and before sending the result back"
    leave = app[app.index("function leaveConv() {"):]
    assert "setConv(null)" in leave[:leave.index("\n}\n")], "leaving goes through setConv (which ends the helper)"
    set_conv = app[app.index("function setConv(v) {"):]
    set_conv = set_conv[:set_conv.index("\n}\n")]
    assert "retireRuns()" in set_conv, "every change of conversation retires commands that are not its own"
    assert "moveDraft(" in set_conv, "what was typed stays with the conversation it was typed for"
    serve = source(ROOT / "tools" / "serve.py")
    assert '.get("purpose") == "install"' in serve, "the server runs commands only for an install conversation"


def test_the_conversation_changes_in_one_place():
    # setConv ends the install helper when another conversation takes over: a second way in would skip it
    app = source(ROOT / "src" / "app.js")
    sets = [m.start() for m in re.finditer(r"\bagentConv = ", app)]
    allowed = [app.index("let agentConv = null"), app.index("function setConv(v) {")]
    stray = [app.count("\n", 0, at) + 1 for at in sets if not any(0 <= at - a < 120 for a in allowed)]
    assert not stray, f"agentConv set outside setConv (lines {stray}): use setConv so the install helper ends"


def test_whom_the_box_is_for_changes_only_through_move_draft():
    # opening the helper changed it by hand and filed the helper's draft as another conversation's
    app = source(ROOT / "src" / "app.js")
    stray = [app.count("\n", 0, m.start()) + 1 for m in re.finditer(r"(?<!let )\b(agentConv|installNext) = ", app)
             if "moveDraft(() => {" not in app[max(0, m.start() - 160):m.start()]]
    assert not stray, f"agentConv / installNext changed outside moveDraft (lines {stray}): drafts would follow the wrong one"


def page_ancestry():
    """id -> the ids and classes of the element and everything it sits in, from index.html."""
    from html.parser import HTMLParser
    VOID = {"input", "img", "br", "hr", "meta", "link", "source", "wbr"}

    class P(HTMLParser):
        def __init__(self):
            super().__init__()
            self.stack, self.found = [], {}

        def handle_starttag(self, tag, attrs):
            a = dict(attrs)
            me = ({f"#{a['id']}"} if a.get("id") else set()) | {f".{c}" for c in (a.get("class") or "").split()}
            here = set().union(*self.stack, me) if self.stack else me
            if a.get("id"):
                self.found[a["id"]] = here
            if tag not in VOID:
                self.stack.append(me)

        def handle_endtag(self, tag):
            if tag not in VOID and self.stack:
                self.stack.pop()

    parser = P()
    parser.feed(source(ROOT / "index.html"))
    return parser.found


def test_panels_that_use_the_picked_beats_keep_them():
    # A press outside the grid lets go of the picked beats; a panel whose buttons act on them must
    # be spared (it, or what it sits in, listed in that handler; .keeps-pick marks such a panel), or
    # the press empties the pick before its button reads it and the change lands on the whole song.
    app = source(ROOT / "src" / "app.js")
    clear = re.search(r"closest\('([^']*)'\) && picked\.size\) \{ picked = new Set\(\)", app)
    assert clear, "the handler that lets go of the picked beats moved: update this guard"
    spared = {x.strip() for x in clear.group(1).split(",")}
    assert ".keeps-pick" in spared
    where = page_ancestry()
    bad = []
    for name, body in js_blocks().items():
        m = re.match(r"handler:#([\w-]+):click$", name)
        first = body.split("\n", 1)[0]
        if first.rstrip().endswith(");"):          # a one-line handler: only that line is it
            body = first
        if m and re.search(r"\bpicked\b", body) and not (where.get(m.group(1), set()) & spared):
            bad.append(m.group(1))
    assert not bad, f"these panels read the picked beats on a click but a press on them lets the pick go: {bad}"


def test_water_motion_does_not_restart_a_css_transition_each_frame():
    # Water.bob moves many surfaces on every frame. Transitioning that same property
    # makes the browser rebuild compositing layers continuously during playback.
    css = source(ROOT / "styles.css")
    surface = re.search(r"^\.surface\s*\{([^}]*)\}", css, re.M).group(1)
    motion = re.findall(r"([\w-]+)\s*:[^;]*var\(--bob\)", surface)
    assert motion, "the surface should still move with the ripples"
    transitions = re.findall(r"\btransition(?:-property)?\s*:\s*([^;]+)", surface)
    for value in transitions:
        for prop in [*motion, "all"]:
            assert not re.search(rf"\b{prop}\b", value), f"water motion would restart {prop} transitions"

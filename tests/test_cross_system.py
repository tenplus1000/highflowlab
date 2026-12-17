"""System-specific parts, run here by pretending to be the other system."""
import json
import os
import stat
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import accounts  # noqa: E402
import codex_run  # noqa: E402


def test_macos_claude_login_in_the_keychain(tmp_path, monkeypatch):
    home = tmp_path / "team"
    home.mkdir()
    monkeypatch.setattr(accounts, "system", lambda: "darwin")
    seen = []
    monkeypatch.setattr(accounts, "in_keychain", lambda name: seen.append(name) or True)
    assert accounts.claude_signed_in(home)               # no .credentials.json, the Keychain has it
    assert seen[0].startswith("Claude Code-credentials-")  # a folder other than ~/.claude has its own item
    monkeypatch.setattr(accounts, "system", lambda: "linux")
    assert not accounts.claude_signed_in(home)           # elsewhere only the file counts


def test_codex_login_in_the_keyring_is_not_usable_by_a_page(tmp_path):
    (tmp_path / "config.toml").write_text('cli_auth_credentials_store = "keyring"\n')
    assert accounts.codex_keyring(tmp_path)
    assert not accounts.codex_signed_in(tmp_path)        # the private home could not follow it there
    (tmp_path / "auth.json").write_text("{}")
    assert accounts.codex_signed_in(tmp_path)


def test_account_lists_on_windows_keep_drive_letters():
    assert accounts.parse_homes(r"main=C:\Users\a\.claude;side=D:\b", sep=";") == {
        "main": r"C:\Users\a\.claude", "side": r"D:\b"}
    assert accounts.parse_homes("main=:work=/x/y", sep=":") == {"main": "", "work": "/x/y"}


def test_venv_programs_on_each_system(tmp_path):
    assert accounts.venv_program(tmp_path, "python", windows=True) == tmp_path / ".venv" / "Scripts" / "python.exe"
    assert accounts.venv_program(tmp_path, "yt-dlp", windows=False) == tmp_path / ".venv" / "bin" / "yt-dlp"


def test_program_found_outside_path(tmp_path, monkeypatch):
    monkeypatch.setenv("PATH", "")
    folder = tmp_path / "bin"
    folder.mkdir()
    prog = folder / "claude"
    prog.write_text("#!/bin/sh\n")
    prog.chmod(prog.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setattr(accounts, "BIN_DIRS", (str(folder),))
    assert accounts.find_program("claude") == str(prog)


def _fake_codex(tmp_path) -> Path:
    """A stand-in codex: records where it ran, rewrites the login, writes a session file when kept."""
    prog = tmp_path / "fakecodex"
    prog.write_text(f"""#!{sys.executable}
import json, os, sys, pathlib
home = pathlib.Path(os.environ["CODEX_HOME"])
json.dump({{"cwd": os.getcwd(), "home": str(home), "files": sorted(p.name for p in home.iterdir()),
           "args": sys.argv[1:]}}, open({str(tmp_path / 'seen.json')!r}, "w"))
(home / "auth.json").write_text("refreshed")          # codex refreshing the login
if "--ephemeral" not in sys.argv:
    d = home / "sessions" / "2026" / "12" / "17"
    d.mkdir(parents=True, exist_ok=True)
    (d / "rollout-x-thread-1.jsonl").write_text("{{}}")
print(json.dumps({{"type": "thread.started", "thread_id": "thread-1"}}))
""")
    prog.chmod(prog.stat().st_mode | stat.S_IEXEC)
    return prog


def test_without_bwrap_the_turn_runs_in_a_private_home(tmp_path, monkeypatch):
    monkeypatch.setattr(codex_run, "use_bwrap", lambda: False)
    account = tmp_path / "account"
    account.mkdir()
    (account / "auth.json").write_text("old")
    (account / "AGENTS.md").write_text("the user's own instructions")
    (account / "config.toml").write_text("[hooks]\n")
    out = codex_run.run(str(_fake_codex(tmp_path)), account, "hi", 30, persist=True, schema={"type": "object"})
    assert out.returncode == 0
    seen = json.loads((tmp_path / "seen.json").read_text())
    assert seen["home"] != str(account) and seen["cwd"] != os.getcwd()
    assert "AGENTS.md" not in seen["files"] and "config.toml" not in seen["files"]
    assert "--ignore-user-config" in seen["args"] and "--output-schema" in seen["args"]
    assert (account / "auth.json").read_text() == "refreshed"            # the refreshed login went back
    assert list((account / "sessions").rglob("*thread-1.jsonl"))       # the thread is in the account


def test_bwrap_line_keeps_only_the_login_files(tmp_path):
    (tmp_path / "auth.json").write_text("x")
    (tmp_path / "AGENTS.md").write_text("x")
    cmd = codex_run.bwrap_command("/usr/bin/true", tmp_path, codex_run.exec_args(), False, "")
    binds = [cmd[i + 1] for i, a in enumerate(cmd) if a == "--bind"]
    assert binds == [str(tmp_path / "auth.json")]


def test_home_given_with_tilde_or_relative(tmp_path, monkeypatch):
    monkeypatch.setattr(codex_run, "use_bwrap", lambda: False)
    monkeypatch.setenv("HOME", str(tmp_path))
    account = tmp_path / "acc"
    account.mkdir()
    (account / "auth.json").write_text("old")
    prog = _fake_codex(tmp_path)
    codex_run.run(str(prog), "~/acc", "hi", 30)
    assert "auth.json" in json.loads((tmp_path / "seen.json").read_text())["files"]
    monkeypatch.chdir(tmp_path)
    (account / "auth.json").write_text("old")
    codex_run.run(str(prog), "acc", "hi", 30)
    assert "auth.json" in json.loads((tmp_path / "seen.json").read_text())["files"]


def test_copied_login_never_rolls_back_another_turn(tmp_path, monkeypatch):
    monkeypatch.setattr(codex_run, "use_bwrap", lambda: False)
    monkeypatch.setattr(codex_run.os, "symlink", lambda *a, **k: (_ for _ in ()).throw(OSError("no links")))
    account = tmp_path / "acc"
    account.mkdir()
    (account / "auth.json").write_text("v1")
    quiet = tmp_path / "quiet"                     # a codex that does not touch the login
    quiet.write_text(f"#!{sys.executable}\nimport pathlib\npathlib.Path({str(account / 'auth.json')!r}).write_text('v2')\n")
    quiet.chmod(quiet.stat().st_mode | stat.S_IEXEC)
    codex_run.run(str(quiet), account, "hi", 30)   # meanwhile another turn wrote v2
    assert (account / "auth.json").read_text() == "v2"
    codex_run.run(str(_fake_codex(tmp_path)), account, "hi", 30)
    assert (account / "auth.json").read_text() == "refreshed"   # this turn's own refresh does go back


def test_youtube_import_entry_points_load(tmp_path, monkeypatch):
    import yt_import
    monkeypatch.setattr(yt_import, "ROOT", tmp_path)
    monkeypatch.setenv("HOME", str(tmp_path))
    try:
        yt_import.ytdlp()
    except yt_import.Stop as stop:          # nothing installed here: it says so, it does not crash
        assert "yt-dlp" in str(stop)
    venv = accounts.venv_program(tmp_path, "yt-dlp")
    venv.parent.mkdir(parents=True)
    venv.write_text("")
    assert yt_import.ytdlp() == str(venv)


def test_room_account_names_on_windows(monkeypatch):
    import convs
    monkeypatch.setattr(convs.os, "pathsep", ";")
    monkeypatch.setenv("ROOMS_CODEX_HOMES", r"main=C:\Users\a\.codex;team=D:\codex-team")
    monkeypatch.setattr(convs.os.path, "realpath", lambda p: p)
    monkeypatch.setattr(convs.os.path, "expanduser", lambda p: p)
    assert convs.room_account("codex", r"D:\codex-team") == "team"


def test_a_login_deleted_meanwhile_is_not_brought_back(tmp_path, monkeypatch):
    monkeypatch.setattr(codex_run, "use_bwrap", lambda: False)
    monkeypatch.setattr(codex_run.os, "symlink", lambda *a, **k: (_ for _ in ()).throw(OSError("no links")))
    account = tmp_path / "acc"
    account.mkdir()
    (account / "auth.json").write_text("v1")
    prog = tmp_path / "logout"                     # refreshes its copy while the account logs out
    prog.write_text(f"""#!{sys.executable}
import os, pathlib
pathlib.Path(os.environ["CODEX_HOME"], "auth.json").write_text("refreshed")
pathlib.Path({str(account / 'auth.json')!r}).unlink()
""")
    prog.chmod(prog.stat().st_mode | stat.S_IEXEC)
    codex_run.run(str(prog), account, "hi", 30)
    assert not (account / "auth.json").exists()


def test_link_or_copy_copies_where_links_are_not_allowed(tmp_path, monkeypatch):
    # Windows without the right to make links: files and folders are copied instead
    src_file = tmp_path / "auth.json"
    src_file.write_text("x")
    src_dir = tmp_path / "sessions"
    (src_dir / "a").mkdir(parents=True)
    (src_dir / "a" / "t.jsonl").write_text("{}")
    monkeypatch.setattr(codex_run.os, "symlink", lambda *a, **k: (_ for _ in ()).throw(OSError("no links")))
    codex_run._link_or_copy(src_file, tmp_path / "copy.json")
    codex_run._link_or_copy(src_dir, tmp_path / "copied")
    assert (tmp_path / "copy.json").read_text() == "x" and not (tmp_path / "copy.json").is_symlink()
    assert (tmp_path / "copied" / "a" / "t.jsonl").exists()


def test_install_helper_commands_run_in_each_systems_shell(monkeypatch):
    import runner
    seen = {}

    class Fake:
        pid = 1
        stdout = iter(["ok\n"])
        def wait(self, timeout=None):
            return 0
        def terminate(self):
            seen["terminated"] = True

    def popen(cmd, **kw):
        seen.update(cmd=cmd, kw=kw)
        return Fake()
    monkeypatch.setattr(runner.subprocess, "Popen", popen)
    for system, first in (("nt", "powershell"), ("posix", None)):
        monkeypatch.setattr(runner.os, "name", system)
        runner._runs.clear()
        out = runner.start("echo hi")
        assert seen["cmd"] == runner.shell("echo hi") and seen["cmd"][-1] == "echo hi"
        if first:
            assert seen["cmd"][0] == first and seen["kw"]["start_new_session"] is False
        else:
            assert seen["cmd"][0].endswith(("bash", "sh")) and seen["kw"]["start_new_session"] is True
        runner.stop(out["id"])            # stopping works the system's way (or the run is already done)
    runner._runs.clear()

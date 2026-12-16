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


def test_codex_login_in_the_keyring(tmp_path):
    (tmp_path / "config.toml").write_text('cli_auth_credentials_store = "keyring"\n')
    assert accounts.codex_signed_in(tmp_path)
    (tmp_path / "config.toml").write_text('model = "x"\n')
    assert not accounts.codex_signed_in(tmp_path)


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

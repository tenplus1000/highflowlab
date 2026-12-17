import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import accounts  # noqa: E402
import convs  # noqa: E402


def make_codex(tmp, name, models, default=None, signed_in=True):
    home = tmp / name
    home.mkdir()
    if signed_in:
        (home / "auth.json").write_text("{}")
    (home / "models_cache.json").write_text(json.dumps({"models": models}))
    if default:
        (home / "config.toml").write_text(f'model = "{default}"\n[profiles.x]\nmodel = "other"\n')
    return home


def test_codex_models_listed_hidden_dropped_and_sorted(tmp_path):
    home = make_codex(tmp_path, "c1", [
        {"slug": "b", "display_name": "B", "visibility": "list", "priority": 2},
        {"slug": "hidden", "visibility": "hide", "priority": 0},
        {"slug": "a", "display_name": "A", "visibility": "list", "priority": 1},
    ], default="b")
    rows = accounts.accounts({}, {"codex1": str(home)})
    assert rows[0]["models"] == [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}]
    assert rows[0]["default"] == "b"          # top-level model only, not a profile's
    assert rows[0]["vendor"] == "codex" and rows[0]["ok"] is True
    assert rows[0]["label"] == "codex 1"


def test_account_not_signed_in_is_not_ok(tmp_path):
    home = make_codex(tmp_path, "c2", [{"slug": "a", "visibility": "list"}], signed_in=False)
    assert accounts.accounts({}, {"acct2": str(home)})[0]["ok"] is False


def test_claude_models_and_default(tmp_path):
    home = tmp_path / "cl"
    home.mkdir()
    (home / "settings.json").write_text(json.dumps({"model": "opus"}))
    row = accounts.accounts({"claude1": str(home)}, {})[0]
    assert [m["id"] for m in row["models"]] == ["opus", "sonnet", "haiku", "fable"]
    assert row["default"] == "opus" and row["vendor"] == "claude"


def test_conversation_names_and_room_names(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    assert convs.name_from("  把第二句\n改成一樣 ") == "把第二句"
    assert convs.name_from("一" * 20) == "一" * 16 + "…"
    c = convs.create("claude1", "claude", "haiku", "測試：暗號「鯨魚」")
    assert convs.get(c["id"])["backend"] == "claude1" and Path(c["cwd"]).is_dir()
    assert convs.member_name(c, set()) == "測試暗號鯨魚"
    assert convs.member_name(c, {"測試暗號鯨魚"}) == "測試暗號鯨魚2"
    assert [v["id"] for v in convs.listing()] == [c["id"]]
    assert convs.rename(c["id"], "新名字")["name"] == "新名字"


def test_cannot_call_into_room_before_first_turn(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    c = convs.create("codex1", "codex", "", "x")
    try:
        convs.call_into_room(c["id"], "R1", set(), str(tmp_path))
    except ValueError as err:
        assert "還沒聊過" in str(err)
    else:
        raise AssertionError("should refuse")


def test_not_called_into_room_when_the_conversation_is_not_on_disk(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    home = tmp_path / "codexhome"
    (home / "sessions" / "2026" / "12" / "17").mkdir(parents=True)
    c = convs.create("codex1", "codex", "", "x")
    c["session"] = "thread-abc"
    convs.save(c)
    assert convs.saved_on_disk(c, str(home)) is False
    try:
        convs.call_into_room(c["id"], "R1", set(), str(home))
    except RuntimeError as err:
        assert "沒有存到" in str(err)
    else:
        raise AssertionError("should refuse")
    assert convs.get(c["id"])["room"] is None          # the conversation stays, not registered
    (home / "sessions" / "2026" / "12" / "17" / "rollout-x-thread-abc.jsonl").write_text("{}")
    assert convs.saved_on_disk(c, str(home)) is True
    claude_home = tmp_path / "claudehome"
    (claude_home / "projects" / "-tmp-x").mkdir(parents=True)
    k = {"vendor": "claude", "session": "sid-1"}
    assert convs.saved_on_disk(k, str(claude_home)) is False
    (claude_home / "projects" / "-tmp-x" / "sid-1.jsonl").write_text("{}")
    assert convs.saved_on_disk(k, str(claude_home)) is True


def test_conversation_moved_out_elsewhere_is_out_of_the_room(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    a = convs.create("claude1", "claude", "", "a")
    b = convs.create("claude1", "claude", "", "b")
    a["room"] = {"id": "R1", "member": "甲"}
    b["room"] = {"id": "R1", "member": "乙"}
    convs.save(a)
    convs.save(b)
    convs.forget_rooms_left({"甲", "別人"})
    assert convs.get(a["id"])["room"] == {"id": "R1", "member": "甲"}
    assert convs.get(b["id"])["room"] is None


def test_calling_into_room_uses_the_room_tools_adopt(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    home = tmp_path / "home"
    (home / "projects" / "-x").mkdir(parents=True)
    monkeypatch.setenv("ROOMS_CLAUDE_HOMES", f"claude=/nowhere:claude2={home}")
    c = convs.create("acct2", "claude", "haiku", "再進房")
    c["session"] = "sid-9"
    c["cwd"] = "/w"
    convs.save(c)
    (home / "projects" / "-x" / "sid-9.jsonl").write_text("{}")
    calls = []

    class Done:
        returncode = 0
        stdout = stderr = ""

    monkeypatch.setattr(convs.subprocess, "run", lambda cmd, **kw: calls.append(cmd[1:]) or Done())
    convs.call_into_room(c["id"], "R1", set(), str(home))
    # one command does it all, as the writer, with the room's own name for this account folder
    assert calls == [["adopt", "sid-9", "--user", "--room", "R1", "--account", "claude2", "--name", "再進房",
                      "--model", "haiku", "--cwd", "/w"]]
    assert convs.get(c["id"])["room"] == {"id": "R1", "member": "再進房"}


def test_account_folder_the_room_does_not_know_is_refused(monkeypatch):
    monkeypatch.setenv("ROOMS_CODEX_HOMES", "codex=/a")
    try:
        convs.room_account("codex", "/b")
    except RuntimeError as err:
        assert "沒有設定" in str(err)
    else:
        raise AssertionError("should refuse")


def test_one_name_for_both_vendors_is_not_offered(monkeypatch):
    import agent
    monkeypatch.setattr(agent, "settings", lambda: {"claude": {"main": "/c", "solo": "/s"}, "codex": {"main": "/x"},
                                                   "codex_model": "", "claude_model": ""})
    keys = [b["key"] for b in agent.backends()]
    assert "main" not in keys and "solo" in keys
    assert len(agent.problems()) == 1 and "main" in agent.problems()[0]


def test_a_conversation_not_saved_can_be_kept_or_dropped(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    loose = convs.create("acct1", "claude", "", "隨口問", kept=False)
    saved = convs.create("acct1", "claude", "", "要留的")
    assert loose["kept"] is False and saved["kept"] is True
    try:
        convs.drop(saved["id"])
    except ValueError:
        pass
    else:
        raise AssertionError("a saved conversation is never dropped")
    convs.drop(loose["id"])
    assert [c["id"] for c in convs.listing()] == [saved["id"]]
    again = convs.create("acct1", "claude", "", "後來決定留", kept=False)
    assert convs.keep(again["id"])["kept"] is True


def test_a_turn_ending_late_keeps_what_was_done_meanwhile(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    c = convs.create("acct1", "claude", "haiku", "聊著", kept=False)
    convs.keep(c["id"])                                  # saved while the model was answering
    assert convs.after_turn(c["id"], "sid-1", "haiku")["kept"] is True
    d = convs.create("acct1", "claude", "haiku", "丟掉的", kept=False)
    convs.drop(d["id"])                                  # dropped while the model was answering
    assert convs.after_turn(d["id"], "sid-2", "haiku") is None
    assert [v["id"] for v in convs.listing()] == [c["id"]]


def test_answer_for_a_conversation_dropped_meanwhile_is_marked_dropped(tmp_path, monkeypatch):
    import agent
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    c = convs.create("acct1", "claude", "haiku", "等著", kept=False)
    c["session"] = "sid-1"
    convs.save(c)
    monkeypatch.setattr(agent, "settings", lambda: {"claude": {"acct1": str(tmp_path)}, "codex": {}, "timeout": 5,
                                                   "codex_model": "", "claude_model": ""})
    monkeypatch.setattr(agent, "backends", lambda: [{"key": "acct1", "vendor": "claude", "ok": True, "models": [], "default": ""}])
    monkeypatch.setattr(agent, "log", lambda row: None)

    def answer_after_drop(*a, **kw):
        convs.drop(c["id"])                       # another tab drops it while the model answers
        return '{"reply": "x", "bars": []}', {}, ""
    monkeypatch.setattr(agent, "_claude", answer_after_drop)
    out = agent.run("", "hi", "", "acct1", "", "haiku", c["id"], False)
    assert out["ok"] is False and out["dropped"] is True
    assert convs.listing() == []                  # not recreated


def test_changing_the_model_of_a_conversation_in_the_room_re_adopts_it(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    monkeypatch.setenv("ROOMS_CLAUDE_HOMES", f"main={tmp_path}")
    c = convs.create("acct1", "claude", "haiku", "在房裡")
    c.update(session="sid-5", room={"id": "R1", "member": "在房裡"})
    convs.save(c)
    calls = []

    class Done:
        returncode = 0
        stdout = stderr = ""

    monkeypatch.setattr(convs.subprocess, "run", lambda cmd, **kw: calls.append(cmd[1:]) or Done())
    assert convs.set_model(c["id"], "opus", str(tmp_path))["model"] == "opus"
    assert calls == [["adopt", "sid-5", "--user", "--room", "R1", "--account", "main", "--model", "opus"]]


def test_switching_login_copies_the_conversation(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    old, new = tmp_path / "old", tmp_path / "new"
    (old / "projects" / "-w").mkdir(parents=True)
    (old / "projects" / "-w" / "sid-7.jsonl").write_text("{}")
    c = convs.create("a1", "claude", "haiku", "換帳號")
    c["session"] = "sid-7"
    convs.save(c)
    assert convs.set_account(c["id"], "a2", str(old), str(new))["backend"] == "a2"
    assert (new / "projects" / "-w" / "sid-7.jsonl").exists()
    x = convs.create("x1", "codex", "", "codex 換帳號")
    x["session"] = "tid-9"
    convs.save(x)
    (old / "sessions" / "2026" / "12" / "17").mkdir(parents=True)
    (old / "sessions" / "2026" / "12" / "17" / "rollout-a-tid-9.jsonl").write_text("{}")
    convs.set_account(x["id"], "x2", str(old), str(new))
    assert (new / "sessions" / "2026" / "12" / "17" / "rollout-a-tid-9.jsonl").exists()


def test_a_background_members_model_is_changed_with_room_model(monkeypatch):
    import room_bridge
    calls = []

    class Done:
        returncode = 0
        stdout = stderr = ""

    monkeypatch.setattr(room_bridge, "conf", lambda: {"room": "R1", "url": "", "user": "u"})
    import subprocess
    monkeypatch.setattr(subprocess, "run", lambda cmd, **kw: calls.append(cmd[1:]) or Done())
    room_bridge.set_model("甲", "opus")
    room_bridge.set_model("甲", "")
    assert calls == [["model", "甲", "opus", "--user", "--room", "R1"], ["model", "甲", "default", "--user", "--room", "R1"]]


def test_re_adopting_an_offline_conversation_keeps_it_offline(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    monkeypatch.setenv("ROOMS_CLAUDE_HOMES", f"main={tmp_path}:side={tmp_path / 'b'}")
    (tmp_path / "b" / "projects" / "-w").mkdir(parents=True)
    (tmp_path / "projects" / "-w").mkdir(parents=True)
    (tmp_path / "projects" / "-w" / "sid-8.jsonl").write_text("{}")
    c = convs.create("main", "claude", "haiku", "下線中")
    c.update(session="sid-8", room={"id": "R1", "member": "下線中"})
    convs.save(c)
    calls = []

    class Done:
        returncode = 0
        stdout = stderr = ""

    monkeypatch.setattr(convs.subprocess, "run", lambda cmd, **kw: calls.append(cmd[1]) or Done())
    convs.set_model(c["id"], "opus", str(tmp_path), online=False)
    convs.set_account(c["id"], "side", str(tmp_path), str(tmp_path / "b"), online=False)
    assert calls == ["adopt", "off", "adopt", "off"]       # adopting marks it online: put back offline
    calls.clear()
    convs.set_model(c["id"], "sonnet", str(tmp_path / "b"), online=True)
    assert calls == ["adopt"]


def test_a_failed_off_after_re_adopting_is_reported_not_hidden(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    monkeypatch.setenv("ROOMS_CLAUDE_HOMES", f"main={tmp_path}")
    c = convs.create("main", "claude", "haiku", "下線中")
    c.update(session="sid-9", room={"id": "R1", "member": "下線中"})
    convs.save(c)

    class Result:
        def __init__(self, code):
            self.returncode, self.stdout, self.stderr = code, "", "boom" if code else ""

    monkeypatch.setattr(convs.subprocess, "run", lambda cmd, **kw: Result(1 if cmd[1] == "off" else 0))
    out = convs.set_model(c["id"], "opus", str(tmp_path), online=False)
    assert out["model"] == "opus" and "上線" in out["warning"]     # the change stands, the page is told
    assert "warning" not in convs.get(c["id"])                     # not stored with the conversation


def test_only_a_known_offline_member_may_leave_or_be_re_adopted_offline(monkeypatch):
    import serve
    conv = {"room": {"id": "R1", "member": "甲"}}
    for room, state in (({}, "unknown"), ({"id": "R1", "members": [{"name": "乙", "online": False}]}, "unknown"),
                        ({"id": "R1", "members": [{"name": "甲", "online": True}]}, "online"),
                        ({"id": "R1", "members": [{"name": "甲", "online": False}]}, "offline")):
        monkeypatch.setattr(serve.room_bridge, "room", lambda r=room: r)
        assert serve.member_state(conv) == state
        if state == "unknown":
            try:
                serve.known_online(conv)
            except RuntimeError as err:
                assert "查不到" in str(err)
            else:
                raise AssertionError("an unknown state must not be acted on")
    assert serve.member_state({"room": None}) == "none"


def test_switching_login_takes_the_model_shown_beside_it(tmp_path, monkeypatch):
    monkeypatch.setattr(convs, "DIR", tmp_path / "convs")
    old, new = tmp_path / "old", tmp_path / "new"
    (old / "projects" / "-w").mkdir(parents=True)
    (old / "projects" / "-w" / "sid-3.jsonl").write_text("{}")
    c = convs.create("a1", "claude", "haiku", "換帳號帶模型")
    c["session"] = "sid-3"
    convs.save(c)
    assert convs.set_account(c["id"], "a2", str(old), str(new), model="opus")["model"] == "opus"


def test_people_are_stored_one_file_each_beside_the_songs(tmp_path, monkeypatch):
    import people
    monkeypatch.setenv("HFL_SONGS_DIR", str(tmp_path))
    me = people.save({"name": "甲", "links": [{"label": "YT", "url": "https://youtube.com/@a"}, {"url": ""}]})
    assert me["id"] == "甲" and me["links"] == [{"label": "YT", "url": "https://youtube.com/@a"}]
    assert (tmp_path / "people" / "甲.json").exists()
    other = people.save({"name": "甲"})                       # same name, another person
    assert other["id"] == "甲-2"
    people.save({"id": "甲", "name": "甲", "rules": "~/rules/a.md"})
    assert [p["id"] for p in people.listing()] == ["甲", "甲-2"]
    assert people.listing()[0]["rules"] == "~/rules/a.md"
    try:
        people.save({"name": " "})
    except ValueError:
        pass
    else:
        raise AssertionError("a person needs a name")

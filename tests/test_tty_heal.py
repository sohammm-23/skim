import sys
import types

import pytest

import skim


# ---------- restore_tty: self-heals broken line discipline ----------

class FakeTermios(types.SimpleNamespace):
    """Stand-in termios module recording tcsetattr calls."""
    ICANON = 0b1
    ECHO = 0b10
    ISIG = 0b100
    ICRNL = 0b1000
    IXON = 0b10000
    BRKINT = 0b100000
    TCSANOW = 0


def test_restore_tty_noop_when_piped(monkeypatch):
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False)
    # must not import/touch termios at all
    monkeypatch.setitem(sys.modules, "termios", None)
    skim.restore_tty()   # no exception == pass


def test_restore_tty_sets_input_flags(monkeypatch):
    fake = FakeTermios()
    saved = [FakeTermios.ICANON]           # lflags slot with none of our bits
    calls = []

    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setitem(sys.modules, "termios", fake)
    fake.tcgetattr = lambda fd: [0, 0, 0, saved[0]]
    fake.tcsetattr = lambda fd, when, attrs: calls.append(attrs)

    skim.restore_tty()
    assert calls, "must write the healed termios attrs back"
    lflags = calls[-1][3]  # attrs[3] == lflags
    assert lflags & (FakeTermios.ICANON | FakeTermios.ECHO | FakeTermios.ISIG)
    assert calls[-1][0] & FakeTermios.ICRNL  # iflags got ICRNL (Enter -> \n)


def test_restore_tty_swallows_termios_errors(monkeypatch):
    class Bad:
        ICANON = ECHO = ISIG = ICRNL = IXON = BRKINT = TCSANOW = 0

        def tcgetattr(self, fd):
            raise OSError("no tty")

    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setitem(sys.modules, "termios", Bad())
    skim.restore_tty()   # never raises


# ---------- prompt-level interrupt safety (the screenshot case) ----------

def test_ctrl_c_at_link_prompt_exits_gracefully(monkeypatch):
    monkeypatch.setattr(skim, "_stdin_tty", lambda: True)

    def interrupting_input(*a):
        raise KeyboardInterrupt
    monkeypatch.setattr("builtins.input", interrupting_input)
    with pytest.raises(SystemExit) as e:
        skim.interactive(skim.parse_args([])[0])
    assert e.value.code == 0

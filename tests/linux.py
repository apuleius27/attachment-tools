"""Run from the repo root with a local mail binary. All input goes to a private Xvfb."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote, urlparse

from profile_setup import install

MAIL = [["first file.txt", 97, 98, 99], ["two.bin", 0, 255, 1]]
LOCAL = [["local file.txt", 97, 98, 99], ["other.bin", 0, 255, 1]]
TEXT = ["Plain text 123", "file:///tmp/normal-text.pdf"]
FORMAT = "x-special/gnome-copied-files"


def x(*args):
    subprocess.run(["xdotool", *map(str, args)], check=True)


def set_clipboard(text, fmt="UTF8_STRING"):
    subprocess.run(["xclip", "-selection", "clipboard", "-i", "-t", fmt],
                   input=text.encode(), check=True, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL)
    time.sleep(0.15)


def read_files():
    raw = subprocess.check_output(["xclip", "-selection", "clipboard", "-o", "-t", FORMAT],
                                  timeout=3).decode().splitlines()
    assert raw[0] == "copy"
    paths = [Path(unquote(urlparse(uri).path)) for uri in raw[1:]]
    return paths, [[path.name, *path.read_bytes()] for path in paths]


def drag(a, b):
    with subprocess.Popen([sys.executable, "tests/gtk_drop.py"], stdout=subprocess.PIPE) as target:
        try:
            time.sleep(0.4)
            x("mousemove", a, b, "mousedown", 1)
            time.sleep(0.3)
            for dx in [a + 25, a + 55, 620, 840, 970, 1050, 1100]:
                x("mousemove", dx, min(b, 600) if dx > 600 else b)
                time.sleep(0.09)
            time.sleep(0.3)
            x("mouseup", 1)
            return json.loads(target.communicate(timeout=3)[0])
        finally:
            if target.poll() is None:
                target.terminate()


def exercise(profile, proc):
    event = profile / "events.txt"
    seen = 0
    checks = {}
    staged = set()
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline and proc.poll() is None:
        time.sleep(0.05)
        lines = event.read_text().splitlines() if event.exists() else []
        if seen >= len(lines):
            continue
        line = lines[seen]
        seen += 1
        op, *args = line.split()
        print(line, flush=True)
        if op == "done":
            assert len(checks) == 30 and all(checks.values()), checks
            proc.wait(timeout=15)
            leftovers = [path for path in staged if path.exists()]
            print("Passed", len(checks), "checks. Temporary files left after exit:", len(leftovers))
            assert not leftovers
            return
        if op == "error":
            raise RuntimeError(line)
        if op in ("seedClipboard", "replaceClipboard"):
            if op == "seedClipboard":
                previous = profile / "previous.txt"
                previous.write_text("unrelated file")
                set_clipboard("copy\n" + previous.as_uri(), FORMAT)
            else:
                set_clipboard("newer text")
            (profile / "clipboard-ready").touch()
        elif op.startswith("pickFiles"):
            x("mousemove", *args, "click", 1)
            if op.endswith("2"):
                x("key", "ctrl+a")
            x("key", "ctrl+c")
        elif op == "slowKey":
            x("key", "ctrl+c")
        elif op == "slowPaste":
            targets = subprocess.check_output(["xclip", "-selection", "clipboard", "-o",
                                               "-t", "TARGETS"], timeout=3).decode()
            assert FORMAT not in targets and "text/uri-list" not in targets, targets
            x("mousemove", *args, "click", 1)
            x("key", "ctrl+v")
        elif op == "timing":
            if args[0].endswith("Cancel"):
                checks[args[0]] = subprocess.check_output(
                    ["xclip", "-selection", "clipboard", "-o"], timeout=3) == b"newer text"
            else:
                paths, data = read_files()
                staged.update(paths)
                checks[args[0]] = data == MAIL[:1]
        elif op == "rightclick":
            x("mousemove", *args, "click", 3)
        elif op.startswith("menu"):
            paths, data = read_files()
            staged.update(paths)
            checks[op] = data == {"menuSelected": MAIL[:1], "menuAll": MAIL, "menuCompose": LOCAL[:1]}[op]
        elif op.startswith("copy"):
            set_clipboard("")
            if op == "copy1":
                x("mousemove", *args, "click", 1)
                time.sleep(0.35)
            x("key", "ctrl+c")
            time.sleep(0.45)
            paths, data = read_files()
            staged.update(paths)
            checks[op] = data == MAIL[:int(op[-1])]
        elif op == "result":
            _, kind, data = line.split(" ", 2)
            expected = LOCAL if kind.startswith(("pc", "Compose")) else MAIL
            checks[kind] = json.loads(data) == expected[:int(kind[-1])]
        elif op.startswith("textResult"):
            checks[op] = json.loads(line.split(" ", 1)[1]) == [TEXT[int(op[-1])-1], 0]
        elif op.startswith(("pc", "email", "text")):
            x("mousemove", *args, "click", 1)
            if op.startswith("pc"):
                files = []
                for name, *data in LOCAL[:int(op[-1])]:
                    file = profile / name
                    file.write_bytes(bytes(data))
                    files.append(file.as_uri())
                set_clipboard("copy\n" + "\n".join(files), FORMAT)
            elif op.startswith("text"):
                set_clipboard(TEXT[int(op[-1])-1])
            x("key", "ctrl+v")
        elif op.startswith("drag"):
            checks[op] = drag(*map(int, args)) == MAIL[:int(op[-1])]
    raise TimeoutError(f"Test driver stopped before completion. Results: {checks}")


def run(binary):
    with tempfile.TemporaryDirectory() as root:
        profile = Path(root)
        install(profile)
        with (profile / "log").open("w") as log:
            proc = subprocess.Popen([binary, "-offline", "-no-remote", "-profile", profile],
                                    stdout=log, stderr=log)
            try:
                exercise(profile, proc)
            except Exception:
                print((profile / "log").read_text(errors="replace")[-2000:])
                raise
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=10)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("Pass the path to one or more Linux mail client binaries.")
    with tempfile.TemporaryDirectory() as tmp:
        auth = Path(tmp) / "Xauthority"
        auth.touch(mode=0o600)
        display = f":{100 + secrets.randbelow(2000)}"
        os.environ.update(DISPLAY=display, XAUTHORITY=str(auth), GDK_BACKEND="x11",
                          MOZ_ENABLE_WAYLAND="0", DBUS_SESSION_BUS_ADDRESS="disabled:")
        os.environ.pop("WAYLAND_DISPLAY", None)
        subprocess.run(["xauth", "-f", auth, "add", display, ".", secrets.token_hex(16)], check=True)
        server = subprocess.Popen(["Xvfb", display, "-screen", "0", "1280x900x24",
                                   "-auth", auth, "-nolisten", "tcp", "-noreset"])
        try:
            time.sleep(0.5)
            if server.poll() is not None:
                raise RuntimeError("Unable to start private X display")
            for client in sys.argv[1:]:
                print(Path(client).name, flush=True)
                run(client)
        finally:
            server.terminate()
            server.wait(timeout=5)

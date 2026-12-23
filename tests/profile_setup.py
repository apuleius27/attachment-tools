"""Install the exact candidate and a separate, offline test driver into an empty profile."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import zipfile


def client_name():
    if len(sys.argv) > 2 or (len(sys.argv) == 2 and sys.argv[1] not in ("Betterbird", "Thunderbird")):
        raise SystemExit("Expected Betterbird or Thunderbird")
    return sys.argv[1] if len(sys.argv) == 2 else "Betterbird"


def install(profile, *, stock=False):
    manifest = json.loads(Path("src/manifest.json").read_text())
    package = Path(f"attachment-tools-{manifest['version']}.xpi")
    digest = hashlib.sha256(package.read_bytes()).hexdigest()
    print("Candidate SHA256", digest, flush=True)
    assert Path("SHA256SUMS").read_text().split() == [digest, package.name]
    with zipfile.ZipFile(package) as xpi:
        expected = ["api.js", "background.js", "icon.svg", "manifest.json", "schema.json"]
        assert sorted(xpi.namelist()) == expected
        for name in expected:
            assert xpi.read(name) == Path("src", name).read_bytes()

    extensions = profile / "extensions"
    extensions.mkdir()
    gecko = manifest["browser_specific_settings"]["gecko"]
    print("Stock client:", stock)
    if not stock:
        shutil.copy(package, extensions / (gecko["id"] + ".xpi"))

    gecko["id"] = "helper@local.invalid"
    manifest["permissions"] = ["compose", "messagesRead"]
    manifest["name"] = "Offline test driver"
    with zipfile.ZipFile(extensions / "helper@local.invalid.xpi", "w") as helper:
        helper.writestr("manifest.json", json.dumps(manifest))
        helper.write("tests/schema.json", "schema.json")
        helper.write("src/icon.svg", "icon.svg")
        helper.write("tests/helper.js", "api.js")
        flags = f"const stock = {json.dumps(stock)};\n"
        helper.writestr("background.js", flags + Path("tests/background.js").read_text())
    shutil.copy("tests/user.js", profile / "user.js")

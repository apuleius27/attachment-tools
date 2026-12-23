"""Reproduce the XPI using only Python's standard library."""
from pathlib import Path
import hashlib
import json
import zipfile

root = Path(__file__).resolve().parent
src = root / "src"
version = json.loads((src / "manifest.json").read_text())["version"]
out = root / f"attachment-tools-{version}.xpi"
with zipfile.ZipFile(out, "w") as archive:
    for name in ["api.js", "background.js", "icon.svg", "manifest.json", "schema.json"]:
        archive.writestr(zipfile.ZipInfo(name), (src / name).read_bytes())
print(hashlib.sha256(out.read_bytes()).hexdigest(), out.name)

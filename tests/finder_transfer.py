"""Verify the synthetic attachments written by Finder on the test desktop."""
import time


def wait_for_files(folder, expected, *, timeout=6):
    # A promised file can have its final name before its contents arrive.
    # Never repeat the gesture or accept just a filename or file size.
    start = time.monotonic()
    previous = None
    while True:
        try:
            files = {f.name: f.read_bytes() for f in folder.iterdir()
                     if not f.name.startswith(".")}
        except FileNotFoundError:
            # Finder replaced a temporary entry between listing and opening it.
            files = None
        elapsed = time.monotonic() - start
        if files != previous:
            print(f"Finder {folder.name} at {elapsed:.2f}s: {files!r}")
        if files == expected and previous == expected:
            return True
        if elapsed >= timeout:
            print(f"Finder {folder.name} timed out: expected {expected!r}, got {files!r}")
            return False
        previous = files
        time.sleep(0.1)

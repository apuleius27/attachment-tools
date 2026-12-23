"""Reproduce slow and incomplete Finder deliveries without a Mac desktop."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from finder_transfer import wait_for_files


class FinderTransferTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.file = self.folder / "first file.txt"
        self.expected = {self.file.name: b"abc"}

    def test_slow_promise(self):
        self.file.touch()
        # A file exists at the old 1.3 s deadline but is still empty.
        with patch("finder_transfer.time") as clock:
            clock.monotonic.side_effect = [0, 0, 1.3, 1.6, 1.7]

            def deliver(_):
                if clock.sleep.call_count == 2:
                    self.file.write_bytes(b"abc")

            clock.sleep.side_effect = deliver
            self.assertTrue(wait_for_files(self.folder, self.expected))
            self.assertEqual(clock.sleep.call_count, 3)

    def test_incomplete_or_corrupt(self):
        for data in (b"", b"ab", b"xyz"):
            with self.subTest(data=data):
                self.file.write_bytes(data)
                self.assertFalse(wait_for_files(self.folder, self.expected, timeout=0.15))

    def test_second_file_required_and_duplicates_rejected(self):
        self.file.write_bytes(b"abc")
        self.expected["two.bin"] = b"\x00\xff\x01"
        self.assertFalse(wait_for_files(self.folder, self.expected, timeout=0.15))
        (self.folder / "two.bin").write_bytes(self.expected["two.bin"])
        self.assertTrue(wait_for_files(self.folder, self.expected))
        (self.folder / "first file 2.txt").write_bytes(b"abc")
        self.assertFalse(wait_for_files(self.folder, self.expected, timeout=0.15))


if __name__ == "__main__":
    unittest.main(buffer=True)

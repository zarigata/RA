import csv
import os
import subprocess
import sys
import tempfile
import unittest

from export import export_csv
from inventory import demo_inventory


class ExportTests(unittest.TestCase):
    def test_export_csv_sorted_with_header(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "out.csv")
            export_csv(demo_inventory(), path)
            with open(path, newline="") as f:
                rows = list(csv.reader(f))
            self.assertEqual(rows, [
                ["sku", "name", "qty"],
                ["A-1", "anchor", "5"],
                ["B-2", "bolt", "40"],
                ["C-3", "clamp", "12"],
            ])

    def test_cli_export_command(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "out.csv")
            r = subprocess.run([sys.executable, "cli.py", "export", path], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            self.assertTrue(os.path.exists(path))


if __name__ == "__main__":
    unittest.main()

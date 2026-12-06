"""Tests for the Python launcher. Run with: python -m unittest discover -s python/tests"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import gitea_pulse as launcher  # noqa: E402


class Launcher(unittest.TestCase):
    def test_runs_the_bundled_cli_with_the_arguments(self):
        self.assertEqual(
            launcher.command(["report", "--json"], node="/opt/node"),
            ["/opt/node", str(launcher.CLI), "report", "--json"],
        )

    def test_cli_lives_in_the_app_folder(self):
        self.assertEqual(launcher.CLI, launcher.APP / "dist" / "cli.js")

    def test_node_is_in_bin_except_on_windows(self):
        self.assertTrue(launcher.bundled_node("/r", "posix").replace("\\", "/").endswith("/r/bin/node"))
        self.assertTrue(launcher.bundled_node("C:/r", "nt").endswith("node.exe"))


if __name__ == "__main__":
    unittest.main()

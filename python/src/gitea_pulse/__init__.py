"""Runs gitea-pulse from Python.

gitea-pulse is written in TypeScript. This package carries the same built gitea-pulse that is on
npm (in app/) and runs it with the Node that the nodejs-wheel-binaries package installs, so nobody
needs Node installed for `uvx gitea-pulse` or `pip install gitea-pulse` to work. Every
argument is passed through: `gitea-pulse sync`, `report`, `serve`, `mcp` and the rest work as with npm.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import List, Optional, Sequence

APP = Path(__file__).resolve().parent / "app"
CLI = APP / "dist" / "cli.js"


def bundled_node(root: str, os_name: str = os.name) -> str:
    """Where nodejs-wheel-binaries keeps Node: beside its code on Windows, in bin/ elsewhere."""
    return os.path.join(root, "node.exe") if os_name == "nt" else os.path.join(root, "bin", "node")


def _node_from_wheel() -> str:
    from nodejs_wheel.executable import ROOT_DIR

    return bundled_node(ROOT_DIR)


def command(argv: Sequence[str], node: Optional[str] = None) -> List[str]:
    """The Node command line that runs gitea-pulse with these arguments."""
    return [node or _node_from_wheel(), str(CLI), *argv]


def main() -> None:
    if not CLI.exists():
        sys.exit(f"gitea-pulse: this package is missing gitea-pulse itself ({CLI}). Reinstall gitea-pulse.")
    args = command(sys.argv[1:])
    if os.name != "nt":
        # Replace this process, so signals and the terminal go straight to Node.
        os.execv(args[0], args)
    # Windows has no exec that keeps the same process, so run Node and pass its exit code on.
    # Ctrl+C reaches Node too, which stops by itself; this side only waits for it.
    process = subprocess.Popen(args)
    while True:
        try:
            sys.exit(process.wait())
        except KeyboardInterrupt:
            continue

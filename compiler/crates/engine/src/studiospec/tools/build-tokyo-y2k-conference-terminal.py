"""Build the fixed steel fittings for the Tokyo Y2K table's terminal level.

Run with Python 3 and an optional output path. The geometry recipe lays out each
fitting at its exact distance from the table ends and the floor.
"""
import argparse
from pathlib import Path
from runpy import run_path


HERE = Path(__file__).resolve().parent
SOURCE = run_path(str(HERE / "build-tokyo-y2k-seating.py"))
DEFAULT_OUTPUT = HERE.parent / "assets" / "tokyo-y2k" / "furniture" / "conference-terminal-fittings.glb"


def fitting(name):
    boxes = {
        "Foot": (0.101, 0.3348, 0.034, 0.007),
        "Crosshead": (0.086, 0.3672, 0.052, 0.006),
        "Power pod": (0.0775, 0.046, 0.034, 0.006),
    }
    rx, ry, height, ease = boxes[name]
    return [SOURCE["soft_box"](name, 2, 0, 0, 0, rx, ry, height, ease)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, nargs="?", default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    names = ("Foot", "Crosshead", "Power pod")
    SOURCE["write_glb"](args.out, fitting, tuple((name, name) for name in names))

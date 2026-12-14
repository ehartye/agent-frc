"""Judge a preliminary layout from fresh native measurements, or read its issued verdict."""
import argparse
import json
from pathlib import Path
import sys
from time import perf_counter

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from kernel_layout.files import project_path, require


def say(line):
    print(line, file=sys.stderr, flush=True)


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("judgement", help="The project-relative judgement file; it names the design source and the records folder")
    parser.add_argument("--issued", action="store_true", help="Read the recorded verdict for review without evaluating the design")
    parser.add_argument("--require-checked", action="store_true", help="Exit 1 unless the verdict is layout-checked")
    parser.add_argument("--json", action="store_true", help="Print the verdict as JSON on stdout")
    parser.add_argument("--workers", type=int, metavar="N", help="Worker processes the library shares the measuring between (default: half the cores)")
    parser.add_argument("--records-dir", type=Path, metavar="DIR", help="Write fresh measurement records into DIR instead of the judgement's records folder")
    parser.add_argument("--quiet", action="store_true", help="Omit the progress lines on stderr")
    return parser.parse_args()


def main():
    args = arguments()
    started = perf_counter()
    try:
        from kernel_layout.scope import time_lines
        from kernel_layout.verdict import issued, judge
        root = args.project.resolve()
        file = project_path(root, args.judgement)
        require(args.workers is None or args.workers >= 1, "Give --workers as a whole number of 1 or more")
        require(not args.issued or (not args.require_checked and args.workers is None and args.records_dir is None),
                "--issued reads review evidence. Run a fresh check for --require-checked, --workers or --records-dir.")
        verdict = (issued(root, file) if args.issued else
                   judge(root, file, workers=args.workers, progress=None if args.quiet else say, records_dir=args.records_dir))
        first = verdict["firstUnmet"]
        if args.json:
            sys.stdout.write(json.dumps(verdict, indent=1, allow_nan=False) + "\n")
        else:
            print("verdict: " + verdict["status"])
            print("firstUnmet: " + (first["text"] if first else "none"))
        if not args.quiet:
            did = "read issued layout evidence" if args.issued else f"measured {len(verdict['records']['jobs'])} job(s), then judged them"
            for line in time_lines(perf_counter() - started, did):
                say(line)
        return int(args.require_checked and verdict["status"] != "layout-checked")
    except (KeyError, IndexError, LookupError, ValueError, TypeError, OSError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

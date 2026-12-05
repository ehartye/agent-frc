"""Validate project-provided match context through the installed kernel's native types."""
import json
import sys

from game_model import EventKind, MatchLevel
from game_model.installed import load_installed
from game_model.snapshots import read_snapshot


def check_selection(selection):
    if not isinstance(selection['level'], str) or selection['level'] not in MatchLevel.__members__:
        raise ValueError(f"Choose a kernel match level: {', '.join(MatchLevel.__members__)}")

    season = load_installed(selection['season']) if 'season' in selection else read_snapshot(selection['snapshot'])
    known = {kind.id for kind in season.of_type(EventKind)}
    events = selection['events']
    if not isinstance(events, list) or any(not isinstance(event, str) or event not in known for event in events):
        raise ValueError(f"Choose native EventKind IDs for the selected game: {', '.join(sorted(known)) or 'none'}")


if __name__ == '__main__':
    try:
        check_selection(json.loads(sys.argv[1]))
    except (LookupError, ValueError) as error:
        sys.exit(str(error))

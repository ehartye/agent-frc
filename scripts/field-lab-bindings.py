"""Resolve a team's references through the installed kernel's game and geometry types."""

import json
import sys
from pathlib import Path

from game_model import Achievement, Award, EventKind, Game, MatchLevel, Period, Piece, Points, Route, Supply, Thing, Zone
from game_model.answer_geometry import item_entry, stated
from game_model.answer_values import naming
from game_model.applies import wholes
from game_model.batch import variants
from game_model.geometry import read_geometry, season_geometry
from game_model.installed import load_installed
from game_model.needed import piece_sizes, reading
from game_model.scoring import Copy, PiecePassage, unwrap
from game_model.referee import Match
from game_model.referee_world import key_text
from game_model.snapshots import read_snapshot
from game_model.vocab import Measure, Side, Stage, ThingKind


def passage_detectors(season, selected):
    """Name the native detectors whose entry can be observed at a selected opening."""
    paths = [a.test.passage for _, variant in variants(season) for a in variant.of_type(Achievement)
             if isinstance(getattr(a.test, "passage", None), PiecePassage)]
    result = {}
    for key, item in selected.items():
        places = {item.of, *wholes(season, season.rows[item.of])}
        detectors = {unwrap(path.detector).id for path in paths
                     if unwrap(path.entry).id in places and path.within.id in places}
        if detectors:
            result[key] = sorted(detectors)
    return result


def bind(request):
    """Return selected IDs and values for this in-process Field Lab launch."""
    if not hasattr(Match, "observation_schedule"):
        raise ValueError("The prepared kernel needs its native observation schedule. Run game-model setup with --prepare-game-runtime.")
    if request.get("season") is not None:
        season = load_installed(request["season"])
        geometry = season_geometry(season)
    else:
        season = read_snapshot(Path(request["snapshot"]))
        geometry = read_geometry(Path(request["field"]))
    if geometry is None:
        raise ValueError("Field Lab requires geometry for the selected kernel game")
    items = {key_text(item.of, item.alliance, item.copy): item for item in geometry.items}
    events = {event.id: event for event in season.of_type(EventKind)}
    if request["level"] not in MatchLevel.__members__ or any(e not in events for e in request["events"]):
        raise ValueError("Choose a native MatchLevel and EventKind IDs for this game")
    selected_events = [events[e] for e in request["events"]]
    game = season.of_type(Game)[0]

    def item(key):
        if key not in items:
            raise ValueError(f"Choose an existing native field copy for {key!r}")
        return items[key]

    def row(id_, cls):
        value = season.rows.get(id_)
        if not isinstance(value, cls):
            raise ValueError(f"{id_!r} is not a native {cls.__name__} ID")
        return value

    supplies = []
    pieces = {}
    selected = set()
    allocations = []
    phases = sorted((p for p in season.of_type(Period) if p.kind.name == "PHASE"), key=lambda p: p.start)

    def allocate(binding, spec, owner):
        piece = row(binding["piece"], Piece)
        if spec.events and not any(event in spec.events for event in selected_events):
            raise ValueError(f"Supply {spec.id} does not apply to this event")
        if piece is not spec.piece and piece not in getattr(spec.piece, "members", ()):
            raise ValueError(f"{piece.id} is unavailable from {spec.id}")
        scope = (spec.id, owner)
        if scope in selected:
            raise ValueError(f"Supply {spec.id} is already allocated for {owner or 'the field'}")
        selected.add(scope)
        count = binding.get("count", int(spec.least.si) if spec.least == spec.most else None)
        if type(count) is not int or not spec.least.si <= count <= spec.most.si:
            raise ValueError(f"Choose a team allocation within {spec.least.si:g}–{spec.most.si:g} for {spec.id}")
        diameter = next((float(d.value.nominal.si) for d in piece_sizes(season, piece, Measure.DIAMETER)
                         if hasattr(d.value.nominal, "si")), None)
        mass = next((float(d.value.nominal.si) if hasattr(d.value.nominal, "si")
                     else float((d.value.least.si + d.value.most.si) / 2)
                     for d in piece_sizes(season, piece, Measure.MASS)
                     if hasattr(d.value.nominal, "si") or
                     all(hasattr(x, "si") for x in (d.value.least, d.value.most))), None)
        pieces[piece.id] = {"radius": diameter / 2 if diameter is not None else None, "mass": mass}
        allocations.append((spec, owner, piece, count))
        return piece, count

    for binding in request["supplies"]:
        spec, key = row(binding["supply"], Supply), binding["key"]
        place = item(key)
        location = spec.at.of if isinstance(spec.at, Copy) else spec.at
        if location.id != place.of:
            raise ValueError(f"{key} is not a field copy of the location for {spec.id}")
        if spec.whose.name not in ("SHARED", "EACH_ALLIANCE"):
            raise ValueError(f"Physical station {key} needs a shared or per-alliance supply")
        owner = binding.get("alliance")
        piece, count = allocate(binding, spec, owner if spec.whose.name == "EACH_ALLIANCE" else None)
        if piece.belongs.name == "EACH_ALLIANCE" and owner not in ("BLUE", "RED"):
            raise ValueError(f"Choose the alliance whose {piece.id} is allocated from {spec.id}")
        if spec.whose.name == "EACH_ALLIANCE":
            if owner not in ("BLUE", "RED"):
                raise ValueError(f"Choose the alliance whose {spec.id} supply this is")
            copy_side = place.alliance.name
            if isinstance(spec.at, Copy) and (spec.at.side is Side.OWN and copy_side != owner or
                                              spec.at.side is Side.OPPONENT and copy_side == owner):
                raise ValueError(f"{key} has the wrong alliance for {spec.id} relative to {owner}")
            if getattr(piece.belongs, "name", "") == "EACH_ALLIANCE" and copy_side not in ("BLUE", "RED"):
                raise ValueError(f"Choose the field copy for the alliance holding {piece.id}")
        supplies.append({"key": key, "piece": piece.id, "count": count,
                         "alliance": owner if piece.belongs.name == "EACH_ALLIANCE" else None})

    preloads = []
    for binding in request.get("preloads", []):
        spec, robot = row(binding["supply"], Supply), binding["robot"]
        location = spec.at.of if isinstance(spec.at, Copy) else spec.at
        if spec.whose.name != "EACH_ROBOT" or getattr(location, "kind", None) is not ThingKind.ROBOT:
            raise ValueError(f"{spec.id} is not a native per-robot preload")
        piece, count = allocate(binding, spec, robot)
        alliance = {"B": "BLUE", "R": "RED"}[robot[0]] if piece.belongs.name == "EACH_ALLIANCE" else None
        preloads.append({"supply": spec.id, "robot": robot, "piece": piece.id, "count": count, "alliance": alliance})

    def route_copy(location, key, alliance):
        target = item(key)
        named = location.of if isinstance(location, Copy) else location
        if getattr(named, "id", None) != target.of:
            return False
        if not isinstance(location, Copy) or location.side not in (Side.OWN, Side.OPPONENT):
            return True
        return (alliance in ("BLUE", "RED") and target.alliance.name in ("BLUE", "RED") and
                ((target.alliance.name == alliance) == (location.side is Side.OWN)))

    def route_windows(route):
        windows = [(float(p.start.si), float(p.end.si)) for p in route.during if isinstance(p, Period)]
        if Stage.WHOLE_MATCH in route.during or Stage.ALWAYS in route.during:
            windows.append((0, float(game.match_end.si)))
        if not windows:
            raise ValueError(f"{route.id} does not provide a modeled match transfer window")
        return windows

    def check_route_duration(route, duration):
        low, high = getattr(route.takes, "least", None), getattr(route.takes, "most", None)
        if duration is None:
            if hasattr(low, "si") or hasattr(high, "si"):
                raise ValueError(f"Supply the physical duration for {route.id} within its native band")
        elif (hasattr(low, "si") and duration < low.si) or (hasattr(high, "si") and duration > high.si):
            raise ValueError(f"Transfer time is outside the native duration of {route.id}")

    def person_actor(actor):
        return isinstance(actor, Thing) and (actor.kind is ThingKind.PERSON or
                actor.kind is ThingKind.GROUPING and bool(actor.members) and all(person_actor(member) for member in actor.members))

    for binding, supply in zip(request["supplies"], supplies):
        entry = binding.get("entry")
        if entry is not None:
            route = row(entry["route"], Route)
            actor_alliance = entry["actorAlliance"]
            destination = route.to_place.of if isinstance(route.to_place, Copy) else route.to_place
            if (not person_actor(route.moved_by) or
                    not isinstance(destination, Zone) or len(route.through) != 1 or
                    not route_copy(route.from_place, supply["key"], actor_alliance) or
                    not route_copy(route.through[0], entry["opening"], actor_alliance) or
                    not route_copy(route.to_place, entry["field"], actor_alliance) or
                    row(supply["piece"], Piece) not in route.pieces or
                    binding.get("alliance", actor_alliance) != actor_alliance):
                raise ValueError(f"Provide the native actor, source, opening and field destination for {route.id}")
            windows = route_windows(route)
            if len(entry["stagedAt"]) != supply["count"] or len(entry["releases"]) > supply["count"]:
                raise ValueError(f"Stage the exact native allocation and release only existing stock for {route.id}")
            if any(not any(start <= release["t"] < end for start, end in windows) for release in entry["releases"]):
                raise ValueError(f"Schedule staffed releases in the native windows for {route.id}")
            supply["entry"] = {**entry, "windows": windows, "actor": route.moved_by.id}
            continue
        transfer = binding.get("transfer")
        if transfer is None:
            continue
        route = row(transfer["route"], Route)
        recipient = None
        actor_alliance = transfer.get("actorAlliance")
        destination = route.to_place.of if isinstance(route.to_place, Copy) else route.to_place
        if isinstance(route.to_place, Copy) and route.to_place.side in (Side.OWN, Side.OPPONENT):
            if actor_alliance not in ("BLUE", "RED"):
                raise ValueError(f"Identify whose transfer {route.id} is to resolve the native recipient")
            recipient = actor_alliance if route.to_place.side is Side.OWN else {"BLUE": "RED", "RED": "BLUE"}[actor_alliance]
        supported_actors = (ThingKind.PERSON, ThingKind.ROBOT, ThingKind.FIXED_STRUCTURE, ThingKind.MOVING_STRUCTURE)
        if (getattr(route.moved_by, "kind", None) not in supported_actors or
                getattr(destination, "kind", None) is not ThingKind.ROBOT or
                not route_copy(route.from_place, supply["key"], actor_alliance) or
                not any(isinstance(piece, Piece) and piece.id == supply["piece"] for piece in route.pieces) or
                any(not route_copy(place, supply["key"], actor_alliance) for place in route.through)):
            raise ValueError(f"Provide a compatible native transfer actor and exact physical witness for {supply['key']}")
        check_route_duration(route, transfer.get("durationS"))
        supply["transfer"] = {**transfer, "windows": route_windows(route), "recipient": recipient, "actor": route.moved_by.id}

    returns = []
    for binding in request.get("returns", []):
        route = row(binding["route"], Route)
        start, end = binding["from"], binding["to"]
        actor_alliance = binding.get("actorAlliance")
        if not route_copy(route.from_place, start, actor_alliance) or not route_copy(route.to_place, end, actor_alliance):
            raise ValueError(f"Name the exact native starting and ending copies for {route.id}")
        if any(not route_copy(place, start, actor_alliance) for place in route.through):
            raise ValueError(f"Supply the additional physical route witnesses for {route.id}")
        if any(not isinstance(piece, Piece) for piece in route.pieces):
            raise ValueError(f"Supply the typed piece-state witness for {route.id}")
        if getattr(route.moved_by, "kind", None) not in (ThingKind.FIXED_STRUCTURE, ThingKind.MOVING_STRUCTURE, ThingKind.PERSON):
            raise ValueError(f"Supply the physically evidenced return actor for {route.id}")
        check_route_duration(route, binding["afterS"])
        returns.append({**binding, "pieces": [p.id for p in route.pieces], "windows": route_windows(route)})

    def totals(source, piece):
        out = {}
        for parent in source.share_of:
            if parent.piece is piece or piece in getattr(parent.piece, "members", ()):
                out[parent.id] = parent
                out.update(totals(parent, piece))
        return out

    def scope_owner(total, owner):
        if total.whose.name == "SHARED":
            return None
        if total.whose.name == "EACH_ALLIANCE":
            if owner in ("BLUE", "RED"):
                return owner
            if owner and owner[0] in "BR" and owner[1:].isdigit():
                return {"B": "BLUE", "R": "RED"}[owner[0]]
        if total.whose.name == "EACH_ROBOT" and owner and owner[0] in "BR" and owner[1:].isdigit():
            return owner
        raise ValueError(f"Identify whose native allocation contributes to {total.id}")

    shares = {}
    for source, owner, piece, count in allocations:
        for total in totals(source, piece).values():
            scope = (total.id, scope_owner(total, owner))
            if scope in selected:
                raise ValueError(f"Supply {source.id} and its allocation total {total.id} overlap")
            shares[scope] = shares.get(scope, 0) + count
            if shares[scope] > total.most.si:
                raise ValueError(f"Selected shares exceed the native maximum of {total.most.si:g} for {total.id}")

    with reading(season), naming(season):
        sizes = stated(season)
        keys = set(request["fieldKeys"]) | {source["key"] for source in supplies}
        bound_items = {}
        for key in sorted(keys):
            geometry_item = item(key)
            entry = item_entry(season, geometry_item, sizes)
            authored = season.rows[geometry_item.of]
            if isinstance(authored, Thing) and authored.kind is ThingKind.FIXED_STRUCTURE:
                entry["supportingSolid"] = True
            bound_items[key] = entry
    for id_ in request["states"]:
        state = row(id_, Achievement)
        if getattr(getattr(state.test, "nature", None), "name", None) != "STATE":
            raise ValueError(f"{id_!r} is not a native state")

    openings = {key: item(key) for key, value in bound_items.items() if value["kind"] == "OPENING"}
    bound = {"alliances": int(game.alliances.si), "slots": int(game.robots_per_alliance.si),
             "supplies": supplies, "preloads": preloads, "returns": returns, "pieces": pieces, "items": bound_items,
             "passages": passage_detectors(season, openings), "phases": [
                 {"name": p.id, "start": float(p.start.si), "end": float(p.end.si), "control": p.control.name}
                 for p in phases]}
    if request.get("matchPointTests"):
        level = MatchLevel[request["level"]]
        bound["matchPointTests"] = [
            {"reading": name, "tests": sorted({award.achievement.id for award in variant.of_type(Award)
                                               if level in award.levels and isinstance(award.value, Points)
                                               and award.value.si != 0})}
            for name, variant in variants(season)
        ]
    return bound


if __name__ == "__main__":
    try:
        print(json.dumps(bind(json.load(sys.stdin))))
    except (KeyError, TypeError, ValueError, LookupError) as problem:
        sys.exit(str(problem))

"""Leaf OCP/STEP geometry and solid-measurement primitives shared across mechanical-readiness checks.

Imports only standard library modules and ``evidence_io`` at module load time; OpenCascade
(``OCP``) is imported lazily inside each function that constructs or inspects BRep geometry.
"""
from collections import Counter
import math

from evidence_io import number, require


def vec(x):
    require(isinstance(x, list) and len(x) == 3 and all(number(v) for v in x), "Supply a finite XYZ vector")
    return x


def direction(values):
    if (
        not isinstance(values, (tuple, list))
        or len(values) != 3
        or not all(type(v) in (float, int) and math.isfinite(v) for v in values)
    ):
        raise ValueError("Use three finite world-space direction components")
    length = math.hypot(*values)
    if not math.isfinite(length) or length == 0:
        raise ValueError("Use a nonzero projection direction")
    return tuple(v / length for v in values)


def proper_rotation(matrix):
    if len(matrix) != 16 or not all(type(x) in (int, float) and math.isfinite(x) for x in matrix):
        raise ValueError("Invalid model placement")
    if list(matrix[12:]) != [0, 0, 0, 1]:
        raise ValueError("Expected affine row-major transform")
    rotation = [matrix[i : i + 3] for i in (0, 4, 8)]
    for i in range(3):
        for j in range(3):
            dot = sum(x * y for x, y in zip(rotation[i], rotation[j]))
            if abs(dot - (1 if i == j else 0)) > 1e-8:
                raise ValueError("Placement must preserve supplier dimensions")
    a, b, c = rotation
    determinant = (
        a[0] * (b[1] * c[2] - b[2] * c[1])
        - a[1] * (b[0] * c[2] - b[2] * c[0])
        + a[2] * (b[0] * c[1] - b[1] * c[0])
    )
    if abs(determinant - 1) > 1e-8:
        raise ValueError("Installed part placement must be a proper rotation; reflection changes handedness")


def box_gap(a, b):
    return math.hypot(*(max(a[i] - b[i + 3], b[i] - a[i + 3], 0) for i in range(3)))


def entities(shape, kind):
    from OCP.TopExp import TopExp_Explorer

    it = TopExp_Explorer(shape, kind)
    while it.More():
        yield it.Current()
        it.Next()


def bounds(shape):
    from OCP.BRepBndLib import BRepBndLib
    from OCP.Bnd import Bnd_Box

    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(shape, b, False, False)
    return [*b.CornerMin().Coord(), *b.CornerMax().Coord()]


def volume(shape):
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps

    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, props, True)
    value = props.Mass()
    if not math.isfinite(value):
        raise ValueError("Non-finite solid volume")
    return value


def properties(shape, volume=False):
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps

    g = GProp_GProps()
    if volume:
        BRepGProp.VolumeProperties_s(shape, g, True)
    else:
        BRepGProp.SurfaceProperties_s(shape, g)
    return g.Mass(), list(g.CentreOfMass().Coord())


def boolean_measure(a, b, operation):
    from OCP.BRepCheck import BRepCheck_Analyzer

    result = operation(a, b)
    if not result.IsDone() or result.Shape().IsNull():
        raise ValueError("Unresolved solid Boolean operation")
    shape = result.Shape()
    return volume(shape), BRepCheck_Analyzer(shape).IsValid()


def distance(a, b):
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape

    q = BRepExtrema_DistShapeShape(a, b)
    require(q.IsDone() and number(q.Value()) and q.Value() >= 0, "Unresolved solid separation")
    return q.Value()


def common(a, b, area=False):
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps

    q = BRepAlgoAPI_Common(a, b)
    require(q.IsDone() and not q.Shape().IsNull(), "Unresolved common geometry")
    props = GProp_GProps()
    if area:
        BRepGProp.SurfaceProperties_s(q.Shape(), props)
    else:
        BRepGProp.VolumeProperties_s(q.Shape(), props, True)
    v = props.Mass()
    require(number(v) and v >= 0, "Invalid geometric measure")
    return v


def inscribed_balls(a, b, probes, reserve, *, outside_second=False):
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeVertex
    from OCP.BRepClass3d import BRepClass3d_SolidClassifier
    from OCP.TopAbs import TopAbs_IN, TopAbs_OUT, TopAbs_SHELL
    from OCP.TopExp import TopExp_Explorer
    from OCP.gp import gp_Pnt

    classifiers = [BRepClass3d_SolidClassifier(s) for s in (a, b)]
    boundaries = []
    for shape in (a, b):
        shells = TopExp_Explorer(shape, TopAbs_SHELL)
        require(shells.More(), "Solid has no closed boundary")
        while shells.More():
            boundaries.append(shells.Current())
            shells.Next()
    balls = []
    for raw in probes:
        center = vec(raw)
        p = gp_Pnt(*center)
        for c in classifiers:
            c.Perform(p, 1e-7)
        if classifiers[0].State() != TopAbs_IN or classifiers[1].State() != (TopAbs_OUT if outside_second else TopAbs_IN):
            continue
        point = BRepBuilderAPI_MakeVertex(p).Vertex()
        radius = min(distance(point, shell) for shell in boundaries) - reserve
        if radius <= 0:
            continue
        radius = min([radius, *[math.dist(center, b["centerMm"]) - b["radiusMm"] for b in balls]])
        if radius > 0:
            balls.append(dict(centerMm=center, radiusMm=radius))
    return balls, sum(4 * math.pi * b["radiusMm"] ** 3 / 3 for b in balls)


def load_solids(path, identities=None):
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPCAFControl import STEPCAFControl_Reader
    from OCP.TCollection import TCollection_ExtendedString
    from OCP.TDataStd import TDataStd_Name
    from OCP.TDF import TDF_Label
    from OCP.TDocStd import TDocStd_Document
    from OCP.TopAbs import TopAbs_SOLID
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopLoc import TopLoc_Location
    from OCP.XCAFDoc import XCAFDoc_DocumentTool

    try:
        from OCP.TDF import TDF_LabelSequence
    except ImportError:
        from OCP.collections import Sequence_TDF_Label as TDF_LabelSequence

    doc = TDocStd_Document(TCollection_ExtendedString("BinXCAF"))
    table = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    reader = STEPCAFControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone or not reader.Transfer(doc):
        raise ValueError("Could not import the entire selected STEP")
    roots = TDF_LabelSequence()
    table.GetFreeShapes(roots)
    bodies, surfaces = [], []

    def label_name(label):
        attribute = TDataStd_Name()
        return attribute.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), attribute) else ""

    def visit(label, location, indices, ancestry):
        children = TDF_LabelSequence()
        table.GetComponents_s(label, children)
        if children.Length():
            for i in range(1, children.Length() + 1):
                child, definition = children.Value(i), TDF_Label()
                if not table.GetReferredShape_s(child, definition):
                    raise ValueError("Missing STEP occurrence definition")
                visit(
                    definition,
                    location.Multiplied(table.GetLocation_s(child)),
                    indices + [i],
                    ancestry + [label_name(child), label_name(definition)],
                )
            return
        attribute = TDataStd_Name()
        name = attribute.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), attribute) else ""
        shape = table.GetShape_s(label).Moved(location)
        it = TopExp_Explorer(shape, TopAbs_SOLID)
        n = 0
        while it.More():
            n += 1
            bodies.append((name, ".".join(map(str, indices + [n])), it.Current(), ancestry))
            it.Next()
        if not n:
            surfaces.append(dict(name=name, occurrence=indices))

    for i in range(1, roots.Length() + 1):
        visit(roots.Value(i), TopLoc_Location(), [i], [label_name(roots.Value(i))])
    if not bodies:
        raise ValueError("No STEP solid instances")
    counts = Counter(row[0] for row in bodies)
    names = [name if name and counts[name] == 1 else f"{name or 'Solid'} [{occ}]" for name, occ, _, _ in bodies]
    if len(set(names)) != len(names):
        raise ValueError("Ambiguous solid occurrence identifiers")
    if identities is not None:
        identities.update(
            {key: {"definition": row[0], "instance": row[1], "occurrencePath": row[3]} for key, row in zip(names, bodies)}
        )
    return dict(zip(names, (row[2] for row in bodies))), surfaces


def contact_normal(piece, member, point, force):
    from OCP.BRepClass3d import BRepClass3d_SolidClassifier
    from OCP.TopAbs import TopAbs_IN, TopAbs_ON
    from OCP.gp import gp_Pnt

    require(
        isinstance(point, list) and len(point) == 3 and all(number(v) for v in point)
        and isinstance(force, list) and len(force) == 3 and all(number(v) for v in force)
        and math.hypot(*force) > 0,
        "Record the contact point and signed force on the piece",
    )
    normal = [v / math.hypot(*force) for v in force]

    def location(shape, offset):
        return BRepClass3d_SolidClassifier(shape, gp_Pnt(*[p + n * offset for p, n in zip(point, normal)]), 1e-7).State()

    require(
        location(piece, 0) == TopAbs_ON
        and location(member, 0) == TopAbs_ON
        and location(piece, 1e-4) == TopAbs_IN
        and location(member, -1e-4) == TopAbs_IN,
        "Recorded reaction does not enter the loaded piece from its contacting member",
    )


def supported_segment(shape, point, end, displacement, force, outward):
    """Check the entire straight contact locus on one finite trimmed supporting face."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeVertex
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape
    from OCP.BRepGProp import BRepGProp
    from OCP.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane, GeomAbs_Sphere
    from OCP.GProp import GProp_GProps
    from OCP.gp import gp_Pnt
    from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS

    relative = [p - v for p, v in zip(end, displacement)]
    length = math.dist(point, relative)
    probe = (
        BRepBuilderAPI_MakeEdge(gp_Pnt(*point), gp_Pnt(*relative)).Edge()
        if length > 1e-7
        else BRepBuilderAPI_MakeVertex(gp_Pnt(*point)).Vertex()
    )
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        face = (getattr(TopoDS, "Face_s", None) or TopoDS.Face)(faces.Current())
        faces.Next()
        surface = BRepAdaptor_Surface(face)
        kind = surface.GetType()
        if kind == GeomAbs_Plane:
            axis = surface.Plane().Axis().Direction().Coord()
        elif kind in (GeomAbs_Cylinder, GeomAbs_Sphere):
            obj = surface.Cylinder() if kind == GeomAbs_Cylinder else surface.Sphere()
            center = obj.Location().Coord()

            def radial(p):
                v = [x - y for x, y in zip(p, center)]
                if kind == GeomAbs_Cylinder:
                    line = obj.Axis().Direction().Coord()
                    along = sum(a * b for a, b in zip(line, v))
                    v = [x - along * y for x, y in zip(v, line)]
                mag = math.hypot(*v)
                return [x / mag for x in v] if mag else [0.0, 0.0, 0.0]

            axis = radial(point)
            if math.dist(axis, radial(relative)) > 1e-8:
                continue
        else:
            continue
        sign = -1 if face.Orientation() == TopAbs_REVERSED else 1
        alignment = sum(a * f for a, f in zip(axis, force)) * sign * outward / math.hypot(*force)
        if alignment < 1 - 1e-8:
            continue
        if length <= 1e-7:
            check = BRepExtrema_DistShapeShape(probe, face)
            if check.IsDone() and check.Value() <= 1e-7:
                return True
        else:
            overlap = BRepAlgoAPI_Common(probe, face)
            props = GProp_GProps()
            if overlap.IsDone():
                BRepGProp.LinearProperties_s(overlap.Shape(), props)
                if abs(props.Mass() - length) <= 1e-7:
                    return True
    return False

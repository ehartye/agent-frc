// The delivery envelope of each target, with no robot: whether a piece can be placed or must be launched, the heights
// and stand-off it can be released from, the entry angles the target admits, and the exit speed and energy needed.
// mm, kg, seconds and degrees at the interface; speeds in m/s, energy in J; field frame, z up, plan angles
// counterclockwise from +x. An entry angle is the descent below level at the target; negative is ascending.
// The whole model is one self-contained factory, so a page can inline createEnvelopeModel.toString().
// Keep every constant and helper inside it; it may reference only JavaScript built-ins.
export function createEnvelopeModel() {
  const G = 9806.65;             // mm/s²
  const AIR_KG_M3 = 1.225;       // constant air density for an assumed drag bracket
  // The calculation steps. Release heights are solved exactly, so they have no step.
  const STEP = {entryDeg:1, distanceMm:100, bearingDeg:5};
  // The steps the curves are written at. Nothing is calculated from them, and the values written are exact.
  const OUTPUT = {entryDeg:5, distanceMm:250};
  const DRAG_STEP_MM = 250, DRAG_PATH_MM = 1000; // longest integration step: level, and along the path at the target
  const CIRCLE_SIDES = 90;       // a circular opening is an inscribed polygon: 0.06% of its radius tighter
  const LEVEL = 0.99996;         // |normal z| above this (0.5°) is a level opening
  const TOP_MM = 1;              // hull points this close to the highest are its level top
  const EPS = 1e-6;
  const STATED_LIMITS = [
    'No spin and no lift.',
    'A piece\'s tilt is fixed in flight and doesn\'t follow its path.',
    'The roll about the named axis is free, and the worst roll decides every opening and clearance. A bore that is not vertical is turned to face its element.',
    'A leaned piece tips or rights itself on contact, so its rest on a surface, or its bore over an element it is not lined up with, is not assessed.',
    'No accuracy model: an arc counts when it can be flown, however small its margin.',
    'No collisions with other structures: only the target\'s own opening, rim and lip are checked. Walls below or behind an opening are not.',
    'The stand-off range is drag-free.',
    'Assumed drag only: drag curves use the stated Cd bracket, quadratic drag and ' + AIR_KG_M3 + ' kg/m³ air, and keep the drag-free release height, entry angle and aim.',
    'Exit speeds are not capped, so the fastest ones are beyond any real launcher. A release point is on the field.',
    'A concave opening and a condition after passThrough are not assessed.',
    'A restIn target is judged by its level top: one filled from the side is not represented, and its walls and depth are not checked.',
    'At tilt 0 a bore slanted to its named axis is judged over a post\'s middle, so a tall slanted post can read placeable too easily.',
    'Bouncing out (apart from an entry speed cap), rolling and settling after entry are not modelled.',
  ];

  const finite = Number.isFinite, rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const plus = (a, b, k = 1) => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
  const unit = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
  const vector = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
  const direction = v => vector(v, 3) && Math.hypot(...v) > EPS;
  const points = (p, n, least) => Array.isArray(p) && p.length >= least && p.every(v => vector(v, n));
  const round = (x, places) => { const k = 10 ** places, r = Math.round(x * k) / k; return r === 0 ? 0 : r; };
  const demand = (ok, message) => { if (!ok) throw Error(message); };
  // How far inside (positive) or outside a limit, in the limit's unit; null when no limit decided.
  const marginOf = (limit, value, unit = 'mm') => finite(value) ? {limit, value:round(value, 4), unit} : null;
  const turn = d => { const t = ((d % 360) + 540) % 360 - 180; return t === -180 ? 180 : t; };

  // ---- plane geometry ----

  // The convex hull of 2D points, counterclockwise, without collinear points.
  function hull2(input) {
    const p = input.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const chain = list => {
      const out = [];
      for (const q of list) {
        while (out.length > 1) {
          const [a, b] = out.slice(-2);
          if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 1e-9) break;
          out.pop();
        }
        out.push(q);
      }
      out.pop();
      return out;
    };
    return [...chain(p), ...chain(p.reverse())];
  }
  function area2(poly) {
    let sum = 0;
    poly.forEach((a, i) => { const b = poly[(i + 1) % poly.length]; sum += a[0] * b[1] - a[1] * b[0]; });
    return sum / 2;
  }
  // The outward unit normal m and offset c of every edge of a counterclockwise polygon: inside is m·p ≤ c.
  function edgesOf(poly) {
    return poly.map((a, i) => {
      const b = poly[(i + 1) % poly.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const m = [(b[1] - a[1]) / length, (a[0] - b[0]) / length];
      return {m, c:m[0] * a[0] + m[1] * a[1]};
    });
  }
  // The part of a huge square inside every half-plane m·p ≤ b, or null when none is left.
  function clip(constraints, slack = 0) {
    let poly = [[-1e6, -1e6], [1e6, -1e6], [1e6, 1e6], [-1e6, 1e6]];
    for (const {m, b, smear} of constraints) {
      const limit = b - slack * smear + EPS, next = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        const x = limit - m[0] * p[0] - m[1] * p[1], y = limit - m[0] * q[0] - m[1] * q[1];
        if (x >= 0) next.push(p);
        if ((x >= 0) !== (y >= 0)) next.push([p[0] + (q[0] - p[0]) * x / (x - y), p[1] + (q[1] - p[1]) * x / (x - y)]);
      }
      if (!next.length) return null;
      poly = next;
    }
    return poly;
  }
  const sizeOf = poly => { const c = middle(poly); return 2 * Math.max(...poly.map(p => Math.hypot(p[0] - c[0], p[1] - c[1]))); };
  const middle = poly => [0, 1].map(i => (Math.min(...poly.map(p => p[i])) + Math.max(...poly.map(p => p[i]))) / 2);
  // The smallest circle around 2D points (incremental).
  function enclosingCircle(p) {
    const of2 = (a, b) => ({c:[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], r:Math.hypot(a[0] - b[0], a[1] - b[1]) / 2});
    const of3 = (a, b, c) => {
      const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1], d = 2 * (bx * cy - by * cx);
      if (Math.abs(d) < 1e-9) return null;
      const x = (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d, y = (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d;
      return {c:[a[0] + x, a[1] + y], r:Math.hypot(x, y)};
    };
    const out = (k, q) => !k || Math.hypot(q[0] - k.c[0], q[1] - k.c[1]) > k.r + 1e-7;
    let k = null;
    for (let i = 0; i < p.length; i++) if (out(k, p[i])) {
      k = {c:p[i], r:0};
      for (let j = 0; j < i; j++) if (out(k, p[j])) {
        k = of2(p[i], p[j]);
        for (let n = 0; n < j; n++) if (out(k, p[n])) k = of3(p[i], p[j], p[n]) ?? k;
      }
    }
    return k;
  }

  // A convex polygon with every edge moved in, or null when nothing is left.
  const shrink = (poly, by) => by > 0 ? clip(edgesOf(poly).map(({m, c}) => ({m, b:c - by, smear:0}))) : poly;

  // ---- where a robot may release from ----

  function nearestOnEdge([a, b], p) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
    return [a[0] + t * dx, a[1] + t * dy];
  }
  function inside({poly, edges}, p, border) {
    if (edges.some(e => { const q = nearestOnEdge(e, p); return Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-4; })) return border;
    let odd = false;
    for (const [a, b] of edges) if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) odd = !odd;
    return odd;
  }
  // The frame perimeter may stand in the target's zones (the whole field when it has none), outside floor obstacles.
  function legalArea(game, targetId) {
    const region = poly => ({poly, edges:poly.map((a, i) => [a, poly[(i + 1) % poly.length]])});
    const field = region(game.field.boundaryMm);
    const zones = (game.releaseZones ?? []).filter(z => z.targets === 'all' || z.targets?.includes(targetId)).map(z => region(z.polygonMm));
    const blocks = (game.field.obstaclesMm ?? []).filter(o => !(o.lowerMm > 0)).map(o => region(o.polygonMm));
    const legal = p => inside(field, p, true) && (!zones.length || zones.some(z => inside(z, p, true))) && !blocks.some(o => inside(o, p, false));
    const edges = [field, ...zones, ...blocks].flatMap(r => r.edges);
    const corners = edges.map(e => e[0]);
    for (let i = 0; i < edges.length; i++) for (let j = 0; j < i; j++) {
      const [[a, b], [c, d]] = [edges[i], edges[j]], r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
      const k = r[0] * s[1] - r[1] * s[0];
      if (Math.abs(k) < 1e-9) continue;
      const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / k, w = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / k;
      if (t >= 0 && t <= 1 && w >= 0 && w <= 1) corners.push([a[0] + t * r[0], a[1] + t * r[1]]);
    }
    const stands = corners.filter(legal);
    function distance(p) {
      if (legal(p)) return 0;
      let best = Infinity;
      for (const q of stands) best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1]));
      for (const e of edges) {
        const q = nearestOnEdge(e, p), d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d < best && legal(q)) best = d;
      }
      return best;
    }
    const all = [field, ...zones].flatMap(r => r.poly);
    return {
      distance, zones,
      // A release point is on the field and within the extension limit of where the frame may stand.
      releasable:(p, extension) => inside(field, p, true) && distance(p) <= extension + EPS,
      // How far a point is from being one.
      short:(p, extension) => Math.max(distance(p) - extension, inside(field, p, true) ? 0 : Math.min(...field.edges.map(e => { const q = nearestOnEdge(e, p); return Math.hypot(q[0] - p[0], q[1] - p[1]); }))),
      farthest:p => Math.max(...all.map(q => Math.hypot(q[0] - p[0], q[1] - p[1]))),
    };
  }
  // Where test(x) holds between lo and hi: sampled at the step, each end refined to 0.5 mm.
  function intervals(lo, hi, step, test) {
    const xs = [lo];
    for (let x = Math.ceil((lo + EPS) / step) * step; x < hi - EPS; x += step) xs.push(x);
    if (hi > lo) xs.push(hi);
    const out = [];
    const edge = (yes, no) => { while (Math.abs(no - yes) > 0.5) { const mid = (yes + no) / 2; if (test(mid)) yes = mid; else no = mid; } return yes; };
    let start = null;
    xs.forEach((x, i) => {
      const ok = test(x);
      if (ok && start === null) start = i ? edge(x, xs[i - 1]) : x;
      if (!ok && start !== null) { out.push([start, edge(xs[i - 1], x)]); start = null; }
    });
    if (start !== null) out.push([start, hi]);
    return out;
  }

  // ---- the piece ----

  // The piece at its worst roll: every hull point swept about the named axis through the centre, which is the body
  // origin. Only the convex outline in (radius, height) matters, so a hull of thousands of points becomes a short profile.
  // The axis is vertical, leaned back by the tilt in the vertical plane of flight; the lean turns with the bearing.
  function sweep(piece, {axisBody, tiltDeg = 0}) {
    const axis = unit(axisBody);
    const x = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), y = cross(axis, x);
    const local = piece.hullMm.map(p => [dot(p, x), dot(p, y), dot(p, axis)]);
    const rh = local.map(([a, b, h]) => [Math.hypot(a, b), h]);
    const profile = hull2([...rh, ...rh.map(([r, h]) => [-r, h])]).filter(([r]) => r >= -1e-9).map(([r, h]) => ({r:Math.max(0, r), h}));
    const radius = Math.max(...profile.map(p => p.r));
    let least = radius; // the least half extent the piece itself has in any level direction
    for (let d = 0; d < 360; d += 2) {
      const c = Math.cos(rad(d)), s = Math.sin(rad(d));
      let reach = -Infinity;
      for (const [a, b] of local) { const v = a * c + b * s; if (v > reach) reach = v; }
      least = Math.min(least, reach);
    }
    const lean = [Math.cos(rad(tiltDeg)), Math.abs(Math.sin(rad(tiltDeg)))];
    const grow = (piece.sizeToleranceMm?.plus ?? 0) / 2; // the tolerance is on the overall size: half at each surface
    return {profile, grow, tiltDeg, growthMm:radius - least,
      below:Math.max(...profile.map(p => -p.h * lean[0] + p.r * lean[1])) + grow, above:Math.max(...profile.map(p => p.h * lean[0] + p.r * lean[1])) + grow,
      round:Math.max(...profile.map(p => Math.hypot(p.r, p.h))) + grow};
  }

  const axisAt = (o, bearing) => [-Math.sin(rad(o.tiltDeg)) * Math.cos(rad(bearing)), -Math.sin(rad(o.tiltDeg)) * Math.sin(rad(bearing)), Math.cos(rad(o.tiltDeg))];
  // A direction's part along the leaned axis, and the length of the rest.
  function along(W, axis) {
    const up = dot(W, axis);
    return [up, Math.hypot(W[0] - up * axis[0], W[1] - up * axis[1], W[2] - up * axis[2])];
  }

  // ---- the opening ----

  const fromPolygon = poly => edgesOf(area2(poly) > 0 ? poly : poly.slice().reverse());
  const circlePolygon = (r, n = CIRCLE_SIDES) => Array.from({length:n}, (_, i) => [r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n)]);
  // The level top of a hull: the plan outline of its highest points.
  function topOf(hull) {
    const z = Math.max(...hull.map(p => p[2])), poly = hull2(hull.filter(p => p[2] >= z - TOP_MM).map(p => [p[0], p[1]]));
    return poly.length >= 3 && area2(poly) > 1 ? {z, poly} : null;
  }
  function levelOpening(z, centre, poly, more) {
    return {n:[0, 0, -1], U:[1, 0, 0], V:[0, 1, 0], origin:[centre[0], centre[1], z], level:true, lip:0, tiltDeg:0,
      edges:fromPolygon(poly), poly, size:sizeOf(poly), centre:middle(poly), ...more};
  }
  // What the piece must pass: an opening, with the swept profile that has to fit it. Otherwise {unassessed: reason},
  // {misfit: reason, region} or {held: region, reason} when it can be set in place but no falling entry is assessed.
  function openingFor(condition, piece, swept, axisBody) {
    const kind = Object.keys(condition ?? {}).find(k => ['passThrough', 'restIn', 'supportedBy', 'contains'].includes(k));
    if (!kind) return {unassessed:'The condition is not passThrough, restIn, supportedBy or contains.'};
    const spec = condition[kind];
    if (kind === 'passThrough') return throughOpening(spec, swept);
    demand(points(spec?.hullMm, 3, 4), 'Supply ' + kind + ' hullMm: at least four [x, y, z] points in the field frame.');
    const top = topOf(spec.hullMm), noTop = 'The ' + (kind === 'restIn' ? 'volume' : kind === 'supportedBy' ? 'surface' : 'element') + ' has no level top.';
    // The library grows a hull outward to hold the solid, which would flatter a target: take the growth off its outline.
    if (top) top.poly = shrink(top.poly, spec.hullToleranceMm ?? 0);
    if (kind === 'restIn') return top?.poly ? levelOpening(top.z, [0, 0], top.poly, {profile:swept.profile, grow:swept.grow, tiltDeg:swept.tiltDeg}) : {unassessed:noTop};
    if (kind === 'supportedBy' && swept.tiltDeg) return {unassessed:'A piece at a tilt tips as it lands, so its rest on a surface is not assessed.'};
    if (kind === 'supportedBy') return top?.poly ? levelOpening(top.z + swept.below, [0, 0], top.poly, {profile:[{r:0, h:0}], grow:0}) : {unassessed:noTop};
    return overElement(spec, piece, swept, axisBody);
  }
  function throughOpening(spec, swept) {
    const {plane, outline, lipMm = 0} = spec.opening ?? {};
    demand(vector(plane?.originMm, 3) && [plane.normal, plane.uAxis, plane.vAxis].every(direction) && ['with-normal', 'against-normal'].includes(spec.direction) && finite(lipMm) && lipMm >= 0,
      'Supply passThrough opening.plane originMm, normal, uAxis and vAxis, a direction of with-normal or against-normal, and a nonnegative lipMm.');
    const normal = unit(plane.normal), level = Math.abs(normal[2]) > LEVEL;
    const radius = outline?.circle?.radiusMm, poly = outline?.polygon;
    demand(finite(radius) && radius > 0 || points(poly, 2, 3), 'Supply an outline polygon [[u, v]...] or circle {radiusMm}.');
    const shape = poly ?? circlePolygon(radius);
    if (poly) {
      const h = hull2(poly);
      if (h.length < 3 || Math.abs(Math.abs(area2(poly)) - area2(h)) > 1e-6 * area2(h)) return {unassessed:'The opening outline is not convex.'};
    }
    return {n:normal.map(x => x * (spec.direction === 'with-normal' ? 1 : -1)), U:unit(plane.uAxis), V:unit(plane.vAxis), origin:plane.originMm, level, lip:lipMm,
      edges:fromPolygon(shape), poly:shape, size:sizeOf(shape), centre:poly ? middle(poly) : [0, 0], round:level && !poly && !swept.tiltDeg,
      profile:swept.profile, grow:swept.grow, tiltDeg:swept.tiltDeg};
  }
  // A bore over an element. A vertical bore also falls over the element's top: the bore axis, over the piece's height,
  // must pass a circle of the bore's spare radius at that top.
  function overElement(spec, piece, swept, axisBody) {
    const hull = spec.hullMm, z = Math.max(...hull.map(p => p[2])), all = [0, 1].map(i => hull.reduce((s, p) => s + p[i], 0) / hull.length);
    if (!piece.bore) return {misfit:'The piece has no bore to go over the element.', region:[[...all, z]]};
    const clear = piece.bore.diameterMm - (piece.sizeToleranceMm?.minus ?? 0);
    const own = deg(Math.acos(Math.min(1, Math.abs(dot(unit(piece.bore.axisBody), unit(axisBody)))))), lean = Math.abs(swept.tiltDeg);
    // Turn the bore through every bearing and roll: it can lie at any angle from the vertical between the difference and
    // the sum of its angle to the named axis and the lean. Along each direction the element shows this outline.
    const angles = [];
    for (let t = Math.abs(own - lean); t < own + lean; t += STEP.entryDeg) angles.push(t);
    angles.push(own + lean);
    let best = null;
    for (const t of angles) for (let bearing = 0; bearing < (t < 0.5 ? 1 : 360); bearing++) {
      const u = t < 0.5 ? [0, 0, 1] : [Math.sin(rad(t)) * Math.cos(rad(bearing)), Math.sin(rad(t)) * Math.sin(rad(bearing)), Math.cos(rad(t))];
      const x = t < 0.5 ? [1, 0, 0] : unit(cross([0, 0, 1], u)), y = cross(u, x);
      const circle = enclosingCircle(hull2(hull.map(p => [dot(p, x), dot(p, y)])));
      if (!best || circle.r < best.r - 1e-9) best = {r:circle.r, at:plus(x.map(v => v * circle.c[0]), y, circle.c[1]), u, t};
    }
    const spare = clear / 2 - best.r;
    if (spare < 0 && lean) return {unassessed:'At this tilt the bore does not line up with the element, and a piece that rights itself as it goes on is not assessed.'};
    if (spare < 0) return {fit:spare, misfit:'The bore does not fit over the element: ' + clear.toFixed(1) + ' mm at its smallest, over ' + (2 * best.r).toFixed(1) + ' mm.', region:[[...all, z]]};
    if (lean || best.t >= 0.5) {
      // A leaned ring goes on over the element's upper end.
      const reach = hull.map(p => dot(p, best.u)), lo = Math.min(...reach), hi = Math.max(...reach);
      const at = lean && Math.abs(best.u[2]) > 0.01 ? (best.u[2] > 0 ? hi : lo) : (lo + hi) / 2;
      return {fit:spare, held:[plus(best.at, best.u, at)], reason:lean ? 'The piece is at a tilt, so no falling entry over the element is assessed.' :
        'The bore is not vertical, so no falling entry is assessed.'};
    }
    return levelOpening(z, best.at, circlePolygon(Math.max(spare, 1e-3)), {fit:spare, round:true, centre:[0, 0], grow:0,
      profile:[{r:0, h:swept.above}, {r:0, h:-swept.below}]});
  }

  // Support of the piece's shadow on the opening plane along travel d, and the lip, as limits on where its centre may
  // cross. smear is how much each limit tightens per mm the path drops below its tangent while the piece is crossing.
  function limitsAt(o, d, dn, axis) {
    const list = [];
    const add = (m, c, lipped) => {
      const M = plus(o.U.map(x => x * m[0]), o.V, m[1]), W = plus(M, o.n, -dot(M, d) / dn), [up, flat] = along(W, axis);
      let s = -Infinity;
      for (const p of o.profile) { const v = p.h * up + p.r * flat; if (v > s) s = v; }
      const b = c - s - o.grow * Math.hypot(flat, up), smear = Math.max(0, -W[2]);
      list.push({m, b, smear});
      if (lipped && o.lip > 0) list.push({m, b:b + o.lip * W[2], smear});
    };
    for (const {m, c} of o.edges) add(m, c, o.level);
    if (!o.level && o.lip > 0) {
      // v need not rise when the caller gives uAxis: the lip stands on the lowest point along the plane's own rise.
      const rise = unit([o.U[2], o.V[2], 0]).slice(0, 2), m = rise.map(x => -x);
      add(m, Math.max(...o.poly.map(p => p[0] * m[0] + p[1] * m[1])), true);
    }
    return list;
  }
  const travel = (bearing, entry) => [Math.cos(rad(entry)) * Math.cos(rad(bearing)), Math.cos(rad(entry)) * Math.sin(rad(bearing)), -Math.sin(rad(entry))];
  // Where the piece's centre may cross at this bearing and entry angle: {constraints, region} or null.
  function crossing(o, bearing, entry) {
    const x = shadow(o, bearing, entry), region = x && clip(x.constraints);
    return region && {...x, region};
  }
  function shadow(o, bearing, entry) {
    const d = travel(bearing, entry), dn = dot(d, o.n);
    return dn < 1e-4 ? null : {constraints:limitsAt(o, d, dn, axisAt(o, bearing)), d, dn};
  }
  // How far every edge of the opening could move in before the piece no longer passes here; negative when it does not.
  function spareOf(o, constraints, least = -1e6) {
    const even = constraints.map(({m, b}) => ({m, b, smear:1}));
    let lo = least, hi = o.size;
    if (!clip(even, lo)) return -Infinity;
    while (hi - lo > 1e-4) { const mid = (lo + hi) / 2; if (clip(even, mid)) lo = mid; else hi = mid; }
    return lo;
  }
  // The way in with the most room: the grid, then between its steps, so a window narrower than a step is still found.
  function roomiest(o, bearings, straight) {
    const spare = (b, a, least) => { const x = shadow(o, b, a); return x ? spareOf(o, x.constraints, least) : -Infinity; };
    let best = {bearing:straight ?? bearings[0], entry:deg(Math.asin(Math.max(-1, Math.min(1, -o.n[2]))))};
    best.spare = spare(best.bearing, best.entry);
    for (const b of o.round ? bearings.slice(0, 1) : bearings) for (let a = -90; a <= 90; a += STEP.entryDeg) {
      const x = shadow(o, b, a);
      if (!x) continue;
      const v = spareOf(o, x.constraints, best.spare + 1e-4);
      if (v > best.spare) best = {bearing:b, entry:a, spare:v};
    }
    const refine = (key, reach) => {
      const at = v => spare(...(key === 'entry' ? [best.bearing, Math.max(-90, Math.min(90, v))] : [v, best.entry])), golden = (Math.sqrt(5) - 1) / 2;
      let lo = best[key] - reach, hi = best[key] + reach, x = hi - golden * (hi - lo), y = lo + golden * (hi - lo), fx = at(x), fy = at(y);
      while (hi - lo > 1e-4) {
        if (fx >= fy) { hi = y; y = x; fy = fx; x = hi - golden * (hi - lo); fx = at(x); } else { lo = x; x = y; fx = fy; y = lo + golden * (hi - lo); fy = at(y); }
      }
      const v = key === 'entry' ? Math.max(-90, Math.min(90, (lo + hi) / 2)) : (lo + hi) / 2, f = at(v);
      if (f > best.spare) best = {...best, [key]:v, spare:f};
    };
    refine('entry', STEP.entryDeg);
    if (!o.round) { refine('bearing', STEP.bearingDeg); refine('entry', STEP.entryDeg); }
    return best;
  }
  const pointAt = (o, t) => plus(plus(o.origin, o.U, t[0]), o.V, t[1]);

  // The aims worth trying for one crossing: the middle of the opening when it fits, otherwise of what fits; and the
  // highest, which leaves the most room for a path still rising steeply. Each carries the most curvature κ (path drop
  // κ·s² at s from the crossing) that still clears.
  function depthOf(o, bearing) { // the piece's half depth along the opening's normal
    const [up, flat] = along(o.n, axisAt(o, bearing));
    let S = -Infinity;
    for (const p of o.profile) S = Math.max(S, Math.abs(p.h * up) + p.r * flat);
    return S + o.grow;
  }
  // How far a path of curvature κ drops below its tangent while the piece is crossing; null when it never clears.
  function dropOf(o, bearing, entry, dn, curvature) {
    const S = depthOf(o, bearing), q = dn / Math.cos(rad(entry)), nz = Math.abs(o.n[2]), room = q * q - 4 * nz * curvature * S;
    if (room < 0) return null;
    return curvature * (2 * S / (q + Math.sqrt(room))) ** 2;
  }
  function aimsAt(o, bearing, entry, x, swept) {
    const cos = Math.cos(rad(entry)), q = x.dn / cos, nz = Math.abs(o.n[2]), ahead = [Math.cos(rad(bearing)), Math.sin(rad(bearing))];
    const S = depthOf(o, bearing);
    const ceiling = nz > EPS ? S / nz : 1e5;
    const curvature = e => { if (S <= EPS) return 1e6; const u = Math.min(e, ceiling); return u * q * q / (S + nz * u) ** 2; };
    const fits = t => x.constraints.every(({m, b}) => m[0] * t[0] + m[1] * t[1] <= b + 2 * EPS);
    const room = t => Math.max(0, Math.min(1e5, ...x.constraints.filter(k => k.smear > EPS).map(k => (k.b - k.m[0] * t[0] - k.m[1] * t[1]) / k.smear)));
    const ts = [fits(o.centre) ? o.centre : middle(x.region)];
    if (S > EPS) {
      let lo = 0, hi = Math.min(ceiling, 2 * o.size), best = null; // to 1/8192 of the opening's size
      for (let i = 0; i < 14; i++) { const e = (lo + hi) / 2, poly = clip(x.constraints, e); if (poly) { lo = e; best = poly; } else hi = e; }
      if (best) ts.push(middle(best));
    }
    const middleAt = pointAt(o, o.centre);
    return ts.filter(fits).map(t => {
      const at = pointAt(o, t), along = (at[0] - middleAt[0]) * ahead[0] + (at[1] - middleAt[1]) * ahead[1];
      // A downward crossing: the rising path meets the plane again, going back along it, and must be clear of the rim there.
      let rejoin = Infinity;
      if (o.n[2] < -EPS) {
        const lift = (o.n[0] * ahead[0] + o.n[1] * ahead[1]) / o.n[2], back = [-ahead[0], -ahead[1], lift];
        const w = [dot(back, o.U), dot(back, o.V)];
        rejoin = Math.min(...o.edges.map(({m, c}) => {
          const speed = m[0] * w[0] + m[1] * w[1];
          return speed > EPS ? (c + swept.round - m[0] * t[0] - m[1] * t[1]) / speed : Infinity;
        }));
      }
      return {at, z:at[2], along, q, most:curvature(room(t)), rejoin, down:o.n[2] < -EPS ? nz : 0};
    });
  }
  // The drop y = run·tan(entry) + aim height − release height is set by the speed (vx² = g·run²/2y). Its allowed range
  // at one distance: the release heights, the clearance and the entry speed cap.
  function drops(aim, entry, distance, band, cap) {
    const r = dropRange(aim, entry, distance, band, cap);
    return r && r.lo <= r.hi ? r : null;
  }
  function dropRange(aim, entry, distance, band, cap) {
    const run = distance + aim.along;
    if (run < 1) return null;
    const tan = Math.tan(rad(entry)), cos = Math.cos(rad(entry));
    let lo = Math.max(run * tan + aim.z - band[1], 1e-6), hi = run * tan + aim.z - band[0], most = aim.most;
    if (aim.down) most = Math.min(most, Math.max(aim.q / (aim.down * aim.rejoin), aim.q / (aim.down * run)));
    if (cap) lo = Math.max(lo, G * run * run / (2 * cos * cos * cap * cap));
    hi = Math.min(hi, most * run * run);
    return {lo, hi, run, tan, cos};
  }
  // The arc of least exit speed in an allowed drop range; v² is convex in the drop, least at run/(2cos).
  function slowest(aim, r) {
    const y = Math.min(r.hi, Math.max(r.lo, r.run / (2 * r.cos))), vx = Math.sqrt(G * r.run * r.run / (2 * y)), slope = 2 * y / r.run - r.tan;
    const apex = drop => { // lowest apex: least at the greatest drop
      if (r.tan <= 0) return aim.z;
      return 2 * drop / r.run > r.tan ? aim.z + r.run * r.run * r.tan * r.tan / (4 * drop) : aim.z + r.run * r.tan - drop;
    };
    return {exit:vx * Math.hypot(1, slope) / 1000, entry:vx / r.cos / 1000, exitDeg:deg(Math.atan(slope)),
      release:r.run * r.tan + aim.z - y, apex:apex(r.hi), run:r.run, tan:r.tan, y};
  }

  // ---- drag ----

  // Quadratic drag, integrated backward from the target in horizontal distance s with fourth-order Runge-Kutta:
  // u = 1/vx², p = the path slope; du/ds = −2k·u·√(1+p²), dp/ds = g·u, height falls by ∫p ds. SI units.
  function fly(u0, p0, run, k, n) {
    const h = run / n, g = G / 1000;
    let u = u0, p = p0, sum = 0;
    for (let i = 0; i < n; i++) {
      const a1 = -2 * k * u * Math.sqrt(1 + p * p), b1 = g * u, c1 = p;
      const u2 = u + a1 * h / 2, p2 = p + b1 * h / 2, a2 = -2 * k * u2 * Math.sqrt(1 + p2 * p2), b2 = g * u2;
      const u3 = u + a2 * h / 2, p3 = p + b2 * h / 2, a3 = -2 * k * u3 * Math.sqrt(1 + p3 * p3), b3 = g * u3;
      const u4 = u + a3 * h, p4 = p + b3 * h, a4 = -2 * k * u4 * Math.sqrt(1 + p4 * p4), b4 = g * u4;
      u += h * (a1 + 2 * a2 + 2 * a3 + a4) / 6;
      sum += h * (c1 + 2 * p2 + 2 * p3 + p4) / 6;
      p += h * (b1 + 2 * b2 + 2 * b3 + b4) / 6;
    }
    return {u, p, sum};
  }
  const dragSteps = ({run, tan}) => Math.max(16, Math.ceil(run / DRAG_STEP_MM), Math.ceil(run * Math.hypot(1, tan) / DRAG_PATH_MM));
  // The exit that reaches the same aim at the same entry angle from the same height: secant on the entry speed.
  function dragged(shot, k, refine = 1) {
    const run = shot.run / 1000, y = shot.y / 1000, p0 = -shot.tan, want = y - run * shot.tan;
    const n = dragSteps(shot) * refine;
    let a = 2 * y * 1000 / (G * run * run), fa = fly(a, p0, run, k, n).sum - want, b = a * (1 + k * run), fb, end;
    for (let i = 0; i < 40; i++) {
      end = fly(b, p0, run, k, n);
      fb = end.sum - want;
      if (Math.abs(fb) < 1e-8 || fb === fa) break;
      const next = b - fb * (b - a) / (fb - fa);
      a = b; fa = fb; b = next > 0 ? next : b / 2;
    }
    if (!(end.u > 0) || Math.abs(fb) > 1e-5) return null;
    return {exit:Math.hypot(1, end.p) / Math.sqrt(end.u), exitDeg:deg(Math.atan(end.p))};
  }

  // ---- the report ----

  function check(game) {
    demand(game && typeof game.pieces === 'object' && typeof game.targets === 'object', 'Supply pieces and targets.');
    demand(points(game.field?.boundaryMm, 2, 3), 'Supply field boundaryMm: at least three [x, y] points.');
    demand((game.field.obstaclesMm ?? []).every(o => points(o?.polygonMm, 2, 3)), 'Supply each obstacle polygonMm.');
    demand((game.releaseZones ?? []).every(z => points(z?.polygonMm, 2, 3) && (z.targets === 'all' || Array.isArray(z.targets))),
      'Supply each release zone polygonMm and targets (a list of ids or "all").');
    for (const key of ['maxHeightMm', 'maxExtensionMm']) demand(game.limits?.[key] === null || finite(game.limits?.[key]) && game.limits[key] >= 0,
      'Supply limits ' + key + ': a nonnegative number, or null when it is unknown.');
  }
  function checkPiece(id, p) {
    demand(p, 'Unknown piece "' + id + '".');
    demand(points(p.hullMm, 3, 4), 'Supply piece ' + id + ' hullMm: at least four [x, y, z] points.');
    demand(finite(p.massKg?.min) && finite(p.massKg?.max) && p.massKg.min > 0 && p.massKg.min <= p.massKg.max, 'Supply piece ' + id + ' massKg {min, max}.');
    demand(Array.isArray(p.orientations) && p.orientations.length > 0 && p.orientations.every(o => typeof o?.name === 'string' && direction(o.axisBody)),
      'Supply piece ' + id + ' orientations [{name, axisBody, tiltDeg?}].');
    demand(p.orientations.every(({tiltDeg = 0}) => finite(tiltDeg) && Math.abs(tiltDeg) <= 90), 'Supply piece ' + id + ' orientation tiltDeg from -90 to 90, or leave it out for 0.');
    demand(!p.bore || finite(p.bore.diameterMm) && p.bore.diameterMm > 0 && direction(p.bore.axisBody), 'Supply piece ' + id + ' bore {diameterMm, axisBody}.');
    demand(['minus', 'plus'].every(k => p.sizeToleranceMm?.[k] === undefined || finite(p.sizeToleranceMm[k]) && p.sizeToleranceMm[k] >= 0),
      'Supply piece ' + id + ' sizeToleranceMm {minus, plus} as nonnegative numbers.');
    demand(!p.dragCd || finite(p.dragCd.min) && finite(p.dragCd.max) && p.dragCd.min >= 0 && p.dragCd.min <= p.dragCd.max, 'Supply piece ' + id + ' dragCd {min, max}.');
  }

  // The bearings to look along: the straight-on one and every step round from it, and one from each zone's middle.
  function bearingsTo(o, centre, zones) {
    const straight = o.level ? null : turn(deg(Math.atan2(o.n[1], o.n[0]))), set = new Set();
    for (let b = 0; b < 360; b += STEP.bearingDeg) set.add(round(turn((straight ?? 0) + b), 6));
    for (const z of zones) { const m = middle(z.poly); if (Math.hypot(centre[0] - m[0], centre[1] - m[1]) > 1) set.add(round(deg(Math.atan2(centre[1] - m[1], centre[0] - m[0])), 6)); }
    return {straight, bearings:[...set].sort((a, b) => a - b)};
  }
  // The entry angles admitted at each bearing: grid angles with their crossings, and the ends refined to 0.01°.
  function scan(o, bearings, best) {
    const angles = [];
    for (let a = -90; a <= 90; a += STEP.entryDeg) angles.push(a);
    let shared = null;
    const rowAt = (bearing, extra) => {
      if (o.round && shared) return {...shared, bearing};
      const test = a => crossing(o, bearing, a);
      const list = [...angles, ...extra].sort((p, q) => p - q).map(a => ({a, x:test(a)}));
      if (!list.some(e => e.x) && !o.level) { // a window narrower than the grid: try the steepest incidence
        const a = deg(Math.atan2(-o.n[2], o.n[0] * Math.cos(rad(bearing)) + o.n[1] * Math.sin(rad(bearing))));
        if (Math.abs(a) < 90) { list.push({a, x:test(a)}); list.sort((p, r) => p.a - r.a); }
      }
      const ends = (yes, no) => { while (Math.abs(no - yes) > 0.005) { const mid = (yes + no) / 2; if (test(mid)) yes = mid; else no = mid; } return yes; };
      const ranges = [];
      let start = null;
      list.forEach((e, i) => {
        if (e.x && start === null) start = i ? ends(e.a, list[i - 1].a) : e.a;
        if (!e.x && start !== null) { ranges.push([start, ends(list[i - 1].a, e.a)]); start = null; }
      });
      if (start !== null) ranges.push([start, 90]);
      const row = {bearing, ranges, found:list.filter(e => e.x)};
      if (row.found.length) shared ??= row;
      return row;
    };
    const rows = bearings.map(b => rowAt(b, []));
    // A window between the grid angles.
    return rows.some(r => r.found.length) || best.spare < 0 ? rows : [...rows, rowAt(best.bearing, [best.entry])];
  }
  // Points the piece's centre may cross at, sampled for reach.
  function regionOf(o, rows) {
    const seen = new Map();
    const put = t => { const key = Math.round(t[0] / 20) + '/' + Math.round(t[1] / 20) + '/' + (t[1] < 0); if (!seen.has(key) || pointAt(o, t)[2] < seen.get(key)[2]) seen.set(key, pointAt(o, t)); };
    for (const row of rows) for (const {x} of row.found) {
      put(middle(x.region));
      x.region.forEach((p, i) => {
        const q = x.region[(i + 1) % x.region.length], steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 50));
        for (let k = 0; k < steps; k++) put([p[0] + (q[0] - p[0]) * k / steps, p[1] + (q[1] - p[1]) * k / steps]);
      });
      if (o.round) break;
    }
    return [...seen.values()];
  }
  // A centre height no higher than the limit less the piece's extent below it, within reach of a legal stand. Of the
  // points it could be at, the best is the one whose nearest limit is farthest inside, and that limit gives the margin.
  function placement(region, top, extension, area, fit) {
    const lowest = Math.min(...region.map(p => p[2]));
    let reach = Infinity, low = Infinity, unknown = false, best = null;
    for (const p of region) {
      const height = top === null ? Infinity : top - p[2];
      if (height < -EPS && best && height <= best.value) continue;
      const d = area.distance(p), spare = extension === null ? Infinity : extension - d;
      if (height >= -EPS) reach = Math.min(reach, d);
      if (height >= -EPS && spare >= -EPS && (top === null || extension === null && d > EPS)) { unknown = true; continue; }
      const point = height < spare ? {limit:'height', value:height} : {limit:'extension', value:spare};
      if (point.value >= -EPS) low = Math.min(low, p[2]);
      if (!best || point.value > best.value) best = point;
    }
    const out = {lowestCentreMm:round(lowest, 2), centreLimitMm:top === null ? null : round(top, 2), reachNeededMm:finite(reach) ? round(reach, 1) : null};
    if (best && best.value >= -EPS) {
      const near = fit !== null && fit < best.value ? {limit:'fit', value:fit} : best;
      return {value:true, margin:marginOf(near.limit, near.value), ...out, band:{minMm:round(low, 2), maxMm:round(top, 2)}};
    }
    if (unknown) return {value:'unresolved', margin:null, ...out, reason:'limits.' + (top === null ? 'maxHeightMm' : 'maxExtensionMm') + ' is null.'};
    const reasons = [
      ...(best.limit === 'extension' ? ['The nearest point is ' + (extension - best.value).toFixed(0) + ' mm from a legal stand, past the ' + extension.toFixed(0) + ' mm extension reach.'] : []),
      ...(finite(reach) ? [] : ['The lowest the piece\'s centre may be is ' + lowest.toFixed(1) +
        ' mm, above the height limit less the piece\'s extent below its centre (' + top.toFixed(1) + ' mm).'])];
    return {value:false, margin:marginOf(best.limit, best.value), ...out, reason:reasons.join(' ')};
  }

  function standOffs(o, rows, swept, area, band, extension, cap) {
    const centre = pointAt(o, o.centre), far = area.farthest(centre);
    const release = (bearing, D) => [centre[0] - D * Math.cos(rad(bearing)), centre[1] - D * Math.sin(rad(bearing))];
    const out = [];
    for (const row of rows) {
      if (!row.found.length) continue;
      const legal = intervals(1, far, STEP.distanceMm, D => area.releasable(release(row.bearing, D), extension));
      const angles = row.found.filter(e => Math.abs(e.a) < 90);
      if (!row.aims) { row.aims = angles.map(e => ({a:e.a, aims:aimsAt(o, row.bearing, e.a, e.x, swept)})); if (o.round) rows.forEach(r => { r.aims ??= row.aims; }); }
      const feasible = (D, limit = cap) => row.aims.some(e => e.aims.some(aim => drops(aim, e.a, D, band, limit)));
      const ranges = legal.flatMap(([lo, hi]) => intervals(lo, hi, STEP.distanceMm, D => feasible(D)));
      out.push({row, ranges, legal, feasible});
    }
    return out;
  }
  // The signed distance to the limit that decided whether any stand-off exists. Yes: the entry speed cap when it ends
  // the range, else how much of its longest range the release area could lose. No: the cap's shortfall when the cap is
  // what stops it; else how far the release area is from a distance that works; else how far the arcs are from clearing.
  function standOffMargin(o, seen, area, band, extension, cap, bounds) {
    const centre = pointAt(o, o.centre);
    const each = (spans, use) => { for (const s of seen) for (const [lo, hi] of spans(s)) for (const D of samples(lo, hi)) use(s, D); };
    const samples = (lo, hi) => { const xs = [lo]; for (let x = Math.ceil(lo / STEP.distanceMm) * STEP.distanceMm; x < hi; x += STEP.distanceMm) xs.push(x); return [...xs, hi]; };
    const arcs = (s, D, use) => { for (const e of s.row.aims) for (const aim of e.aims) { const r = dropRange(aim, e.a, D, band, 0); if (r) use(r); } };
    if (!bounds || cap && Object.values(bounds).includes('entry speed cap')) {
      let least = Infinity;
      if (cap) each(s => s.legal, (s, D) => arcs(s, D, r => { if (r.lo <= r.hi) least = Math.min(least, Math.sqrt(G * r.run * r.run / (2 * r.hi)) / r.cos); }));
      if (finite(least)) return marginOf('entry speed cap', (cap - least) / 1000, 'm/s');
    }
    if (bounds) return marginOf('legal release area', Math.max(...seen.flatMap(s => s.ranges.map(([lo, hi]) => hi - lo))));
    let gap = Infinity, short = -Infinity;
    each(() => [[1, area.farthest(centre)]], (s, D) => {
      let works = false;
      arcs(s, D, r => { short = Math.max(short, r.hi - r.lo); works ||= r.lo <= r.hi && (!cap || s.feasible(D)); });
      if (works) gap = Math.min(gap, area.short([centre[0] - D * Math.cos(rad(s.row.bearing)), centre[1] - D * Math.sin(rad(s.row.bearing))], extension));
    });
    return finite(gap) ? marginOf('legal release area', -gap) : marginOf('entry angles and clearance', short);
  }
  // What ends the range: the place a robot may release from, the entry speed cap, or the window and clearance.
  function bound(found, end, cap) {
    const pick = s => end === 'min' ? s.ranges[0][0] : s.ranges.at(-1)[1];
    const s = found.reduce((a, b) => (end === 'min' ? pick(b) < pick(a) : pick(b) > pick(a)) ? b : a), D = pick(s);
    const by = s.legal.some(([lo, hi]) => Math.abs((end === 'min' ? lo : hi) - D) < 1.5) ? 'legal release area' :
      cap && s.feasible(D + (end === 'min' ? -2 : 2), 0) ? 'entry speed cap' : 'entry angles and clearance';
    return [D, by];
  }

  // The release heights every arc on the calculation grid may use, and the speed curves on the output grid. A curve
  // keeps its own first and last distance, and the first and last entry angle keep their curves, wherever they fall.
  function curvesOf(found, piece, band, cap, range, output) {
    const steps = (lo, hi, step) => { const xs = []; for (let x = Math.ceil(lo / step) * step; x < hi; x += step) xs.push(x); return xs; };
    const grid = [...new Set([range[0], ...steps(...range, STEP.distanceMm), range[1]].map(D => round(D, 1)))], heights = [Infinity, -Infinity];
    const within = (s, D) => s.ranges.some(([lo, hi]) => D >= lo - 0.06 && D <= hi + 0.06);
    const angles = [...new Set(found.flatMap(s => s.row.aims.map(e => e.a)))].sort((a, b) => a - b);
    const {min:light, max:heavy} = piece.massKg, energy = (m, v) => v * v * m / 2;
    const kPerKg = piece.dragCd && finite(piece.referenceAreaMm2) && piece.referenceAreaMm2 > 0 ? AIR_KG_M3 * piece.referenceAreaMm2 / 1e6 / 2 : null;
    const bracket = kPerKg === null ? [] : [piece.dragCd.min, piece.dragCd.max];
    let error = 0, step = 0;
    const put = (series, values) => { for (const [key, v, places] of values) (series[key] ??= []).push(v === null || !finite(v) ? null : round(v, places)); };
    // Every arc at one entry angle and distance, with the second aim only where the first cannot be flown.
    const each = (a, D, use) => {
      for (const s of found) if (within(s, D)) for (const e of s.row.aims) if (e.a === a) for (const aim of e.aims) {
        const r = drops(aim, a, D, band, cap);
        if (r) { use(aim, r); break; }
      }
    };
    const shotAt = (a, D) => {
      let best = null, apex = Infinity;
      each(a, D, (aim, r) => {
        const shot = slowest(aim, r);
        apex = Math.min(apex, shot.apex);
        if (!best || shot.exit < best.exit) best = shot;
      });
      return best && {...best, apex};
    };
    const live = angles.map(a => {
      const flown = grid.filter(D => {
        let any = false;
        each(a, D, (aim, r) => {
          any = true;
          heights[0] = Math.min(heights[0], r.run * r.tan + aim.z - r.hi); heights[1] = Math.max(heights[1], r.run * r.tan + aim.z - r.lo);
        });
        return any;
      });
      return {a, first:flown[0], last:flown.at(-1)};
    }).filter(x => x.first !== undefined);
    const entries = [];
    for (const [i, {a, first, last}] of live.entries()) {
      if (i > 0 && i < live.length - 1 && a % output.entryDeg !== 0) continue;
      const distancesMm = [...new Set([first, ...steps(first, last, output.distanceMm), last])], shots = distancesMm.map(D => shotAt(a, D));
      const entry = {entryDeg:round(a, 2), distancesMm, dragFree:{}, ...(bracket.length ? {drag:bracket.map(cd => ({cd}))} : {})};
      shots.forEach((s, i) => {
        put(entry.dragFree, [['exitMps', s?.exit ?? null, 3], ['exitDeg', s?.exitDeg ?? null, 2], ['entryMps', s?.entry ?? null, 3], ['releaseMm', s?.release ?? null, 1],
          ['minApexMm', s?.apex ?? null, 0], ['energyMinJ', s ? energy(light, s.exit) : null, 3], ['energyMaxJ', s ? energy(heavy, s.exit) : null, 3]]);
        bracket.forEach((cd, b) => {
          const slow = s && dragged(s, kPerKg * cd / heavy), fast = s && dragged(s, kPerKg * cd / light), both = slow && fast;
          const e = both ? [energy(light, fast.exit), energy(heavy, slow.exit)] : null;
          put(entry.drag[b], [['exitMinMps', both ? slow.exit : null, 3], ['exitMaxMps', both ? fast.exit : null, 3], ['exitMinDeg', both ? slow.exitDeg : null, 2],
            ['exitMaxDeg', both ? fast.exitDeg : null, 2], ['energyMinJ', e && Math.min(...e), 3], ['energyMaxJ', e && Math.max(...e), 3]]);
          // The error is measured, not assumed: the farthest shot of each angle again at half the step.
          if (b === 1 && both && !shots.slice(i + 1).some(Boolean)) {
            const finer = dragged(s, kPerKg * cd / light, 2);
            if (finer) error = Math.max(error, Math.abs(finer.exit - fast.exit));
          }
          if (s) step = Math.max(step, s.run / dragSteps(s));
        });
      });
      entries.push(entry);
    }
    return {heights, curves:{status:'computed', entries,
      ...(bracket.length ? {dragIntegration:{method:'fourth-order Runge-Kutta in horizontal distance, backward from the target', maxStepMm:round(step, 1),
        exitSpeedErrorMps:round(error, 6)}} : {}),
      ...(piece.dragCd && !bracket.length ? {dragUnresolved:'dragCd is given without referenceAreaMm2.'} : {})}};
  }

  function describe(game, area, targetId, pieceId, orientation, output) {
    const target = game.targets[targetId], piece = game.pieces[pieceId], swept = sweep(piece, orientation);
    const {maxHeightMm, maxExtensionMm} = game.limits, top = maxHeightMm === null ? null : maxHeightMm - swept.below, soft = piece.deformable === true;
    const condition = ['passThrough', 'restIn', 'supportedBy', 'contains'].find(k => target.condition?.[k]);
    const head = {target:targetId, piece:pieceId, orientation:orientation.name, tiltDeg:swept.tiltDeg, condition:condition ?? 'unknown', ...(soft ? {assumesRigid:true} : {}),
      roll:{axis:'the named body axis', treatment:'worst roll', growthMm:round(swept.growthMm, 2)},
      extentBelowMm:round(swept.below, 2), extentAboveMm:round(swept.above, 2),
      modifiers:Object.fromEntries(['orientation', 'maxEntrySpeedMps', 'noRobotContact', 'slots'].filter(k => target[k] !== undefined).map(k => [k, target[k]])),
      ...(target.condition?.passThrough?.then !== undefined ? {notAssessed:['then']} : {})};
    const open = reason => ({delivery:'unresolved', placeable:{value:'unresolved', margin:null, reason}, entryAngle:{status:'unresolved', margin:null, reason},
      releaseHeightMm:{place:null, launch:null, reason}, standOff:{status:'unresolved', margin:null, reason}, curves:{status:'unresolved', reason}});
    const o = openingFor(target.condition, piece, swept, orientation.axisBody);
    if (o.unassessed) return {...head, ...open(o.unassessed)};

    const placed = (region, fit) => {
      const {band = null, ...placeable} = placement(region, top, maxExtensionMm, area, fit);
      return {placeable, band};
    };
    const flat = (reason, {placeable, band}, status = 'unresolved', margin = null) => ({placeable, entryAngle:{status, margin, reason}, releaseHeightMm:{place:band, launch:null, reason},
      standOff:{status, margin, reason}, curves:{status, reason}});
    if (o.held) {
      const p = placed(o.held, o.fit);
      return {...head, delivery:p.placeable.value === true ? 'place' : 'unresolved', ...flat(o.reason, p)};
    }

    let rows, straight = null, misfit = o.misfit, fit = o.fit ?? null;
    if (!misfit) {
      const b = bearingsTo(o, pointAt(o, o.centre), area.zones);
      straight = b.straight;
      const best = roomiest(o, b.bearings, straight);
      fit = Math.min(fit ?? Infinity, best.spare);
      rows = scan(o, b.bearings, best);
      if (!rows.some(r => r.found.length)) misfit = 'The whole piece does not fit the opening at any entry angle or bearing in this orientation.';
    }
    if (misfit) {
      const region = o.region ?? o.poly.map(p => pointAt(o, p)), reason = misfit + (soft ? ' The piece is deformable, and this assumes it is rigid.' : '');
      if (!soft) return {...head, delivery:'infeasible', ...flat(reason, {placeable:{value:false, margin:marginOf('fit', fit), reason}, band:null}, 'none', marginOf('fit', fit))};
      // A soft piece may squeeze in, so only a height or a reach that no squeeze changes rules out placing it.
      const p = placed(region, null).placeable;
      return {...head, delivery:'unresolved', ...flat(reason, {placeable:p.value === false ? p : {...p, value:'unresolved', margin:null, reason}, band:null})};
    }

    const admitted = rows.filter(r => r.ranges.length), spans = admitted.flatMap(r => r.ranges), own = admitted.find(r => r.bearing === round(straight ?? 999, 6));
    const span = list => ({minDeg:round(Math.min(...list.map(r => r[0])), 2), maxDeg:round(Math.max(...list.map(r => r[1])), 2)});
    const entryAngle = {status:'admitted', margin:marginOf('fit', fit), ...span(spans), straightOn:own ? {bearingDeg:round(own.bearing, 2), ...span(own.ranges)} : null,
      byBearing:admitted.map(r => ({bearingDeg:round(r.bearing, 2), rangesDeg:r.ranges.map(x => x.map(v => round(v, 2)))}))};
    const {placeable, band:placeBand} = placed(regionOf(o, rows), fit);
    const missing = top === null ? 'limits.maxHeightMm' : maxExtensionMm === null ? 'limits.maxExtensionMm' : target.maxEntrySpeedMps?.value === null ? 'maxEntrySpeedMps' : null;
    if (missing) {
      const reason = missing + ' is null.';
      return {...head, delivery:placeable.value === true ? 'place' : 'unresolved', placeable, entryAngle,
        releaseHeightMm:{place:placeBand, launch:null, reason}, standOff:{status:'unresolved', margin:null, reason}, curves:{status:'unresolved', reason}};
    }
    const cap = target.maxEntrySpeedMps ? target.maxEntrySpeedMps.value * 1000 : 0, band = [swept.below, top];
    const seen = top < swept.below ? [] : standOffs(o, rows, swept, area, band, maxExtensionMm, cap), found = seen.filter(s => s.ranges.length);
    if (!found.length) {
      const reason = top < swept.below ? 'The piece does not fit under the height limit.' :
        'No legal release point has an arc inside the entry angles' + (cap ? ' and under the entry speed cap.' : '.');
      return {...head, delivery:placeable.value === true ? 'place' : soft || placeable.value === 'unresolved' ? 'unresolved' : 'infeasible', placeable, entryAngle,
        releaseHeightMm:{place:placeBand, launch:null, reason}, standOff:{status:soft ? 'unresolved' : 'none',
          margin:soft ? null : top < swept.below ? marginOf('height', top - swept.below) : standOffMargin(o, seen, area, band, maxExtensionMm, cap, null), reason}, curves:{status:soft ? 'unresolved' : 'none', reason}};
    }
    const [min, minBy] = bound(found, 'min', cap), [max, maxBy] = bound(found, 'max', cap), {heights, curves} = curvesOf(found, piece, band, cap, [min, max], output);
    return {...head, delivery:placeable.value === true ? 'place' : placeable.value === false ? 'launch' : 'unresolved', placeable, entryAngle,
      releaseHeightMm:{place:placeBand, launch:finite(heights[0]) ? {minMm:round(heights[0], 2), maxMm:round(heights[1], 2)} : null},
      standOff:{status:'bounded', margin:standOffMargin(o, found, area, band, maxExtensionMm, cap, {minBy, maxBy}), minMm:round(min, 1), maxMm:round(max, 1), boundedBy:{min:minBy, max:maxBy},
        byBearing:found.map(s => ({bearingDeg:round(s.row.bearing, 2), rangesMm:s.ranges.map(r => r.map(v => round(v, 1)))}))},
      curves};
  }

  /**
   * The delivery envelope of every target × accepted piece × allowed orientation. game is the normalized game
   * section: {pieces, targets, releaseZones, field, limits}, in mm in the field frame. An orientation's axisBody is
   * the body axis held vertical, leaned by tiltDeg in the vertical plane of flight (positive is nose up: the top of the
   * axis leans back toward the launcher), and hullMm is about the piece's centre. Stand-off is the horizontal distance from the released piece's centre to the middle
   * of the opening; a bearing is the plan direction of travel. output {entryDeg, distanceMm} sets the steps the curves
   * are written at; it changes nothing else.
   */
  function envelope(game, {output = OUTPUT} = {}) {
    check(game);
    demand(output?.entryDeg > 0 && output.distanceMm > 0, 'Supply output entryDeg and distanceMm as positive steps.');
    const results = [];
    for (const [targetId, target] of Object.entries(game.targets)) {
      const area = legalArea(game, targetId), ids = target.pieces ?? [], cap = target.maxEntrySpeedMps;
      demand(cap === undefined || cap?.value === null || cap?.value > 0, 'Supply target ' + targetId + ' maxEntrySpeedMps {value}: a positive speed, or null when it is unknown.');
      for (const id of ids) checkPiece(id, game.pieces[id]);
      for (const id of ids) {
        const allowed = game.pieces[id].orientations.filter(x => !Array.isArray(target.orientation) || target.orientation.includes(x.name));
        if (!allowed.length) {
          const reason = 'The piece has no orientation the target allows.';
          results.push({target:targetId, piece:id, orientation:null, delivery:'unresolved', placeable:{value:'unresolved', margin:null, reason}, entryAngle:{status:'unresolved', margin:null, reason},
            releaseHeightMm:{place:null, launch:null, reason}, standOff:{status:'unresolved', margin:null, reason}, curves:{status:'unresolved', reason}});
        }
        for (const orientation of allowed) results.push(describe(game, area, targetId, id, orientation, output));
      }
    }
    return {schema:'agent-frc/delivery-envelope@1', units:{length:'mm', speed:'m/s', angle:'deg', mass:'kg', energy:'J'},
      grid:{entryStepDeg:STEP.entryDeg, distanceStepMm:STEP.distanceMm, bearingStepDeg:STEP.bearingDeg, releaseHeight:'solved exactly, not stepped',
        curveEntryStepDeg:output.entryDeg, curveDistanceStepMm:output.distanceMm},
      gravityMps2:G / 1000, airDensityKgM3:AIR_KG_M3, statedLimits:STATED_LIMITS.slice(), results};
  }

  /**
   * The same geometry for one arrival, for a consumer with its own arcs: admits(bearingDeg, entryDeg, horizontalMps)
   * returns the aims the whole piece can cross at with that horizontal speed, most central first; an empty list when
   * none. margin(...) is how many mm every edge of the opening could move in before it no longer passes: negative when
   * it does not pass, null when it comes from behind or never clears. Null when there is no entry to assess.
   */
  function entry(game, targetId, pieceId, orientationName) {
    check(game);
    const target = game.targets[targetId], piece = game.pieces[pieceId];
    demand(target, 'Unknown target "' + targetId + '".');
    checkPiece(pieceId, piece);
    const orientation = piece.orientations.find(x => x.name === orientationName);
    demand(orientation, 'Unknown orientation "' + orientationName + '" of piece ' + pieceId + '.');
    const swept = sweep(piece, orientation), o = openingFor(target.condition, piece, swept, orientation.axisBody);
    if (!o.edges) return null;
    const bend = mps => G / (2 * (mps * 1000) ** 2);
    return {centreMm:pointAt(o, o.centre), extentBelowMm:swept.below, admits(bearingDeg, entryDeg, horizontalMps) {
      const x = Math.abs(entryDeg) < 90 && crossing(o, bearingDeg, entryDeg);
      return x ? aimsAt(o, bearingDeg, entryDeg, x, swept).filter(aim => bend(horizontalMps) <= aim.most).map(aim => ({pointMm:aim.at})) : [];
    }, margin(bearingDeg, entryDeg, horizontalMps) {
      const x = Math.abs(entryDeg) < 90 ? shadow(o, bearingDeg, entryDeg) : null, drop = x && dropOf(o, bearingDeg, entryDeg, x.dn, bend(horizontalMps));
      return drop === null ? null : spareOf(o, x.constraints.map(k => ({...k, b:k.b - drop * k.smear})));
    }};
  }

  return {envelope, entry};
}

const model = createEnvelopeModel();
export function deliveryEnvelope(game) { return model.envelope(game); }

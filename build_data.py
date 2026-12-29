# /// script
# requires-python = ">=3.12"
# dependencies = [
#     "marimo==0.26.1", "geopandas>=1.0", "numpy", "pandas", "osmnx>=2.0", "shapely>=2.0", "networkx",
#     "scipy", "rasterio", "folium", "mapclassify", "matplotlib", "plotly",
# ]
# ///
"""Run the notebook and export what the website needs.

    uv run build_data.py [--notebook notebook/setubal_safer_school_routes.py] [--cache ./cache]

The notebook is only read, never changed. Every speed, slope and danger input comes from its own tables.
"""

import argparse
import importlib.util
import json
import sys
from datetime import date
from pathlib import Path

import geopandas as gpd
import numpy as np
import osmnx as ox
import pandas as pd
import shapely
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

HERE = Path(__file__).parent
parser = argparse.ArgumentParser()
parser.add_argument("--notebook", default=HERE / "notebook" / "setubal_safer_school_routes.py")
parser.add_argument("--cache", default=HERE / "cache")
args = parser.parse_args()
OUT = HERE / "public" / "data"
OUT.mkdir(parents=True, exist_ok=True)

sys.dont_write_bytecode = True
ox.settings.cache_folder = str(args.cache)
spec = importlib.util.spec_from_file_location("notebook", args.notebook)
notebook = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notebook)
_, nb = notebook.app.run()

crs = nb["metric_crs"]
city = nb["boundary"].to_crs(crs).geometry.iloc[0]
left, bottom, right, top = city.buffer(1500).bounds
X0, Y0 = round(left), round(bottom)
frame = shapely.box(left, bottom, right, top)

# Edge classes, shared with router.js
NO_CARS, SMALL_TOWN, SMALL_RURAL, MAIN, ACROSS, BESIDE_MAIN = range(6)
FORWARD, BACK, TRACK, STEPS, SERVICE, BESIDE = 1, 2, 4, 8, 16, 32


def write(name, rows):
    """A JSON array with one record per line."""
    path = OUT / name
    path.write_text("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n]\n")
    print(f"{name}: {len(rows):,} records, {path.stat().st_size / 1e6:.1f} MB")


def goes_across(edges):
    """Paths next to a main street that cut across it: these are crossings, not sidewalks."""
    lines = edges.geometry.to_numpy()
    road = np.flatnonzero(edges.main & (edges.road != "motorway") & ~edges.is_path)
    paths = np.flatnonzero(edges.main & edges.is_path)
    middle = shapely.line_interpolate_point(lines[paths], 0.5, normalized=True)
    near = lines[road][shapely.STRtree(lines[road]).nearest(middle)]
    at, end = shapely.line_locate_point(near, middle), shapely.length(near)

    def direction(a, b):
        return np.degrees(np.arctan2(shapely.get_y(b) - shapely.get_y(a), shapely.get_x(b) - shapely.get_x(a)))

    street = direction(shapely.line_interpolate_point(near, np.maximum(at - 5, 0)), shapely.line_interpolate_point(near, np.minimum(at + 5, end)))
    path = direction(shapely.get_point(lines[paths], 0), shapely.get_point(lines[paths], -1))
    angle = np.abs(street - path) % 180
    across = np.zeros(len(edges), bool)
    across[paths] = (np.minimum(angle, 180 - angle) > 45) & (edges["length"].to_numpy()[paths] <= 60)
    return across


def beside_small(edges, metres=12):
    """Pavements drawn as their own line along a small street: (their rows, the rows of the streets they follow).

    The notebook does this for main streets. A walker there is still next to those cars, and may have to step around
    parked ones, which the map does not show. Only paths running along the street count, not links that cross it.
    """
    lines = edges.geometry.to_numpy()
    highway = edges.highway.astype(str)
    street = np.flatnonzero(edges.small)
    path = np.flatnonzero((edges.road == "no cars") & ~highway.str.contains("steps|service|pedestrian"))
    middle = shapely.line_interpolate_point(lines[path], 0.5, normalized=True)
    p, s = shapely.STRtree(lines[street]).query(middle, predicate="dwithin", distance=metres)
    path, street, middle = path[p], street[s], middle[p]

    def direction(line, at):
        a, b = (shapely.line_interpolate_point(line, np.clip(at + d, 0, shapely.length(line))) for d in (-5, 5))
        return np.degrees(np.arctan2(shapely.get_y(b) - shapely.get_y(a), shapely.get_x(b) - shapely.get_x(a)))

    at = shapely.line_locate_point(lines[street], middle)
    angle = np.abs(direction(lines[street], at) - direction(lines[path], shapely.length(lines[path]) / 2)) % 180
    pairs = pd.DataFrame({"path": path, "street": street, "away": shapely.distance(lines[street], middle)})
    pairs = pairs[np.minimum(angle, 180 - angle) <= 45].sort_values("away").drop_duplicates("path")
    return pairs.path.to_numpy(), pairs.street.to_numpy()


street_ids = {}


def street_id(name):
    if not isinstance(name, str):
        return -1
    return street_ids.setdefault(name, len(street_ids))


def export_network(mode):
    nodes, edges = nb[f"{mode}_nodes"], nb[f"{mode}_edges"]
    if mode == "bike":
        edges = edges.assign(is_path=edges.road == "no cars")
    keep = shapely.within(shapely.points(nodes.x, nodes.y), city.buffer(1500 if mode == "walk" else 3000))
    new_id = np.where(keep, np.cumsum(keep) - 1, -1)

    kind = np.select(
        [edges.road == "no cars", edges.small & edges.built_up, edges.small, edges.main & ~edges.is_path],
        [NO_CARS, SMALL_TOWN, SMALL_RURAL, MAIN], BESIDE_MAIN,
    )
    if mode == "walk":
        kind = np.where(goes_across(edges), ACROSS, kind)
        pavement, along = beside_small(edges)
        kind[pavement] = kind[along]
        edges = edges.copy()
        for column in ("limit", "open_width", "street"):
            edges.iloc[pavement, edges.columns.get_loc(column)] = edges[column].to_numpy()[along]
        print(f"pavements beside small streets: {edges['length'].to_numpy()[pavement].sum() / 2000:.0f} km")
    usual = np.where(edges.main, nb["usual_width"]["main"], nb["usual_width"]["small"])
    wider = (edges.open_width - usual).clip(-15, 15).fillna(0)
    tags = [c for c in ("cycleway", "cycleway:both", "cycleway:left", "cycleway:right") if c in edges]
    track = edges[tags].astype(str).apply(lambda s: s.str.contains("track|separate")).any(axis=1)
    highway = edges.highway.astype(str)
    flags = track * TRACK + highway.str.contains("steps") * STEPS + highway.str.contains("service") * SERVICE

    if mode == "walk":
        flags = flags + np.isin(np.arange(len(edges)), pavement) * BESIDE

    table = pd.DataFrame({
        "i": edges.i, "j": edges.j, "m": edges["length"].round(1), "kind": kind, "limit": edges.limit.round(),
        "wider": (wider * 10).round().astype(int), "width": edges.open_width.round(), "flags": flags.astype(int),
        "street": edges.street, "line": edges.geometry,
    })
    table = table[(new_id[table.i] >= 0) & (new_id[table.j] >= 0) & (table.i != table.j)]
    if mode == "walk":
        trees = [cKDTree(np.c_[p.geometry.x, p.geometry.y]) for p in (nb["crossings"][nb["crossings"].signals], nb["crossings"])]
        to_light, to_any = (t.query(nodes[["x", "y"]])[0] for t in trees)
        crossing = np.select([to_light <= 30, to_any <= 30], [0, 1], 2)
    else:
        crossing = np.zeros(len(nodes), int)

    # A two-way street is two rows in the notebook. Store it once, with a flag for each direction.
    seen, rows = {}, []
    for r in table.itertuples(index=False):
        a, b = min(r.i, r.j), max(r.i, r.j)
        way = FORWARD if r.i == a else BACK
        key = (a, b, round(r.m), r.kind, r.limit, r.street if isinstance(r.street, str) else "")
        if key in seen and not rows[seen[key]][6] & way:
            rows[seen[key]][6] |= way
            continue
        points = np.round(shapely.get_coordinates(shapely.simplify(r.line, 1.5))).astype(int) - (X0, Y0)
        if way == BACK:
            points = points[::-1]
        middle = [int(v) for v in points[1:-1].ravel()]
        seen[key] = len(rows)
        width = None if pd.isna(r.width) else int(r.width)
        rows.append([int(new_id[a]), int(new_id[b]), float(r.m), int(r.kind), int(r.limit), int(r.wider), int(r.flags) | way, street_id(r.street), width, middle])
    kept = nodes[keep]
    write(f"{mode}-nodes.json", [
        [round(x - X0), round(y - Y0), round(h * 10), int(c)] for x, y, h, c in zip(kept.x, kept.y, kept.height, crossing[keep])
    ])
    write(f"{mode}-edges.json", rows)
    return new_id


ids = {mode: export_network(mode) for mode in ("walk", "bike")}

# Residents of the municipality at each junction, for build_summary.mjs. Not needed by the website, so not published.
residents = nb["population"][nb["population"].within(city)]
homes_at = {}
for mode in ("walk", "bike"):
    nodes = nb[f"{mode}_nodes"]
    junction = cKDTree(nodes[["x", "y"]]).query(np.c_[residents.geometry.x, residents.geometry.y])[1]
    count = np.bincount(junction, weights=residents.people, minlength=len(nodes))
    homes_at[mode] = [[int(ids[mode][n]), round(float(count[n]), 2)] for n in np.flatnonzero(count) if ids[mode][n] >= 0]
    print(f"{mode}: {sum(p for _, p in homes_at[mode]):,.0f} residents at {len(homes_at[mode]):,} junctions")
(HERE / "residents.json").write_text(json.dumps(homes_at))

# Parity samples: the website must reproduce these notebook results (see tests/parity.mjs)
rng = np.random.default_rng(1)
parity = {}
for mode in ("walk", "bike"):
    times, targets = nb[f"{mode}_times"], nb[f"school_{mode}"]
    schools_i, nodes_i = np.nonzero(np.isfinite(times) & (ids[mode][None, :] >= 0))
    pick = rng.choice(len(schools_i), 400, replace=False)
    edges, speed, weight = nb[f"{mode}_edges"], nb[f"{mode}_speed_now"], nb[f"{mode}_weight_now"]
    sample = rng.choice(len(edges), 3000, replace=False)
    parity[mode] = {
        "times": [[int(ids[mode][n]), int(ids[mode][targets[s]]), float(times[s, n])] for s, n in zip(schools_i[pick], nodes_i[pick])],
        "edges": [
            [int(ids[mode][edges.i[e]]), int(ids[mode][edges.j[e]]), round(float(edges["length"][e]), 1), float(speed[e]), float(weight[e])]
            for e in sample if ids[mode][edges.i[e]] >= 0 and ids[mode][edges.j[e]] >= 0 and edges.i[e] != edges.j[e]
        ],
    }
(HERE / "tests").mkdir(exist_ok=True)
(HERE / "tests" / "parity.json").write_text(json.dumps(parity))

# Basemap: land, water, green, beach, rail, buildings
west, south, east, north = gpd.GeoSeries([frame], crs=crs).to_crs(4326).total_bounds
context = ox.features_from_bbox((west, south, east, north), tags={
    "natural": ["coastline", "water", "beach", "wood"], "leisure": ["park", "garden"], "railway": ["rail"],
    "landuse": ["forest"], "place": ["neighbourhood", "quarter", "suburb", "village", "town", "city", "hamlet"],
}).reset_index().to_crs(crs)
walk_nodes = nb["walk_nodes"]


def rings(geometry, tolerance, smallest):
    out = []
    for part in shapely.get_parts(shapely.get_parts(shapely.simplify(shapely.make_valid(geometry), tolerance))):
        if part.geom_type == "Polygon" and part.area >= smallest:
            out += [part.exterior, *[h for h in part.interiors if shapely.Polygon(h).area >= smallest]]
    return [(np.round(shapely.get_coordinates(r)).astype(int) - (X0, Y0)).ravel().tolist() for r in out]


def polygons(mask):
    chosen = context[mask & context.geom_type.isin(["Polygon", "MultiPolygon"])]
    return shapely.make_valid(chosen.geometry.to_numpy())


coast = context[context.natural == "coastline"].geometry
coast_lines = shapely.union_all([g.exterior if g.geom_type == "Polygon" else g for g in coast] + [frame.exterior])
pieces = shapely.get_parts(shapely.polygonize([shapely.node(coast_lines)]))
points = shapely.points(walk_nodes.x, walk_nodes.y)
density = np.array([shapely.contains_xy(p, walk_nodes.x, walk_nodes.y).sum() for p in pieces])
land = shapely.union_all(pieces[density / shapely.area(pieces) > 1e-6])
print("land pieces", (density > 0).sum(), "of", len(pieces), f"land share {land.area / frame.area:.0%}")

base = [["land", rings(land, 4, 500)]]
for name, mask, tolerance, smallest in (
    ("wood", (context.natural == "wood") | (context.landuse == "forest"), 8, 3000),
    ("park", context.leisure.isin(["park", "garden"]), 3, 400),
    ("beach", context.natural == "beach", 5, 500),
    ("water", context.natural == "water", 5, 800),
):
    merged = shapely.intersection(shapely.union_all(polygons(mask)), frame)
    base.append([name, rings(merged, tolerance, smallest)])
rail = context[(context.railway == "rail") & (context.geom_type == "LineString")].geometry
base.append(["rail", [(np.round(shapely.get_coordinates(shapely.simplify(g, 3))).astype(int) - (X0, Y0)).ravel().tolist() for g in rail]])
homes = nb["buildings"]
homes = homes[shapely.within(shapely.centroid(homes), city) & (shapely.area(homes) >= 25)]
base.append(["building", [r for g in homes for r in rings(g, 1, 25)]])
write("basemap.json", base)

# Search index: street names split into clusters, because the same name can exist in two towns
places = context[context.place.notna() & context.name.notna()].copy()
places["geometry"] = places.representative_point()
rank = {"city": 0, "town": 1, "suburb": 2, "village": 2, "quarter": 3, "neighbourhood": 4, "hamlet": 4}
places = places[places.place.isin(rank) & places.within(city.buffer(500))]
places["rank"] = places.place.map(rank)
places = places.sort_values("rank").drop_duplicates("name")
place_tree = cKDTree(np.c_[places.geometry.x, places.geometry.y])
search = [[n, "", round(g.x - X0), round(g.y - Y0), int(r)] for n, g, r in zip(places.name, places.geometry, places["rank"])]

named = nb["walk_edges"].dropna(subset=["street"])
middle = shapely.line_interpolate_point(named.geometry.to_numpy(), 0.5, normalized=True)
named = named.assign(x=shapely.get_x(middle), y=shapely.get_y(middle))
named = named[shapely.within(middle, city)]
for street, group in named.groupby("street"):
    xy = group[["x", "y"]].to_numpy()
    pairs = cKDTree(xy).query_pairs(400, output_type="ndarray")
    part = connected_components(csr_matrix((np.ones(len(pairs)), (pairs[:, 0], pairs[:, 1])), shape=(len(xy), len(xy))), directed=False)[1]
    for p in range(part.max() + 1):
        own = xy[part == p]
        x, y = own[np.argmin(((own - np.median(own, axis=0)) ** 2).sum(axis=1))]
        search.append([street, places.name.iloc[place_tree.query([x, y])[1]], round(x - X0), round(y - Y0), 9])
write("search.json", search)

# Schools: give unnamed ones a location people can recognise
schools = nb["schools"]
near_street = cKDTree(named[["x", "y"]].to_numpy()).query(np.c_[schools.geometry.x, schools.geometry.y])[1]

# Where a trip ends. The notebook uses the junction nearest to the middle of the grounds, which can be across the road.
# Here: the junctions nearest to a mapped gate, else every junction within 25 m of the grounds, else the notebook's choice.
grounds = ox.features_from_place(nb["PLACE"], tags={"amenity": "school"}).reset_index().to_crs(crs)
assert (shapely.distance(grounds.representative_point().to_numpy(), schools.geometry.to_numpy()) < 0.01).all()
gates = ox.features_from_polygon(nb["boundary"].geometry.iloc[0], tags={"entrance": True, "barrier": ["gate", "entrance", "swing_gate"]}).to_crs(crs)
gates = gates.geometry[gates.geom_type == "Point"].to_numpy()


def arrivals(mode, k):
    nodes = nb[f"{mode}_nodes"]
    usable = np.flatnonzero(ids[mode] >= 0)
    points, area = shapely.points(nodes.x.to_numpy()[usable], nodes.y.to_numpy()[usable]), grounds.geometry[k]
    at_gate = gates[shapely.distance(gates, shapely.boundary(area)) < 6]
    if len(at_gate):
        found = np.unique([shapely.distance(points, g).argmin() for g in at_gate])
    else:
        found = np.flatnonzero(shapely.dwithin(points, area, 25))
    found = usable[found] if len(found) else [nb[f"school_{mode}"][k]]
    return [int(ids[mode][n]) for n in found], bool(len(at_gate))


rows = []
for k, s in enumerate(schools.itertuples()):
    name = s.name if s.name != "Unnamed school" else f"Escola sem nome, perto de {named.street.iloc[near_street[k]]}"
    area = places.name.iloc[place_tree.query([s.geometry.x, s.geometry.y])[1]]
    rows.append([name, area, round(s.geometry.x - X0), round(s.geometry.y - Y0), arrivals("walk", k)[0], arrivals("bike", k)[0], int(arrivals("walk", k)[1])])
write("schools.json", rows)
write("streets.json", list(street_ids))
write("meta.json", [{"built": date.today().isoformat(), "gapBelowLimit": nb["gap_below_limit"], "width": round(right - left), "height": round(top - bottom)}])

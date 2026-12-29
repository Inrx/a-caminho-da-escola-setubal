# /// script
# requires-python = ">=3.12"
# dependencies = [
#     "marimo",
#     "geopandas>=1.0",
#     "numpy",
#     "pandas",
#     "osmnx>=2.0",
#     "shapely>=2.0",
#     "networkx",
#     "scipy",
#     "rasterio",
#     "folium",
#     "mapclassify",
#     "matplotlib",
#     "plotly",
# ]
# ///

import marimo

__generated_with = "0.26.1"
app = marimo.App(width="medium")


@app.cell
def _():
    from statistics import NormalDist

    import geopandas as gpd
    import marimo as mo
    import numpy as np
    import osmnx as ox
    import pandas as pd
    import plotly.graph_objects as go
    import rasterio
    import shapely
    from rasterio.merge import merge
    from rasterio.windows import from_bounds
    from scipy.ndimage import gaussian_filter, map_coordinates
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components, dijkstra
    from scipy.spatial import cKDTree
    import networkx as nx
    from plotly.subplots import make_subplots

    return (
        NormalDist,
        cKDTree,
        connected_components,
        csr_matrix,
        dijkstra,
        from_bounds,
        gaussian_filter,
        go,
        gpd,
        make_subplots,
        map_coordinates,
        merge,
        mo,
        np,
        nx,
        ox,
        pd,
        rasterio,
        shapely,
    )


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    # Safer routes to school in Setúbal

    The isochrone notebook asked *how far* a child can get in 5 minutes on foot or 15 minutes by bike.
    This one asks **how safe those routes are, and what would make them safer**.

    We follow the same logic a street designer would:

    1. Build the walking and cycling network, **with hills**
    2. Find the routes to each school
    3. Compare the speed cars are **allowed** to drive with the speed they **actually** drive
    4. Learn why a few km/h matter so much
    5. Measure danger along the routes
    6. Find the missing crossings and the missing bike links
    7. Test scenarios: 30 and 20 km/h, closed streets, one-way streets, bike tracks
    8. Decide which schools come first, and write the plan

    Design guidance comes from the
    [Global Street Design Guide](https://globaldesigningcities.org/publication/global-street-design-guide/) (GSDG).
    Its sister guide, [Designing Streets for Kids](https://globaldesigningcities.org/publication/designing-streets-for-kids/), is a good next read.

    Every number is one of three things, and the text says which:
    **measured** (someone observed it), **mapped** (volunteers drew it in OpenStreetMap) or **assumed** (we chose it).
    """)


@app.cell(hide_code=True)
def _(headline, mo):
    mo.callout(mo.md(headline), kind="info")


@app.cell
def _(mo):
    minor_speed = mo.ui.slider(20, 45, value=32, label="Actual speed on small streets (km/h, assumed)", show_value=True)
    width_effect = mo.ui.slider(0, 6, step=1, value=3, label="Extra speed on a street 10 m wider than usual (km/h, assumed)", show_value=True)
    closure_m = mo.ui.slider(50, 200, step=25, value=100, label="School street: close to cars within (m)", show_value=True)
    track_km = mo.ui.slider(0, 40, step=5, value=20, label="Protected bike track to build (km)", show_value=True)
    mo.vstack([mo.md("**Change these and everything below updates:**"), minor_speed, width_effect, closure_m, track_km])
    return closure_m, minor_speed, track_km, width_effect


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ## 1. The network, with hills

    We need four sources:

    | Ingredient | Source | Kind |
    |---|---|---|
    | Streets, speed limits, crossings, schools | OpenStreetMap | mapped |
    | Terrain height, 30 m grid | Copernicus GLO-30 | measured |
    | Where people live, 30 m grid | Meta / CIESIN population map | modelled from census |
    | Building outlines, to measure how wide streets are | OpenStreetMap | mapped |

    The walking network reaches 1.5 km past the municipal boundary and the bike network 7 km, as in the first notebook.
    """)


@app.cell
def _(ox):
    PLACE = "Setúbal, Portugal"
    boundary = ox.geocode_to_gdf(PLACE)
    metric_crs = boundary.estimate_utm_crs()

    # Ask OSMnx to keep extra street details that matter for safety
    ox.settings.useful_tags_way = sorted(
        set(ox.settings.useful_tags_way)
        | {"cycleway", "cycleway:both", "cycleway:left", "cycleway:right"}
    )

    def area_around(metres):
        return boundary.to_crs(metric_crs).buffer(metres).to_crs(4326).union_all()

    G_walk = ox.project_graph(ox.graph_from_polygon(area_around(1500), network_type="walk"), to_crs=metric_crs)
    G_bike = ox.project_graph(ox.graph_from_polygon(area_around(7000), network_type="bike"), to_crs=metric_crs)
    G_car = ox.project_graph(ox.graph_from_polygon(area_around(1500), network_type="drive"), to_crs=metric_crs)
    return G_bike, G_car, G_walk, PLACE, area_around, boundary, metric_crs


@app.cell
def _(PLACE, area_around, metric_crs, ox):
    schools = ox.features_from_place(PLACE, tags={"amenity": "school"}).reset_index().to_crs(metric_crs)
    schools["geometry"] = schools.representative_point()
    schools["name"] = schools["name"].fillna("Unnamed school")
    schools["label"] = schools["name"] + " (#" + schools.index.astype(str) + ")"
    schools = schools[["name", "label", "geometry"]]

    crossings = ox.features_from_polygon(
        area_around(1500), tags={"highway": ["crossing", "traffic_signals"]}
    ).to_crs(metric_crs)
    crossings["geometry"] = crossings.representative_point()
    crossings["signals"] = (crossings["highway"] == "traffic_signals") | (crossings["crossing"] == "traffic_signals")
    return crossings, schools


@app.cell
def _(
    area_around,
    from_bounds,
    gaussian_filter,
    gpd,
    merge,
    metric_crs,
    np,
    rasterio,
):
    # Both grids live online. We read only the window we need, not the whole file.
    def load_heights(box):
        # Setúbal sits on the edge between two tiles (9° W), so we need both
        tile = "Copernicus_DSM_COG_10_N38_00_W0{}_00_DEM"
        url = "https://copernicus-dem-30m.s3.amazonaws.com/" + tile + "/" + tile + ".tif"
        grid, transform = merge([rasterio.open(url.format(west, west)) for west in ("10", "09")], bounds=tuple(box))
        # The grid includes roofs and trees. Light smoothing removes some of that noise.
        return gaussian_filter(grid[0].astype(float), sigma=1), transform

    def load_population(box):
        url = "https://dataforgood-fb-data.s3.amazonaws.com/hrsl-cogs/hrsl_general/hrsl_general-latest.vrt"
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"), rasterio.open(url) as source:
            window = from_bounds(*box, source.transform).round_offsets().round_lengths()
            people = np.nan_to_num(source.read(1, window=window).astype(float)).clip(0)
            rows, cols = np.nonzero(people)
            x, y = source.window_transform(window) * (cols + 0.5, rows + 0.5)
        return gpd.GeoDataFrame({"people": people[rows, cols]}, geometry=gpd.points_from_xy(x, y), crs=4326).to_crs(metric_crs)

    study_box = gpd.GeoSeries([area_around(7000)]).buffer(0.01).total_bounds
    height, height_transform = load_heights(study_box)
    population = load_population(study_box)
    return height, height_transform, population


@app.cell
def _(
    boundary,
    height,
    height_transform,
    map_coordinates,
    metric_crs,
    mo,
    np,
    population,
):
    def height_at(lon, lat):
        col, row = ~height_transform * (np.asarray(lon, float), np.asarray(lat, float))
        return map_coordinates(height, [row - 0.5, col - 0.5], order=1, mode="nearest")

    city_people = population.people[population.within(boundary.to_crs(metric_crs).geometry.iloc[0])].sum()
    fort, square, castle = height_at([-8.9107, -8.8930, -8.9008], [38.5172, 38.5243, 38.5661])

    mo.md(f"""
    **Always check new data against something you know.**

    - Residents inside the municipality: **{city_people:,.0f}**, close to the official population of a little over 120,000.
    - Praça de Bocage is near sea level: **{square:.0f} m**. Forte de São Filipe is on a hill: **{fort:.0f} m**. Palmela castle is higher still: **{castle:.0f} m**.

    Checks like these catch real mistakes. An early version of this notebook read only one of the two height tiles, which put the hilltop fort at 14 m.
    """)
    return (height_at,)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### One table for every network

    Walking, cycling and driving networks have the same shape, so one function can prepare all three.
    Each row is a street segment **in one direction**, because uphill and downhill are different trips.

    `road` is simplified to: the main street types, `small street`, or `no cars` (paths, squares, steps).
    """)


@app.cell
def _(cKDTree, height_at, np, ox, pd, population):
    MAIN = ["motorway", "trunk", "primary", "secondary", "tertiary"]
    SMALL = ["unclassified", "residential", "living_street"]

    def as_list(value):
        """OSMnx merges segments, so a tag can be one value or a list of them."""
        return value if isinstance(value, list) else [value]

    def road_type(highway):
        kinds = [str(h).replace("_link", "") for h in as_list(highway)]
        ranked = [k for k in MAIN + SMALL if k in kinds]  # most important first
        return ranked[0] if ranked else "no cars"

    def posted_limit(maxspeed):
        numbers = [int(m) for m in as_list(maxspeed) if isinstance(m, str) and m.isdigit()]
        return min(numbers) if numbers else np.nan

    def people_within(edges, metres):
        """Residents within some distance of each segment's midpoint: tells town streets from country roads."""
        middle = edges.geometry.interpolate(0.5, normalized=True)
        homes = cKDTree(np.c_[population.geometry.x, population.geometry.y])
        nearby = homes.query_ball_point(np.c_[middle.x, middle.y], metres, workers=-1)
        people = population.people.values
        return np.array([people[cells].sum() for cells in nearby])

    def network_table(graph):
        nodes = ox.graph_to_gdfs(graph, edges=False)
        lonlat = nodes.geometry.to_crs(4326)
        nodes = pd.DataFrame({"x": nodes.geometry.x, "y": nodes.geometry.y, "height": height_at(lonlat.x, lonlat.y)})

        edges = ox.graph_to_gdfs(graph, nodes=False).reset_index()
        position = pd.Series(range(len(nodes)), index=nodes.index)
        edges["i"], edges["j"] = edges["u"].map(position), edges["v"].map(position)

        # Slope = rise / run. Very short segments exaggerate height errors, so run is at least 30 m.
        rise = nodes.height.values[edges.j] - nodes.height.values[edges.i]
        edges["slope"] = (rise / edges["length"].clip(lower=30)).clip(-0.2, 0.2)

        edges["road"] = edges["highway"].map(road_type)
        edges["main"] = edges["road"].isin(MAIN)
        edges["small"] = edges["road"].isin(SMALL)
        # Merged segments can carry several names in random order. Sorting keeps every run identical.
        edges["street"] = edges["name"].map(lambda n: sorted(as_list(n), key=str)[0])
        edges["tagged_limit"] = edges["maxspeed"].map(posted_limit)

        # Limit: the mapped one, else the one mapped elsewhere on the same main street, else the general legal limit
        same_street = edges.tagged_limit.where(edges.main).groupby(edges.street).transform("median").where(edges.main)
        edges["built_up"] = people_within(edges, 300) >= 100
        legal = np.select(
            [edges.road == "motorway", edges.road == "living_street", edges.main & ~edges.built_up], [120, 20, 90], 50
        )
        edges["limit"] = edges.tagged_limit.fillna(same_street).fillna(pd.Series(legal, index=edges.index))
        return nodes, edges

    return (network_table,)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### How wide is each street?

    Width matters, because drivers go faster where there is more space. But almost no street in Setúbal has its width mapped. So we **measure it ourselves**:

    1. Stop every 15 m along a street.
    2. Look left and right, at a right angle, until we hit a building (up to 80 m away).
    3. Add both distances.
    4. Give each segment the median of all measurements on the same street within 250 m.

    This is the space **between buildings**. It includes sidewalks, parking, trees and front gardens, not only the roadway.
    On Avenida Luísa Todi it also includes the park in the middle.

    Why look as far as 80 m? A first version stopped at 40 m and gave Luísa Todi 33 m, less than half its real width. A short reach misses exactly the widest streets.
    """)


@app.cell
def _(area_around, metric_crs, ox):
    buildings = ox.features_from_polygon(area_around(7000), tags={"building": True}).to_crs(metric_crs)
    buildings = buildings.geometry[buildings.geom_type.isin(["Polygon", "MultiPolygon"])].to_numpy()
    return (buildings,)


@app.cell
def _(buildings, cKDTree, np, pd, shapely):
    building_tree = shapely.STRtree(buildings)

    def gap_to_building(x, y, direction_x, direction_y, reach):
        """Metres from each point to the first building in one direction. Infinite if there is none."""
        start = shapely.points(x, y)
        look = shapely.linestrings(np.stack([np.c_[x, y], np.c_[x + direction_x * reach, y + direction_y * reach]], axis=1))
        point, building = building_tree.query(look, predicate="intersects")
        distance = shapely.distance(start[point], shapely.intersection(look[point], buildings[building]))
        nearest = np.full(len(x), np.inf)
        np.minimum.at(nearest, point, distance)
        return nearest

    def measure_width(edges, step=15, reach=80, nearby=250):
        """Median distance between buildings, using all measurements on the same street within `nearby` metres."""
        streets = np.flatnonzero(edges.main | edges.small)
        lines = edges.geometry.to_numpy()[streets]
        length = shapely.length(lines)
        stops = np.maximum((length / step).round().astype(int), 1)
        line = np.repeat(np.arange(len(lines)), stops)
        order = np.arange(len(line)) - np.repeat(stops.cumsum() - stops, stops)
        along = (order + 0.5) / stops[line] * length[line]

        def position(metres):
            point = shapely.line_interpolate_point(lines[line], metres.clip(0, length[line]))
            return shapely.get_x(point), shapely.get_y(point)

        (x, y), (x0, y0), (x1, y1) = position(along), position(along - 2), position(along + 2)
        size = np.hypot(x1 - x0, y1 - y0).clip(1e-6)
        side_x, side_y = -(y1 - y0) / size, (x1 - x0) / size
        left, right = gap_to_building(x, y, side_x, side_y, reach), gap_to_building(x, y, -side_x, -side_y, reach)

        # Unnamed segments only use their own measurements
        name = edges.street.iloc[streets].reset_index(drop=True)
        name = name.where(name.notna(), "unnamed " + name.index.astype(str))
        samples = pd.DataFrame({"name": name.to_numpy()[line], "x": x, "y": y, "width": left + right})
        samples = samples[np.isfinite(samples.width) & (left > 0.5) & (right > 0.5)]
        measured = {street: group[["x", "y", "width"]].to_numpy() for street, group in samples.groupby("name")}

        middle = shapely.line_interpolate_point(lines, 0.5, normalized=True)
        middle = np.c_[shapely.get_x(middle), shapely.get_y(middle)]
        width = np.full(len(edges), np.nan)
        for street, rows in name.groupby(name).groups.items():
            if street in measured:
                found = measured[street]
                for row, close in zip(rows, cKDTree(found[:, :2]).query_ball_point(middle[rows], nearby)):
                    if len(close) >= 3:
                        width[streets[row]] = np.median(found[close, 2])
        return width

    return (measure_width,)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    **A trap in the map.** In some places volunteers drew the sidewalk as its own line, separate from the road. Our routes then follow a line with
    "no cars", although a busy avenue is two metres away. Streets that are *better mapped* would look *safer*.

    So on the walking network, any path within 12 m of a main street counts as being **on** that street.
    We do not do this for bikes, because a separate cycle path really does protect.
    """)


@app.cell
def _(G_bike, G_car, G_walk, measure_width, network_table):
    def add_street_beside(edges, metres=12):
        """Give a path the traffic of the main street it runs along. Its walkers are still next to those cars."""
        main = edges.loc[edges.main & (edges.road != "motorway"), ["road", "main", "street", "limit", "tagged_limit", "open_width", "geometry"]]
        paths = edges.loc[edges.road == "no cars", ["geometry"]].copy()
        paths["geometry"] = paths.interpolate(0.5, normalized=True)
        beside = paths.sjoin_nearest(main, max_distance=metres)
        beside = beside[~beside.index.duplicated()]
        edges = edges.assign(is_path=edges.road == "no cars")
        columns = ["road", "main", "street", "limit", "tagged_limit", "open_width"]
        edges.loc[beside.index, columns] = beside[columns]
        return edges

    def with_width(nodes, edges):
        return nodes, edges.assign(open_width=measure_width(edges))

    walk_nodes, walk_edges = with_width(*network_table(G_walk))
    walk_edges = add_street_beside(walk_edges)
    bike_nodes, bike_edges = with_width(*network_table(G_bike))
    car_nodes, car_edges = with_width(*network_table(G_car))
    return bike_edges, bike_nodes, car_edges, car_nodes, walk_edges, walk_nodes


@app.cell(hide_code=True)
def _(mo):
    mo.md(r"""
    ### Turning slope into time

    **Walking** uses Tobler's hiking function, a classic formula fitted to real hikers. Speed falls by a factor of
    $e^{-3.5\,|s + 0.05|}$, where $s$ is the slope. We scale it so flat ground gives 4.5 km/h.

    **Cycling** uses physics. A child pushes with roughly constant effort, and that power is spent on rolling,
    air and climbing:

    $$P = v\,\big(m g\,(c_r + s) + \tfrac{1}{2}\rho\, C_d A\, v^2\big)$$

    We take the power needed for 15 km/h on the flat, then solve for $v$ on each slope. Below 4.5 km/h the child gets off
    and pushes. Downhill is capped at 20 km/h.

    **Which trip counts?** Going to a school at the bottom of a hill is quick. Going home is not, and a child does both.
    So we use the **longest** of the two trips. A home is in range only if the way there *and* the way back fit the time limit.
    """)


@app.cell
def _(np):
    def walk_minutes(edges):
        def slowdown(slope):
            return np.exp(3.5 * np.abs(slope + 0.05)) / np.exp(3.5 * 0.05)

        flat = edges["length"] / (4.5 * 1000 / 60)
        return flat * slowdown(edges.slope)

    def bike_speed(slope, flat_kmh=15, mass_kg=50, rolling=0.008, drag_area=0.45):
        """Speed at constant effort. Solved on a grid of slopes, then interpolated."""
        drag = 0.5 * 1.2 * drag_area
        flat = flat_kmh / 3.6
        power = flat * (mass_kg * 9.81 * rolling + drag * flat**2)
        slopes, speeds = np.linspace(-0.2, 0.2, 161), np.linspace(0.3, 8, 400)
        solved = [
            np.interp(0, speeds * (mass_kg * 9.81 * (rolling + s) + drag * speeds**2) - power, speeds) for s in slopes
        ]
        return np.clip(np.interp(slope, slopes, solved) * 3.6, 4.5, 20)

    def bike_minutes(edges):
        return edges["length"] / 1000 / bike_speed(edges.slope.values) * 60

    return bike_minutes, bike_speed, walk_minutes


@app.cell
def _(bike_speed, np, pd):
    pd.DataFrame({
        "slope": ["4% down", "flat", "2% up", "4% up", "6% up"],
        "bike km/h": bike_speed(np.array([-0.04, 0, 0.02, 0.04, 0.06])).round(1),
    })


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    A gentle 2% climb nearly halves a child's cycling speed. That is why hills matter far more for the
    orange area than for the blue one, as we are about to see.

    ## 2. Find the routes to each school

    `ego_graph` told us which streets are *reachable*. Now we also want to know **how many people use each street**.

    1. Give every home in the population grid to its nearest junction.
    2. Run Dijkstra **from the school, on the reversed network**. This gives every home's quickest way *to* the school in one go.
    3. Swap the direction of every segment and run it again. Now we have the way **home**. Keep the longest of the two times.
    4. Start at the furthest home and pass people along, junction by junction, like streams joining a river.

    The result is a matrix with one row per school and one column per street segment.
    Each value is the number of residents whose quickest route to that school uses that segment.
    The longest trip decides **who** is in range. The streets we count are the ones on the way to school.

    We have no pupil addresses, so **every resident stands in for a possible pupil**. A home near three schools counts three times.
    """)


@app.cell
def _(cKDTree, csr_matrix, dijkstra, np):
    def nearest_node(nodes, points):
        return cKDTree(nodes[["x", "y"]]).query(np.c_[points.geometry.x, points.geometry.y])[1]

    def quickest_times(edges, n_nodes, minutes, targets, limit, allowed=None):
        """Minutes from every junction to each target, plus the next junction on the way."""
        table = edges[["i", "j"]].assign(minutes=np.asarray(minutes), row=np.arange(len(edges)))
        if allowed is not None:
            table = table[np.asarray(allowed)]
        # If two segments join the same junctions, keep the quicker one
        table = table.sort_values("minutes").drop_duplicates(["i", "j"])
        reversed_network = csr_matrix((table.minutes, (table.j, table.i)), shape=(n_nodes, n_nodes))
        times, next_node = dijkstra(reversed_network, indices=np.asarray(targets), return_predecessors=True, limit=limit)
        return times, next_node, table

    def both_trips(edges, n_nodes, minutes, targets, limit, allowed=None):
        """Minutes to school and minutes back home, for every junction."""
        way_home = edges.assign(i=edges.j, j=edges.i)
        return tuple(quickest_times(e, n_nodes, minutes, targets, limit, allowed)[0] for e in (edges, way_home))

    def longest_times(*args, **kwargs):
        """Minutes for the longest of the two trips. Infinite if either one is over the limit."""
        return np.maximum(*both_trips(*args, **kwargs))

    def segment_lookup(table):
        return dict(zip(zip(table.i, table.j), table.row))

    def route_flows(times, next_node, table, people, n_edges):
        """Schools x segments matrix: residents using each segment to reach each school. `people` has one row per school."""
        segment = segment_lookup(table)
        rows, cols, values = [], [], []
        for school in range(len(times)):
            reached = np.flatnonzero(np.isfinite(times[school]))
            load = np.where(np.isfinite(times[school]), people[school], 0.0)
            for node in reached[np.argsort(-times[school][reached])]:  # furthest first
                following = next_node[school][node]
                if following >= 0 and load[node] > 0:
                    rows.append(school)
                    cols.append(segment[(node, following)])
                    values.append(load[node])
                    load[following] += load[node]
        return csr_matrix((values, (rows, cols)), shape=(len(times), n_edges))

    return (
        both_trips,
        longest_times,
        nearest_node,
        quickest_times,
        route_flows,
        segment_lookup,
    )


@app.cell
def _(
    bike_edges,
    bike_minutes,
    bike_nodes,
    longest_times,
    nearest_node,
    np,
    population,
    quickest_times,
    route_flows,
    schools,
    walk_edges,
    walk_minutes,
    walk_nodes,
):
    WALK_LIMIT, BIKE_LIMIT = 5, 15  # minutes, as in the isochrone notebook

    def people_at(nodes):
        return np.bincount(nearest_node(nodes, population), weights=population.people, minlength=len(nodes))

    def routes_to_school(nodes, edges, minutes, people, limit):
        targets = nearest_node(nodes, schools)
        times, next_node, table = quickest_times(edges, len(nodes), minutes, targets, limit)
        longest = longest_times(edges, len(nodes), minutes, targets, limit)
        in_range = np.isfinite(longest) * people  # schools x junctions
        return targets, longest, route_flows(times, next_node, table, in_range, len(edges))

    walk_people, bike_people = people_at(walk_nodes), people_at(bike_nodes)
    school_walk, walk_times, walk_flow = routes_to_school(walk_nodes, walk_edges, walk_minutes(walk_edges), walk_people, WALK_LIMIT)
    school_bike, bike_times, bike_flow = routes_to_school(bike_nodes, bike_edges, bike_minutes(bike_edges), bike_people, BIKE_LIMIT)
    return (
        BIKE_LIMIT,
        WALK_LIMIT,
        bike_flow,
        bike_people,
        bike_times,
        school_bike,
        school_walk,
        walk_flow,
        walk_people,
        walk_times,
    )


@app.cell
def _(
    BIKE_LIMIT,
    WALK_LIMIT,
    bike_edges,
    bike_nodes,
    bike_people,
    bike_times,
    longest_times,
    np,
    pd,
    school_bike,
    school_walk,
    schools,
    walk_edges,
    walk_nodes,
    walk_people,
    walk_times,
):
    def residents(times, people):
        return np.isfinite(times) @ people

    # The same calculation, pretending Setúbal is flat
    walk_times_flat = longest_times(walk_edges, len(walk_nodes), walk_edges["length"] / 75, school_walk, WALK_LIMIT)
    bike_times_flat = longest_times(bike_edges, len(bike_nodes), bike_edges["length"] / 250, school_bike, BIKE_LIMIT)

    reach = pd.DataFrame({
        "school": schools.label,
        "walk": residents(walk_times, walk_people),
        "walk_flat": residents(walk_times_flat, walk_people),
        "bike": residents(bike_times, bike_people),
        "bike_flat": residents(bike_times_flat, bike_people),
    })
    reach["bike_lost_to_hills"] = 1 - reach.bike / reach.bike_flat.clip(lower=1)
    hill_loss = {m: 1 - reach[m].sum() / reach[f"{m}_flat"].sum() for m in ("walk", "bike")}
    return hill_loss, reach, residents


@app.cell
def _(
    BIKE_LIMIT,
    WALK_LIMIT,
    bike_edges,
    bike_minutes,
    bike_nodes,
    bike_people,
    both_trips,
    hill_loss,
    mo,
    np,
    pd,
    reach,
    residents,
    school_bike,
    school_walk,
    walk_edges,
    walk_minutes,
    walk_nodes,
    walk_people,
):
    # What if we counted the shortest trip instead?
    shortest = {
        "On foot, 5 min": residents(np.minimum(*both_trips(walk_edges, len(walk_nodes), walk_minutes(walk_edges), school_walk, WALK_LIMIT)), walk_people),
        "By bike, 15 min": residents(np.minimum(*both_trips(bike_edges, len(bike_nodes), bike_minutes(bike_edges), school_bike, BIKE_LIMIT)), bike_people),
    }
    trip_rules = pd.DataFrame({
        "If Setúbal were flat": ["100%", "100%"],
        "Shortest trip counts": [f"{shortest[k].sum() / reach[flat].sum():.0%}" for k, flat in zip(shortest, ("walk_flat", "bike_flat"))],
        "Longest trip counts (our choice)": [f"{1 - hill_loss[mode]:.0%}" for mode in ("walk", "bike")],
    }, index=list(shortest))
    mo.vstack([mo.md("**How much does the choice of trip matter?** Residents in range of a school, compared with a flat city:"), trip_rules, mo.md("More than 100% is possible, because walking down a gentle slope is faster than walking on the flat.")])


@app.cell
def _(go):
    BLUE, ORANGE, RED, GREY = "#257de0", "#f47230", "#ec4647", "#D1D5DB"

    def tidy(fig, title, subtitle, source, height=420):
        """One look for every chart: takeaway title, units underneath, source at the bottom."""
        fig.update_layout(
            template="plotly_white",
            height=height,
            title=dict(
                text=f"<b>{title}</b><br><span style='font-size:12px;color:#4B5563'>{subtitle}</span>",
                font=dict(size=16, color="#111827"),
                x=0.01,
                xref="container",
                y=0.96,
            ),
            font=dict(family="Arial", size=12, color="#374151"),
            margin=dict(t=80, b=90, l=10, r=30),
            showlegend=False,
        )
        fig.update_xaxes(showgrid=False, showline=True, linecolor="#9CA3AF", automargin=True, zeroline=False)
        fig.update_yaxes(showgrid=False, automargin=True, zeroline=False)
        fig.add_annotation(
            text=f"Source: {source}", xref="paper", yref="paper", x=0, y=0, yshift=-78,
            xanchor="left", showarrow=False, font=dict(size=10, color="#6B7280"),
        )
        return fig

    def bars(labels, values, color, text):
        return go.Bar(
            x=values, y=labels, orientation="h", marker_color=color, text=text, textposition="outside",
            cliponaxis=False, hovertemplate="%{y}: %{text}<extra></extra>",
        )

    return BLUE, GREY, ORANGE, RED, bars, tidy


@app.cell
def _(ORANGE, bars, go, hill_loss, reach, tidy):
    def plot_hill_loss():
        worst = reach[reach.bike_flat > 5000].nlargest(10, "bike_lost_to_hills").iloc[::-1]
        fig = go.Figure(bars(worst.school, worst.bike_lost_to_hills, ORANGE, [f"{v:.0%}" for v in worst.bike_lost_to_hills]))
        fig.update_xaxes(visible=False, range=[0, 1.1])
        return tidy(
            fig,
            f"Hills cost cycling {hill_loss['bike']:.0%} of its reach, but walking only {hill_loss['walk']:.0%}",
            "Residents who can no longer ride there and back, 15 minutes each way, once slopes count. Ten most affected schools",
            "Copernicus GLO-30 heights, OpenStreetMap, Meta/CIESIN population",
            height=460,
        )

    plot_hill_loss()


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ## 3. Allowed speed and actual speed

    **Allowed** speed comes from the map. Where no limit is mapped we use the general legal limit: 50 km/h in towns,
    20 km/h in *zonas de coexistência*, 90 km/h outside. A street counts as "in town" if at least 100 people live within 300 m.
    On streets where the limit *is* mapped, that rule picks the right side about 7 times out of 10, so a few country roads will be wrong.

    **Actual** speed is harder. I found no public speed measurements for Setúbal's streets, so we estimate it from two real studies:

    - **Main streets.** In roadside measurements in 2025, **76% of cars in Portuguese towns kept to the limit**
      ([European Road Safety Observatory](https://road-safety.transport.ec.europa.eu/document/download/d6cd0a96-c4c1-4520-b939-67865167a66d_en?filename=erso-country-overview-2026-PT.pdf)).
      If speeds follow a bell curve, that tells us where its centre must be.
    - **Small streets.** Parked cars, short blocks and corners slow people down long before the limit does.
      A large [UK study](https://assets.publishing.service.gov.uk/media/5bf2bab940f0b6078acc6f4d/20mph-headline-report.pdf) found a typical speed
      below 32 km/h on minor streets with a 48 km/h limit. We assume 32, and you can change it with the slider at the top.
    """)


@app.cell
def _(NormalDist):
    SHARE_WITHIN_LIMIT = 0.76  # measured, Portugal, urban roads, 2025
    SPREAD = 8  # km/h, assumed: typical spread of free-flowing urban speeds

    # If 76% of a bell curve lies below the limit, its centre sits this far under the limit
    gap_below_limit = NormalDist().inv_cdf(SHARE_WITHIN_LIMIT) * SPREAD
    round(gap_below_limit, 1)
    return (gap_below_limit,)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Wide streets invite speed

    Two streets can have the same 50 km/h sign and feel completely different, if one is twice as wide. So we move each street **up or down**, depending on its width.

    How much? The evidence points the same way, but it is mixed:

    | Study | What it found |
    |---|---|
    | [UK residential streets](https://assets.publishing.service.gov.uk/media/5a79e60ced915d6b1deb426a/manualforstreetsevidence.pdf) (TRL, 2007) | A roadway of 10 m instead of 5 m: 3 to 6 km/h faster. That is about **1 km/h per metre** |
    | [Global Street Design Guide](https://globaldesigningcities.org/publication/global-street-design-guide/designing-streets-people/designing-for-motorists/travel-lanes/geometry/) | Each extra 30 cm of lane: almost 5 km/h faster. Much stronger, but measured on wide suburban roads in the US |
    | [Milan](https://arxiv.org/html/2507.04434), 22,818 street segments | Streets where most drivers respect 30 km/h are 13 m **narrower** on average |
    | [Brescia](https://pmc.ncbi.nlm.nih.gov/articles/PMC11538745/) | Lane width made **no clear difference**. An extra lane added 3 km/h, and parked cars took away 5 |
    | [Texas, suburban main roads](https://library.ctr.utexas.edu/hostedPDFs/tti/1769-S.pdf) | Wider lanes were faster, but **not** once the speed limit was included |

    We measured the space between *buildings*, and only part of any extra space becomes roadway. We assume a third does.
    So a street that is 10 m wider than usual gets about **3 km/h** more. That is a careful guess, and there is a slider for it at the top.

    A street of **usual** width keeps the estimate from above. The 76% figure already mixes wide and narrow streets, so raising everything would count width twice.
    """)


@app.cell
def _(car_edges, np):
    # The usual width of streets in town, for main and small streets
    in_town = car_edges[car_edges.built_up & car_edges.open_width.notna()]
    usual_width = {"main": in_town.open_width[in_town.main].median(), "small": in_town.open_width[in_town.small].median()}

    def width_bonus(edges, per_10m):
        """Extra km/h because a street is wider than usual (negative if narrower). Zero if we could not measure it."""
        extra = edges.open_width - np.where(edges.main, usual_width["main"], usual_width["small"])
        return (extra.clip(-15, 15).fillna(0) / 10 * per_10m).to_numpy()  # beyond 15 m the extra space is rarely roadway

    return usual_width, width_bonus


@app.cell
def _(gap_below_limit, np, width_bonus, width_effect):
    def actual_speed(edges, small_street_speed, gap=gap_below_limit, per_10m=width_effect.value):
        """Typical car speed on each segment (km/h). Zero where there are no cars."""
        # Low limits are obeyed less: in the UK study the typical driver was at or just above a 20 mph limit
        typical = np.where(edges.limit > 30, edges.limit - gap, edges.limit)
        small = edges.small & edges.built_up
        typical = np.where(small, np.minimum(typical, small_street_speed), typical)
        typical = np.maximum(typical + width_bonus(edges, per_10m), 10)
        return np.where(edges.road == "no cars", 0.0, typical)

    return (actual_speed,)


@app.cell
def _(
    BLUE,
    actual_speed,
    bars,
    bike_edges,
    bike_zone,
    go,
    minor_speed,
    street_km,
    tidy,
    usual_width,
):
    def widest_streets():
        """Main streets near schools, with the distance between buildings."""
        near = bike_edges[bike_zone & bike_edges.main.values & (bike_edges.road != "motorway").values]
        near = near[near.open_width.notna()]  # only the parts we could measure
        near = near.assign(km=street_km(near), speed=actual_speed(near, minor_speed.value))
        streets = near.groupby("street").agg(width=("open_width", "median"), km=("km", "sum"), speed=("speed", "median"), limit=("limit", "median"))
        return streets[streets.km >= 0.25].sort_values("width", ascending=False)

    def plot_widest():
        top = widest_streets().head(12).iloc[::-1]
        fig = go.Figure(bars(top.index, top.width, BLUE, [f"{w:.0f} m, about {v:.0f} km/h" for w, v in zip(top.width, top.speed)]))
        fig.add_vline(x=usual_width["main"], line=dict(color="#6B7280", width=1))
        fig.add_annotation(x=usual_width["main"], y=1, yref="paper", yshift=12, text=f"usual main street: {usual_width['main']:.0f} m", showarrow=False, font=dict(size=11))
        fig.update_xaxes(visible=False, range=[0, top.width.max() * 1.35])
        return tidy(
            fig,
            "The widest main streets near schools",
            "Median distance between buildings, and estimated typical car speed",
            "measured on OpenStreetMap building outlines. Speeds are estimates",
            height=480,
        )

    plot_widest()


@app.cell
def _(
    actual_speed,
    bike_edges,
    bike_flow,
    minor_speed,
    mo,
    pd,
    walk_edges,
    walk_flow,
):
    def speed_by_road(edges, flow):
        table = edges.assign(used=flow.sum(axis=0).A1 * edges["length"], actual=actual_speed(edges, minor_speed.value))
        table = table[table.used > 0]
        table["kind"] = table.main.map({True: "Main street", False: "Small street"}).where(table.road != "no cars", "No cars")
        rows = {}
        for kind, group in table.groupby("kind"):
            share = group.used / group.used.sum()
            rows[kind] = {
                "share of route distance": f"{group.used.sum() / table.used.sum():.0%}",
                "allowed km/h": f"{(group.limit * share).sum():.0f}",
                "actual km/h (estimate)": f"{(group.actual * share).sum():.0f}",
                "limit is mapped": f"{share[group.tagged_limit.notna()].sum():.0%}",
            }
        rows["No cars"] = {"share of route distance": rows["No cars"]["share of route distance"]}
        return pd.DataFrame(rows).T.fillna("–")

    speed_walk, speed_bike = speed_by_road(walk_edges, walk_flow), speed_by_road(bike_edges, bike_flow)
    mo.vstack([mo.md("**Walking routes**"), speed_walk, mo.md("**Cycling routes**"), speed_bike])
    return speed_bike, speed_walk


@app.cell(hide_code=True)
def _(mo, speed_bike, speed_walk):
    mo.md(f"""
    Read the first column. Walking routes hug small streets: only **{speed_walk.loc['Main street', 'share of route distance']}**
    of the distance is along main streets. Cycling routes are longer, so **{speed_bike.loc['Main street', 'share of route distance']}**
    is on main streets, where cars go fastest.

    Notice also that on small streets, actual speed is already far below what is allowed. Remember that when we test 30 km/h.
    """)


@app.cell(hide_code=True)
def _(mo):
    mo.md(r"""
    ## 4. Why a few km/h matter so much

    Two separate things happen when a car goes faster.

    **It needs more road to stop.** Distance = thinking + braking, and slope $s$ changes the braking part:

    $$d = v\,t + \frac{v^2}{2g(\mu + s)}$$

    with a reaction time $t$ of 1.5 s and friction $\mu$ of 0.7 (dry road). Going downhill, $s$ is negative and the car needs longer.

    **The crash is worse.** A review of 20 studies
    ([Hussain et al. 2019](https://pubmed.ncbi.nlm.nih.gov/31176144/)) found that each extra 1 km/h raises the odds that a
    pedestrian dies by 11%, with a 50% risk at 59 km/h.
    """)


@app.cell
def _(BLUE, GREY, RED, go, np, tidy):
    def stopping_distance(kmh, slope=0.0, reaction=1.5, friction=0.7):
        v = kmh / 3.6
        return v * reaction + v**2 / (2 * 9.81 * (friction + slope))

    def death_risk(kmh):
        """Logistic curve through the published figures: odds x1.11 per km/h, 50% at 59 km/h."""
        return 1 / (1 + np.exp(-np.log(1.11) * (kmh - 59)))

    speeds_shown = np.arange(10, 81)
    risk_chart = go.Figure(go.Scatter(x=speeds_shown, y=death_risk(speeds_shown), mode="lines", line=dict(color=GREY, width=3)))
    for _speed, _color in ((20, BLUE), (30, BLUE), (50, RED)):
        risk_chart.add_scatter(
            x=[_speed], y=[death_risk(_speed)], mode="markers+text", marker=dict(size=11, color=_color),
            text=f"{_speed} km/h: {death_risk(_speed):.0%}", textposition="top left" if _speed == 50 else "top center",
        )
    risk_chart.update_yaxes(tickformat=".0%", showgrid=True, gridcolor="#E5E7EB")
    risk_chart.update_xaxes(title="Speed at the moment of impact (km/h)")
    tidy(
        risk_chart,
        f"A pedestrian hit at 50 km/h is about {death_risk(50) / death_risk(30):.0f} times as likely to die as at 30",
        "Risk of death for a pedestrian hit by a car",
        "curve rebuilt from the odds ratio in Hussain et al. 2019",
    )
    return (stopping_distance,)


@app.cell
def _(mo, np, pd, stopping_distance):
    def impact_speed(kmh, gap, slope=0.0, reaction=1.5, friction=0.7):
        """Speed left when the car reaches someone `gap` metres ahead."""
        braking_room = max(gap - kmh / 3.6 * reaction, 0)
        return np.sqrt(max((kmh / 3.6) ** 2 - 2 * 9.81 * (friction + slope) * braking_room, 0)) * 3.6

    slopes_shown = {"Flat": 0, "5% downhill": -0.05, "10% downhill": -0.10}
    stop_table = pd.DataFrame(
        {f"{v} km/h": [f"{stopping_distance(v, s):.1f} m" for s in slopes_shown.values()] for v in (20, 30, 50)}, index=list(slopes_shown)
    )
    hit_table = pd.DataFrame(
        {f"{v} km/h": [f"{impact_speed(v, 15, s):.0f} km/h" for s in slopes_shown.values()] for v in (20, 30, 50)}, index=list(slopes_shown)
    )
    mo.vstack([
        mo.md("**Metres needed to stop**"), stop_table,
        mo.md("**A child steps out 15 m ahead. How fast is the car when it reaches them?** (0 = it stopped in time)"), hit_table,
        mo.md("""
    At 50 km/h the driver travels 21 m before even touching the brake, so the child is hit at full speed.
    At 30 km/h the car has already lost almost a third of its speed. At 20 km/h there is no crash, even on a steep street.
    """),
    ])


@app.cell(hide_code=True)
def _(mo):
    mo.md(r"""
    ## 5. Measure danger along the routes

    Now we combine **who is there** with **what is passing them**. For each street segment:

    $$\text{danger} = \text{people} \times \text{metres} \times \underbrace{\sqrt{\text{traffic}}}_{\text{how many cars}} \times \underbrace{e^{\,0.08\,(v-30)}}_{\text{how fast}}$$

    - **0.08 per km/h** is the published slope for fatal crashes (Elvik and colleagues, 2019). Going from 30 to 44 km/h triples the danger.
    - **The square root** is there because crashes grow more slowly than traffic. A
      [meta-analysis](https://swov.nl/en/publicatie/safety-numbers-systematic-review-and-meta-analysis-evidence-0) found an exponent of about 0.5.
    - **Traffic:** the city [counted cars](https://www.mun-setubal.pt/wp-content/uploads/2018/11/durb-dipu-gamot-50-18-anexo-ii.pdf)
      at seven junctions in 2016. A typical arm carried about 1,650 vehicles in the evening peak hour. Nobody counted small streets,
      so we **assume** main streets carry 10 times as much.

    One unit of danger is one person walking one metre on a quiet 30 km/h street.
    The unit is only useful for **comparing** streets and scenarios. It does not predict a number of crashes.
    """)


@app.cell
def _(np):
    SPEED_EFFECT = 0.08
    TRAFFIC_RATIO = 10  # assumed: cars on a main street / cars on a small street

    def danger_per_metre(edges, speed, speed_effect=SPEED_EFFECT, traffic_ratio=TRAFFIC_RATIO):
        """How dangerous one metre is, compared with a small 30 km/h street."""
        traffic = np.where(edges.main, traffic_ratio, 1)
        speed = np.minimum(speed, 60)  # the published curve comes mostly from lower speeds, so do not stretch it
        return np.where(speed > 0, np.sqrt(traffic) * np.exp(speed_effect * (speed - 30)), 0.0)

    def danger_by_school(flow, edges, weight):
        return flow @ (edges["length"].values * weight)

    return SPEED_EFFECT, TRAFFIC_RATIO, danger_by_school, danger_per_metre


@app.cell
def _(actual_speed, bike_edges, danger_per_metre, minor_speed, walk_edges):
    walk_speed_now = actual_speed(walk_edges, minor_speed.value)
    bike_speed_now = actual_speed(bike_edges, minor_speed.value)
    walk_weight_now = danger_per_metre(walk_edges, walk_speed_now)
    bike_weight_now = danger_per_metre(bike_edges, bike_speed_now)
    return bike_speed_now, bike_weight_now, walk_speed_now, walk_weight_now


@app.cell
def _(SPEED_EFFECT, TRAFFIC_RATIO, gap_below_limit, minor_speed, mo, np):
    main_vs_small = np.sqrt(TRAFFIC_RATIO) * np.exp(SPEED_EFFECT * (50 - gap_below_limit - minor_speed.value))
    mo.md(f"""
    **What does that formula say?** With our values, one metre beside a 50 km/h main street of usual width counts as much as **{main_vs_small:.0f} metres** beside a small street.
    About {np.sqrt(TRAFFIC_RATIO):.1f}x comes from having more cars and {np.exp(SPEED_EFFECT * (50 - gap_below_limit - minor_speed.value)):.1f}x from higher speed.
    """)


@app.cell
def _(
    bike_edges,
    bike_flow,
    bike_speed_now,
    bike_weight_now,
    np,
    pd,
    walk_edges,
    walk_flow,
    walk_speed_now,
    walk_weight_now,
):
    def is_two_way(edges):
        """True where the opposite direction also exists in the table."""
        return pd.MultiIndex.from_arrays([edges.i, edges.j]).isin(pd.MultiIndex.from_arrays([edges.j, edges.i]))

    def street_km(edges):
        """Length in km, without counting a two-way street twice."""
        return edges["length"] / 1000 / np.where(is_two_way(edges), 2, 1)

    def danger_by_street(edges, flow, weight, speed):
        users = flow.sum(axis=0).A1
        table = edges.assign(danger=users * edges["length"] * weight, speed=speed)
        table = table[(table.danger > 0)]
        out = table.groupby("street").agg(danger=("danger", "sum"), speed=("speed", "mean"), limit=("limit", "median"), main=("main", "max"))
        out["share"] = out.danger / table.danger.sum()
        return out.sort_values("danger", ascending=False)

    walk_streets = danger_by_street(walk_edges, walk_flow, walk_weight_now, walk_speed_now)
    bike_streets = danger_by_street(bike_edges, bike_flow, bike_weight_now, bike_speed_now)
    return bike_streets, is_two_way, street_km, walk_streets


@app.cell
def _(BLUE, bars, go, tidy, walk_streets):
    def plot_walk_streets():
        top = walk_streets.head(12).iloc[::-1]
        fig = go.Figure(bars(top.index, top.share, BLUE, [f"{v:.1%}" for v in top.share]))
        fig.update_xaxes(visible=False, range=[0, top.share.max() * 1.2])
        return tidy(
            fig,
            f"Twelve streets hold {top.share.sum():.0%} of the danger on walking routes",
            "Share of all danger on 5-minute walking routes to school, by street",
            "own model on OpenStreetMap, population and speed estimates",
            height=480,
        )

    plot_walk_streets()


@app.cell
def _(ORANGE, bars, bike_streets, go, tidy):
    def plot_bike_streets():
        top = bike_streets.head(12).iloc[::-1]
        fig = go.Figure(bars(top.index, top.share, ORANGE, [f"{v:.1%}" for v in top.share]))
        fig.update_xaxes(visible=False, range=[0, top.share.max() * 1.2])
        return tidy(
            fig,
            f"Twelve streets hold {top.share.sum():.0%} of the danger on cycling routes",
            "Share of all danger on 15-minute cycling routes to school, by street",
            "own model on OpenStreetMap, population and speed estimates",
            height=480,
        )

    plot_bike_streets()


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Look at one school

    Pick a school. **Blue** is the walking network and **orange** the calm part of the cycling network.
    **Red** marks cycling routes where cars are too fast to share with: above 30 km/h on main streets, or above 35 km/h on small ones.
    Black lines have no cars at all.
    """)


@app.cell
def _(mo, reach, schools):
    busiest_school = schools.label[reach.walk.idxmax()]
    school_picker = mo.ui.dropdown({label: i for i, label in schools.label.items()}, value=busiest_school, label="School")
    school_picker
    return (school_picker,)


@app.cell
def _(
    bike_edges,
    bike_flow,
    bike_speed_now,
    is_calm,
    mo,
    np,
    school_picker,
    schools,
    walk_edges,
    walk_flow,
):
    def map_school(school):
        bike_users, walk_users = bike_flow[school].toarray().ravel(), walk_flow[school].toarray().ravel()

        # Keep routes used by at least 30 residents, or the map gets too heavy for the browser
        used = bike_users >= 30
        kind = np.select([bike_speed_now == 0, is_calm(bike_speed_now)], ["No cars", "Calm street"], "Too fast to share")
        bike = bike_edges.loc[used, ["geometry"]].assign(kind=kind[used])
        bike["geometry"] = bike.simplify(5)

        layers = None
        for name, color in {"No cars": "black", "Calm street": "orange", "Too fast to share": "red"}.items():
            if (bike.kind == name).any():
                layer = bike[bike.kind == name].dissolve("kind").reset_index()
                layers = layer.explore(m=layers, color=color, style_kwds={"weight": 3})
        walk = walk_edges.loc[walk_users > 0, ["geometry"]].dissolve()
        layers = walk.explore(m=layers, color="blue", style_kwds={"weight": 6, "opacity": 0.6})
        schools.loc[[school], ["name", "geometry"]].explore(m=layers, color="black", marker_kwds={"radius": 8})

        distance = bike_users * bike_edges["length"]
        share = distance[kind == "Too fast to share"].sum() / max(distance.sum(), 1)
        return mo.vstack([mo.md(f"**{share:.0%}** of the cycling distance to this school is on streets too fast to share."), layers])

    map_school(school_picker.value)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ## 6. Missing crossings and missing bike links

    ### Crossings

    The GSDG asks for a level crossing every **80 to 100 m** in towns, and warns against gaps over **200 m**. Where cars exceed 30 km/h
    or there is more than one lane each way, it says crossings should be signalised, raised or traffic-calmed.

    We look for places where walking routes **cross a main street**, then measure the distance to the nearest mapped crossing.
    """)


@app.cell
def _(
    cKDTree,
    crossings,
    gpd,
    metric_crs,
    np,
    pd,
    walk_edges,
    walk_flow,
    walk_nodes,
    walk_speed_now,
):
    def find_crossing_points():
        on_street = walk_edges.main & ~walk_edges.is_path
        fast = (on_street & (walk_speed_now > 33)).values
        side = (~on_street).values
        i, j = walk_edges.i.values, walk_edges.j.values
        on_fast = np.zeros(len(walk_nodes), bool)
        on_fast[i[fast]] = on_fast[j[fast]] = True

        # A crossing point: people arrive by a side street or path, and leave by another one
        people = np.zeros(len(walk_nodes))
        for school in range(walk_flow.shape[0]):
            segments, users = walk_flow[school].indices, walk_flow[school].data
            keep = side[segments]
            arrive = np.bincount(j[segments[keep]], weights=users[keep], minlength=len(walk_nodes))
            leaves = np.zeros(len(walk_nodes), bool)
            leaves[i[segments[keep]]] = True
            people += np.where(on_fast & leaves, arrive, 0)

        nodes = np.flatnonzero(people)
        street_at = walk_edges[fast].drop_duplicates("i").set_index("i").street
        points = gpd.GeoDataFrame(
            {"street": pd.Series(nodes).map(street_at).fillna("(unnamed)"), "people": people[nodes].round()},
            geometry=gpd.points_from_xy(walk_nodes.x.iloc[nodes], walk_nodes.y.iloc[nodes]), crs=metric_crs,
        )

        def metres_to(targets):
            tree = cKDTree(np.c_[targets.geometry.x, targets.geometry.y])
            return tree.query(np.c_[points.geometry.x, points.geometry.y])[0].round()

        points["metres_to_crossing"] = metres_to(crossings)
        points["metres_to_signal"] = metres_to(crossings[crossings.signals])
        points["type"] = np.select(
            [points.metres_to_signal <= 30, points.metres_to_crossing <= 30], ["Traffic lights", "Marked only"], "No crossing within 30 m"
        )
        return points

    crossing_points = find_crossing_points()
    crossing_share = crossing_points.groupby("type").people.sum() / crossing_points.people.sum()
    return crossing_points, crossing_share


@app.cell
def _(crossing_points, crossing_share, mo):
    missing_crossings = crossing_points[crossing_points.metres_to_crossing > 30].sort_values("people", ascending=False)
    mo.vstack([
        mo.md(f"""
    Walking routes cross a main street at **{len(crossing_points)}** places. Weighted by the people using them:

    - **{crossing_share.get('Traffic lights', 0):.0%}** have traffic lights
    - **{crossing_share.get('Marked only', 0):.0%}** have a marked crossing but no lights
    - **{crossing_share.get('No crossing within 30 m', 0):.0%}** have no mapped crossing within 30 m

    So the main problem is **not missing paint**. It is painted crossings on streets where cars still drive at about 44 km/h.
    That points to raised crossings and refuge islands on the existing ones. The places with none at all:
    """),
        missing_crossings[["street", "people", "metres_to_crossing"]].head(10).reset_index(drop=True),
    ])


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Bike links

    The GSDG says cyclists should only mix with cars at **30 km/h or less**. A route is only as calm as its worst street:
    one fast avenue is enough to keep a child off a bike.

    So we ask a strict question. How many residents within a 15-minute ride can reach the school, and get home again, using **only** calm streets and
    car-free paths?

    What counts as calm depends on the street:

    - **Small streets:** cars at up to 35 km/h. That is a little above the GSDG value, because our speeds are estimates.
    - **Main streets:** cars at 30 km/h or less. They carry far more traffic, so we allow no extra. A 40 km/h avenue is **not** calm.
    - **Any street** with a separate bike track mapped, and any path without cars.
    """)


@app.cell
def _(bike_edges, np):
    CALM_SMALL_KMH = 35
    CALM_MAIN_KMH = 31  # 30, plus 1 so that a street redesigned for 30 is not rejected over a rounding difference
    calm_limit = np.where(bike_edges.main, CALM_MAIN_KMH, CALM_SMALL_KMH)

    cycle_tags = [c for c in ("cycleway", "cycleway:both", "cycleway:left", "cycleway:right") if c in bike_edges]
    has_track = bike_edges[cycle_tags].astype(str).apply(lambda s: s.str.contains("track|separate")).any(axis=1).values

    def is_calm(speed, track=None):
        return (np.asarray(speed) <= calm_limit) | has_track | (False if track is None else track)

    return (is_calm,)


@app.cell
def _(
    BIKE_LIMIT,
    bike_edges,
    bike_minutes,
    bike_nodes,
    bike_people,
    bike_speed_now,
    bike_times,
    is_calm,
    longest_times,
    residents,
    school_bike,
):
    bike_time = bike_minutes(bike_edges)
    bike_reach_now = residents(bike_times, bike_people)

    def calm_by_school(speed, track=None):
        """Residents who can ride to each school and back on calm streets only, at most 15 minutes each way."""
        calm = is_calm(speed, track)
        return residents(longest_times(bike_edges, len(bike_nodes), bike_time, school_bike, BIKE_LIMIT, allowed=calm), bike_people)

    def calm_access(speed, track=None):
        return calm_by_school(speed, track).sum() / bike_reach_now.sum()

    calm_now = calm_access(bike_speed_now)
    return bike_reach_now, bike_time, calm_access, calm_by_school, calm_now


@app.cell
def _(
    bike_edges,
    bike_flow,
    bike_nodes,
    bike_speed_now,
    is_calm,
    np,
    street_km,
):
    # Rank whole streets, not loose segments: nobody builds 40 m of bike track
    bike_users = bike_flow.sum(axis=0).A1

    def fast_school_segments():
        """Fast main street segments on school routes. A track serves both directions, so we include both."""
        used = (bike_edges.main & ~is_calm(bike_speed_now) & (bike_users > 0)).values
        ends = np.minimum(bike_edges.i, bike_edges.j) * len(bike_nodes) + np.maximum(bike_edges.i, bike_edges.j)
        return bike_edges.main.values & np.isin(ends, ends[used])

    needs_track = fast_school_segments()

    def rank_track_streets():
        fast = bike_edges.assign(users=bike_users, km=street_km(bike_edges))[needs_track]
        fast["person_m"] = fast.users * fast["length"]
        streets = fast.groupby("street").agg(km=("km", "sum"), person_m=("person_m", "sum"))
        streets["people_per_metre"] = streets.person_m / (streets.km * 1000)
        streets = streets[streets.km > 0.2].sort_values("people_per_metre", ascending=False)
        return streets.assign(total_km=streets.km.cumsum())

    track_ranking = rank_track_streets()

    def track_segments(km):
        """Segments that get a protected track when we build the busiest streets first, up to `km`."""
        chosen = bike_edges.street.isin(track_ranking.index[track_ranking.total_km <= km]).values & needs_track
        # Unnamed links and roundabouts that touch a chosen street are built with it
        touched = np.unique(np.r_[bike_edges.i[chosen], bike_edges.j[chosen]])
        links = (bike_edges.main & bike_edges.street.isna() & (bike_edges["length"] < 150)).values
        return chosen | (links & (bike_edges.i.isin(touched) | bike_edges.j.isin(touched)).values)

    return needs_track, track_ranking, track_segments


@app.cell
def _(ORANGE, bike_speed_now, calm_access, calm_now, go, tidy, track_segments):
    def plot_track_gain():
        km = [0, 5, 10, 20, 30, 40]
        access = [calm_access(bike_speed_now, track_segments(k)) for k in km]
        fig = go.Figure(
            go.Scatter(
                x=km, y=access, mode="lines+markers+text", line=dict(color=ORANGE, width=2), marker=dict(size=9),
                text=[f"{a:.0%}" for a in access], textposition="top center", cliponaxis=False,
                hovertemplate="%{x} km of track: %{y:.0%}<extra></extra>",
            )
        )
        fig.update_yaxes(tickformat=".0%", showgrid=True, gridcolor="#E5E7EB", range=[0, max(access) * 1.2])
        fig.update_xaxes(title="Kilometres of protected bike track, busiest school routes first")
        return tidy(
            fig,
            f"Today only {calm_now:.0%} of residents in cycling range have a calm route to school",
            "Residents within 15 minutes who can ride there and back using only calm streets, paths and tracks",
            "own model on OpenStreetMap, population and speed estimates",
        )

    plot_track_gain()


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ## 7. Scenarios

    ### First, how much does speed really fall?

    Changing the sign is not the same as changing the speed. The evidence is clear, and it is the most important lesson here:

    | What the city does | What happens to typical speed | Evidence |
    |---|---|---|
    | **Signs only** | about **1 km/h** slower | [UK, 12 areas](https://assets.publishing.service.gov.uk/media/5bf2bab940f0b6078acc6f4d/20mph-headline-report.pdf): 0.7 to 0.9 mph |
    | **Street redesign** (humps, narrow lanes, raised crossings) | about **14 km/h** slower, down to the new limit | UK 20 mph zones: about 9 mph (Webster and Layfield, 2003) |

    London's redesigned zones cut casualties by [42%](https://pubmed.ncbi.nlm.nih.gov/20007666/), with no increase on
    neighbouring streets.

    Milan shows the same thing: after matching similar streets, those with a 30 km/h limit were only about
    [2 km/h slower](https://arxiv.org/html/2507.04434) than those with 50.

    **Width fits in here too.** A sign does not make a wide street narrower. A redesign does, with narrower lanes, bike tracks and wider sidewalks.
    So in our model a redesign also removes the extra speed that comes from width. Signs leave it in place.

    Changes apply inside the **blue zones**: every street within a 5-minute walk of a school.
    """)


@app.cell
def _(gpd, metric_crs, np, walk_edges, walk_times):
    def draw_blue_zone():
        reached = np.isfinite(walk_times)
        used = (reached[:, walk_edges.i.values] & reached[:, walk_edges.j.values]).any(axis=0)
        return walk_edges[used].buffer(25).union_all()

    blue_zone = draw_blue_zone()

    def inside_zone(edges):
        middle = gpd.GeoSeries(edges.geometry.interpolate(0.5, normalized=True), crs=metric_crs)
        inside = np.zeros(len(edges), bool)
        inside[middle.sindex.query(blue_zone, predicate="contains")] = True
        return inside

    return blue_zone, inside_zone


@app.cell
def _(bike_edges, car_edges, inside_zone, walk_edges):
    walk_zone, bike_zone, car_zone = inside_zone(walk_edges), inside_zone(bike_edges), inside_zone(car_edges)
    return bike_zone, car_zone, walk_zone


@app.cell
def _(np, width_bonus, width_effect):
    SIGNS_EFFECT, REDESIGN_EFFECT = 1.2, 14  # km/h, from the studies above

    def new_speed(edges, speed, zone, small=None, main=None, redesign=True, per_10m=width_effect.value):
        """Car speed after setting a new limit on small and/or main streets inside the zone."""
        result = np.array(speed, float)
        extra_from_width = np.maximum(width_bonus(edges, per_10m), 0)  # a redesign narrows wide streets
        for target, streets in ((small, edges.small.values), (main, edges.main.values & (edges.road != "motorway").values)):
            if target is None:
                continue
            change = zone & streets & (result > target)
            slower = result - REDESIGN_EFFECT - extra_from_width if redesign else result - SIGNS_EFFECT
            result = np.where(change, np.maximum(slower, target), result)
        return result

    return (new_speed,)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### What does it cost drivers?

    To be fair to a plan, count its costs as well. We take 300 random residents and work out how long each needs to drive to
    300 others, before and after. Traffic jams are not included.
    """)


@app.cell
def _(
    actual_speed,
    car_edges,
    car_nodes,
    minor_speed,
    nearest_node,
    np,
    population,
    quickest_times,
):
    car_speed_now = actual_speed(car_edges, minor_speed.value)
    trip_ends = nearest_node(car_nodes, population.sample(600, weights="people", random_state=1))
    trip_from, trip_to = trip_ends[:300], np.unique(trip_ends[300:])

    def drive_times(speed, allowed=None):
        minutes = car_edges["length"] / 1000 / speed * 60
        return quickest_times(car_edges, len(car_nodes), minutes, trip_to, np.inf, allowed=allowed)[0][:, trip_from]

    drive_now = drive_times(car_speed_now)

    def extra_drive_minutes(speed, allowed=None):
        after = drive_times(speed, allowed)
        both = np.isfinite(drive_now) & np.isfinite(after)  # skips homes inside a closed street
        return (after[both] - drive_now[both]).mean()

    typical_drive = drive_now[np.isfinite(drive_now)].mean()
    return car_speed_now, extra_drive_minutes, typical_drive


@app.cell
def _(bike_edges, car_edges, closure_m, gpd, np, schools, walk_edges):
    def school_street(edges, metres):
        """Small streets close to a school: candidates for closing to cars at school times."""
        middle = gpd.GeoSeries(edges.geometry.interpolate(0.5, normalized=True), crs=edges.crs)
        near = np.zeros(len(edges), bool)
        near[middle.sindex.query(schools.buffer(metres).union_all(), predicate="contains")] = True
        return near & edges.small.values

    walk_closed, bike_closed, car_closed = (school_street(e, closure_m.value) for e in (walk_edges, bike_edges, car_edges))
    return bike_closed, car_closed, walk_closed


@app.cell
def _(
    bike_closed,
    bike_edges,
    bike_flow,
    bike_speed_now,
    bike_weight_now,
    bike_zone,
    calm_access,
    car_closed,
    car_edges,
    car_speed_now,
    car_zone,
    closure_m,
    danger_by_school,
    danger_per_metre,
    extra_drive_minutes,
    new_speed,
    np,
    pd,
    track_km,
    track_segments,
    walk_closed,
    walk_edges,
    walk_flow,
    walk_speed_now,
    walk_weight_now,
    walk_zone,
):
    def run_scenario(small=None, main=None, redesign=True, close=False, tracks=0):
        limits = dict(small=small, main=main, redesign=redesign)
        walk_speed = new_speed(walk_edges, walk_speed_now, walk_zone, **limits)
        ride_speed = new_speed(bike_edges, bike_speed_now, bike_zone, **limits)
        drive_speed = new_speed(car_edges, car_speed_now, car_zone, **limits)
        if close:  # no moving cars at school times
            walk_speed, ride_speed = np.where(walk_closed, 0, walk_speed), np.where(bike_closed, 0, ride_speed)
        walk_weight, ride_weight = danger_per_metre(walk_edges, walk_speed), danger_per_metre(bike_edges, ride_speed)
        track = track_segments(tracks)
        # A track protects between junctions, not at them. Assumed: as safe as a quiet 30 km/h street.
        ride_weight = np.where(track, np.minimum(ride_weight, 1), ride_weight)
        return {
            "walk": danger_by_school(walk_flow, walk_edges, walk_weight),
            "bike": danger_by_school(bike_flow, bike_edges, ride_weight),
            "calm": calm_access(ride_speed, track),
            "drive": extra_drive_minutes(drive_speed, allowed=~car_closed if close else None),
        }

    danger_now = {
        "walk": danger_by_school(walk_flow, walk_edges, walk_weight_now),
        "bike": danger_by_school(bike_flow, bike_edges, bike_weight_now),
    }
    scenario_runs = {
        "A. 30 km/h signs, small streets": run_scenario(small=30, redesign=False),
        "B. 30 km/h signs, all streets": run_scenario(small=30, main=30, redesign=False),
        "C. 30 km/h redesign, small streets": run_scenario(small=30),
        "D. 30 km/h redesign, all streets": run_scenario(small=30, main=30),
        "E. 20 on small, 30 on main, redesign": run_scenario(small=20, main=30),
        f"F. E + school streets closed ({closure_m.value} m)": run_scenario(small=20, main=30, close=True),
        f"G. F + {track_km.value} km of bike track": run_scenario(small=20, main=30, close=True, tracks=track_km.value),
    }
    scenarios = pd.DataFrame({
        name: {
            "walk": run["walk"].sum() / danger_now["walk"].sum() - 1,
            "bike": run["bike"].sum() / danger_now["bike"].sum() - 1,
            "calm": run["calm"],
            "drive": run["drive"],
        }
        for name, run in scenario_runs.items()
    }).T
    return danger_now, scenario_runs, scenarios


@app.cell
def _(BLUE, ORANGE, bars, make_subplots, scenarios, tidy):
    def plot_scenarios():
        rows = scenarios.iloc[::-1]
        fig = make_subplots(cols=2, shared_yaxes=True, subplot_titles=("Walking routes", "Cycling routes"), horizontal_spacing=0.06)
        for col, (mode, color) in enumerate((("walk", BLUE), ("bike", ORANGE)), start=1):
            fig.add_trace(bars(rows.index, -rows[mode], color, [f"−{-v:.0%}" for v in rows[mode]]), row=1, col=col)
        fig.update_xaxes(visible=False, range=[0, 1.15])
        tidy(
            fig,
            "Signs barely change the danger. Redesigning main streets does",
            "Reduction in danger on routes to school, compared with today",
            "own model, speed effects from UK studies. Use it to compare scenarios, not to forecast crashes",
            height=480,
        )
        return fig.update_layout(margin=dict(t=120))

    plot_scenarios()


@app.cell
def _(calm_now, mo, scenarios, typical_drive):
    scenario_table = scenarios.copy()
    scenario_table["walk"] = scenario_table.walk.map("{:+.0%}".format)
    scenario_table["bike"] = scenario_table.bike.map("{:+.0%}".format)
    scenario_table["calm"] = scenario_table.calm.map("{:.0%}".format)
    scenario_table["drive"] = scenario_table.drive.map("{:+.1f} min".format)
    scenario_table.columns = ["walking danger", "cycling danger", f"calm route by bike (now {calm_now:.0%})", f"average drive (now {typical_drive:.0f} min)"]
    mo.vstack([
        scenario_table,
        mo.md("""
    **How to read this**

    - **A and B: signs alone** do little. They are still worth having, because the limit is what makes a redesign legal and enforceable.
    - **C against D** is the key comparison. Small streets are already fairly slow, so most of the gain comes from including the **main streets** near schools.
      This is the opposite of common practice, where main roads are left out of 30 zones.
    - **E: 20 km/h** makes sense on small streets where children walk in the road. The law already allows it in *zonas de coexistência*.
    - **The drive column** is the price. Compare it with the length of a normal trip.
    """),
    ])


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Would this conclusion survive if we are wrong?

    "Start with the main streets" is our most important claim, and it depends on guesses. So we attack it. We draw 300 sets of assumptions and ask, each time:
    does redesigning **only main streets** for 30 beat redesigning **only small streets** for 30, or even for 20?
    """)


@app.cell
def _(
    actual_speed,
    danger_per_metre,
    new_speed,
    np,
    pd,
    walk_edges,
    walk_flow,
    walk_zone,
    width_effect,
):
    def random_assumptions(rng):
        """One plausible set of values for everything we had to guess."""
        speeds = dict(small_street_speed=rng.uniform(25, 40), gap=rng.uniform(2, 9), per_10m=rng.uniform(0, 6))
        weights = dict(speed_effect=rng.uniform(0.04, 0.10), traffic_ratio=np.exp(rng.uniform(np.log(3), np.log(30))))
        return speeds, weights

    used_on_foot = np.flatnonzero(walk_flow.sum(axis=0).A1)
    foot_edges = walk_edges.iloc[used_on_foot]

    def danger_cut(speeds, weights, **limits):
        users_m = walk_flow.sum(axis=0).A1[used_on_foot] * foot_edges["length"].values
        before = actual_speed(foot_edges, **speeds)
        after = new_speed(foot_edges, before, walk_zone[used_on_foot], per_10m=speeds.get("per_10m", width_effect.value), **limits)
        return 1 - (users_m @ danger_per_metre(foot_edges, after, **weights)) / (users_m @ danger_per_metre(foot_edges, before, **weights))

    def stress_test(n=300):
        rng = np.random.default_rng(0)
        options = {"main_30": dict(main=30), "small_30": dict(small=30), "small_20": dict(small=20)}
        return pd.DataFrame([{k: danger_cut(*guess, **v) for k, v in options.items()} for guess in (random_assumptions(rng) for _ in range(n))])

    stress = stress_test()
    main_wins = {"30": (stress.main_30 > stress.small_30).mean(), "20": (stress.main_30 > stress.small_20).mean()}

    # The assumptions that hurt our claim the most, one by one and then together
    worst_cases = {
        "Best guess": ({"small_street_speed": 32}, {}),
        "Small streets as fast as main streets": ({"small_street_speed": 60}, {}),
        "Main streets only 3 times as busy": ({"small_street_speed": 32}, {"traffic_ratio": 3}),
        "Both at once": ({"small_street_speed": 60}, {"traffic_ratio": 3}),
    }
    worst_table = pd.DataFrame({
        name: {
            "danger cut: 30 on main streets": f"{danger_cut(*guess, main=30):.0%}",
            "danger cut: 30 on small streets": f"{danger_cut(*guess, small=30):.0%}",
        }
        for name, guess in worst_cases.items()
    }).T
    return foot_edges, main_wins, random_assumptions, used_on_foot, worst_table


@app.cell
def _(main_wins, mo, worst_table):
    mo.vstack([
    mo.md(f"""
    - Main streets at 30 beat small streets at 30 in **{main_wins['30']:.0%}** of the trials.
    - They beat small streets at **20** in **{main_wins['20']:.0%}** of the trials.

    Random trials can miss the unlucky corner, so we also pick the worst values on purpose:
    """),
        worst_table,
        mo.md("""
    Look at the last row. If small streets are fast **and** nearly as busy as main streets, the order flips. That tells you what to measure
    before spending money: **speed and traffic on a few small streets**.
    """),
    ])


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Close some streets: where would the cars go?

    A **school street** closes to cars for about half an hour at the start and end of the school day. Residents, bikes and emergency vehicles still pass.

    For each group of closed streets we find the **gates**: the junctions where it meets the open network. Then we compare the quickest drive between
    every pair of gates, before and after. If the trip gets longer, those drivers used to cut through and now need a detour.
    """)


@app.cell
def _(
    car_closed,
    car_edges,
    car_nodes,
    car_speed_now,
    connected_components,
    csr_matrix,
    nearest_node,
    np,
    nx,
    population,
    quickest_times,
    segment_lookup,
    street_km,
):
    def closure_detours():
        minutes = (car_edges["length"] / 1000 / car_speed_now * 60).values
        closed_ends = np.unique(car_edges.loc[car_closed, ["i", "j"]])
        open_ends = np.unique(car_edges.loc[~car_closed, ["i", "j"]])
        gates = np.intersect1d(closed_ends, open_ends)

        # Which gates belong to the same group of closed streets?
        closed_network = nx.Graph(list(zip(car_edges.i[car_closed], car_edges.j[car_closed])))
        group = {node: g for g, nodes in enumerate(nx.connected_components(closed_network)) for node in nodes}
        same = np.array([[group[a] == group[b] and a != b for b in gates] for a in gates])  # rows = destination

        before = quickest_times(car_edges, len(car_nodes), minutes, gates, 60)[0][:, gates]
        after, next_node, table = quickest_times(car_edges, len(car_nodes), minutes, gates, 60, allowed=~car_closed)
        cut_through = same & np.isfinite(before) & (after[:, gates] > before + 0.01)
        rerouted = cut_through & np.isfinite(after[:, gates])
        extra = (after[:, gates] - before)[rerouted]

        # Follow each detour and count how often every street is used
        segment, used = segment_lookup(table), np.zeros(len(car_edges))
        for to, start in zip(*np.nonzero(rerouted)):
            node = gates[start]
            while next_node[to][node] >= 0:
                used[segment[(node, next_node[to][node])]] += 1
                node = next_node[to][node]

        metres = used * car_edges["length"]

        # Homes that can no longer drive to and from the rest of the city without passing a closed street
        def connected(keep):
            network = csr_matrix((np.ones(keep.sum()), (car_edges.i[keep], car_edges.j[keep])), shape=(len(car_nodes), len(car_nodes)))
            part = connected_components(network, connection="strong")[1]
            return part == np.bincount(part).argmax()

        cut_off = connected(np.ones(len(car_edges), bool)) & ~connected(~car_closed)
        people = np.bincount(nearest_node(car_nodes, population), weights=population.people, minlength=len(car_nodes))
        summary = {
            "km": street_km(car_edges)[car_closed].sum(),
            "median": np.median(extra),
            "p90": np.quantile(extra, 0.9),
            "no_way_round": 1 - rerouted.sum() / cut_through.sum(),
            "on_main": metres[car_edges.main].sum() / metres.sum(),
            "people_cut_off": people[cut_off].sum(),
        }
        small = car_edges.assign(detours=used)[car_edges.small & (used > 0)]
        streets = small.groupby("street").agg(detours=("detours", "max")).nlargest(8, "detours")
        return summary, streets.assign(share=(streets.detours / rerouted.sum()).map("{:.0%}".format))[["share"]]

    closures, detour_streets = closure_detours()
    return closures, detour_streets


@app.cell
def _(closure_m, closures, detour_streets, mo, scenarios):
    closure_gain = scenarios.walk.iloc[4] - scenarios.walk.iloc[5]
    mo.vstack([
        mo.md(f"""
    Closing small streets within **{closure_m.value} m** of every school covers roughly **{closures['km']:.0f} km**.

    - It removes a further **{closure_gain * 100:.0f} percentage points** of walking danger on top of scenario E, at the moment when most children are there.
    - Drivers who used to cut through lose **{closures['median']:.1f} minutes** in the typical case, and {closures['p90']:.1f} minutes in the worst tenth.
    - **{closures['no_way_round']:.0%}** of the cut-through trips have no way round at all, because the closed street is the only access to the streets behind it.
    - In total, about **{closures['people_cut_off']:,.0f} residents** would need a permit to drive home while the closures are on.
    - **{closures['on_main']:.0%}** of the detour distance is on main streets. The rest moves onto **other small streets**, so protect those too.

    These small streets appear in the largest share of detours. Watch them during a trial:
    """),
        detour_streets,
        mo.md("""
    This shows *possible* detours, not how many cars will take them. In real schemes, a
    [review](https://napier.ac.uk/-/media/images/news/school-street-closures/school-streets-closure-traffic-displacement-literature-review-final2.ashx)
    found that total traffic across closed and neighbouring streets **fell** in almost all cases.

    **Why no traffic forecast?** I built one and tested it on the city's 2016 counts. It could be tuned to fit junctions it had seen,
    but on junctions it had not seen it did no better than chance. A model that fails that test should not be used, however good its map looks.
    """),
    ])


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Make streets one-way?

    One-way streets are often proposed as a safety measure. The evidence is mixed, and drivers tend to go **faster** when nobody comes the other way.
    What one-way really gives you is **space**: one lane of about 3 m, enough for a proper sidewalk (the GSDG recommends 2.4 m clear).

    There is also a catch for bikes. A one-way street sends children on a detour, unless bikes may ride both ways (*contraflow*).
    A [22-year London study](https://eprints.whiterose.ac.uk/193728) of 508 streets found that contraflow cycling did **not** raise crash rates.
    """)


@app.cell
def _(
    BIKE_LIMIT,
    bike_edges,
    bike_minutes,
    bike_nodes,
    bike_people,
    bike_reach_now,
    bike_time,
    bike_zone,
    danger_by_school,
    danger_now,
    danger_per_metre,
    is_two_way,
    longest_times,
    np,
    nx,
    pd,
    residents,
    school_bike,
    walk_edges,
    walk_flow,
    walk_speed_now,
    walk_zone,
):
    def test_one_way():
        # Test 1: every small street in the blue zones becomes one-way, and drivers speed up by 3 km/h (assumed)
        faster = np.where(walk_zone & walk_edges.small, walk_speed_now + 3, walk_speed_now)
        danger = danger_by_school(walk_flow, walk_edges, danger_per_metre(walk_edges, faster)).sum()

        # Test 2: bikes must obey the new signs. Dead ends stay two-way. A coin toss per street picks "eastbound"
        # or "westbound". One toss could be lucky, so we average ten.
        dead_ends = {frozenset(pair) for pair in nx.bridges(nx.Graph(list(zip(bike_edges.i, bike_edges.j))))}
        not_dead_end = np.array([frozenset(pair) not in dead_ends for pair in zip(bike_edges.i, bike_edges.j)])
        two_way = is_two_way(bike_edges)
        convert = bike_zone & bike_edges.small.values & two_way & not_dead_end
        x, y = bike_nodes.x.values, bike_nodes.y.values
        east = (x[bike_edges.j] - x[bike_edges.i]) + 0.3 * (y[bike_edges.j] - y[bike_edges.i]) > 0
        rng = np.random.default_rng(3)
        street_code = pd.factorize(bike_edges.street)[0]  # -1 for unnamed streets
        after_toss = []
        for _ in range(10):
            coin = rng.random(street_code.max() + 2) < 0.5
            dropped = convert & (coin[street_code] == east)
            times = longest_times(bike_edges, len(bike_nodes), bike_time, school_bike, BIKE_LIMIT, allowed=~dropped)
            after_toss.append(residents(times, bike_people).sum())

        # Test 3: bikes may ride both ways on small streets in the blue zones that are one-way today
        one_way_now = bike_zone & bike_edges.small.values & ~two_way
        back = bike_edges[one_way_now]
        back = back.assign(i=back.j, j=back.i, slope=-back.slope)
        more = pd.concat([bike_edges, back], ignore_index=True)
        contraflow = longest_times(more, len(bike_nodes), bike_minutes(more), school_bike, BIKE_LIMIT)

        now = bike_reach_now.sum()
        return {
            "danger": danger / danger_now["walk"].sum() - 1,
            "reach_obey": np.mean(after_toss) / now - 1,
            "reach_contraflow": residents(contraflow, bike_people).sum() / now - 1,
            "existing_km": bike_edges["length"][one_way_now].sum() / 1000,
        }

    one_way = test_one_way()
    return (one_way,)


@app.cell
def _(mo, one_way):
    mo.md(f"""
    | Test | Result |
    |---|---|
    | Make all small streets near schools one-way, drivers go 3 km/h faster | Walking danger **{one_way['danger']:+.0%}** |
    | The same, and bikes must obey the new signs (dead ends stay two-way, random directions, average of 10 tries) | Residents in cycling range **{one_way['reach_obey']:+.0%}** |
    | Let bikes ride both ways on small streets near schools that are **already** one-way | Residents in cycling range **{one_way['reach_contraflow']:+.0%}** |

    **Conclusion:** one-way is a way to *buy space*, not a safety measure on its own. Use it only when the freed lane becomes a sidewalk, trees or a
    bike track, and always allow contraflow cycling. The third row is the cheapest action in this notebook: about
    **{one_way['existing_km']:.0f} km** of small streets, opened to bikes with signs and paint. A good planner would pick better directions than our coin toss,
    so read the second row as a warning, not a forecast.
    """)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### Try your own mix
    """)


@app.cell
def _(mo):
    own_small = mo.ui.dropdown({"No change": None, "30 km/h": 30, "20 km/h": 20}, value="20 km/h", label="Small streets")
    own_main = mo.ui.dropdown({"No change": None, "30 km/h": 30, "40 km/h": 40}, value="No change", label="Main streets")
    own_how = mo.ui.radio({"Signs only": False, "Street redesign": True}, value="Street redesign", label="How")
    mo.hstack([own_small, own_main, own_how], justify="start", gap=2)
    return own_how, own_main, own_small


@app.cell
def _(
    bike_edges,
    bike_flow,
    bike_speed_now,
    bike_zone,
    calm_access,
    car_edges,
    car_speed_now,
    car_zone,
    danger_by_school,
    danger_now,
    danger_per_metre,
    extra_drive_minutes,
    mo,
    new_speed,
    own_how,
    own_main,
    own_small,
    walk_edges,
    walk_flow,
    walk_speed_now,
    walk_zone,
):
    own_mix = dict(small=own_small.value, main=own_main.value, redesign=own_how.value)
    own_walk = danger_per_metre(walk_edges, new_speed(walk_edges, walk_speed_now, walk_zone, **own_mix))
    own_ride_speed = new_speed(bike_edges, bike_speed_now, bike_zone, **own_mix)
    own_ride = danger_per_metre(bike_edges, own_ride_speed)

    mo.hstack([
        mo.stat(f"{danger_by_school(walk_flow, walk_edges, own_walk).sum() / danger_now['walk'].sum() - 1:+.0%}", label="Walking danger"),
        mo.stat(f"{danger_by_school(bike_flow, bike_edges, own_ride).sum() / danger_now['bike'].sum() - 1:+.0%}", label="Cycling danger"),
        mo.stat(f"{calm_access(own_ride_speed):.0%}", label="Calm route by bike"),
        mo.stat(f"{extra_drive_minutes(new_speed(car_edges, car_speed_now, car_zone, **own_mix)):+.1f} min", label="Average drive"),
    ])


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ## 8. Which schools first?

    We score each school by its share of all walking danger plus its share of all cycling danger.

    But our inputs include guesses, so a single ranking could be luck. We **repeat the ranking 500 times**, each time drawing new values:
    small street speed from 25 to 40 km/h, main street traffic from 3 to 30 times small streets, speed effect from 0.04 to 0.10, and
    drivers 2 to 9 km/h under the limit, and 0 to 6 km/h extra for each 10 m of width. Schools that stay in the top 10 almost every time are safe choices.
    """)


@app.cell
def _(
    actual_speed,
    bike_edges,
    bike_flow,
    danger_by_school,
    danger_now,
    danger_per_metre,
    foot_edges,
    np,
    pd,
    random_assumptions,
    schools,
    used_on_foot,
    walk_flow,
):
    def school_score(walk, bike):
        return walk / walk.sum() + bike / bike.sum()

    def share_in_top_10(runs=500):
        rng = np.random.default_rng(42)
        used_by_bike = np.flatnonzero(bike_flow.sum(axis=0).A1)
        ride_edges, ride_flow, foot_flow = bike_edges.iloc[used_by_bike], bike_flow[:, used_by_bike], walk_flow[:, used_on_foot]
        count = np.zeros(len(schools))
        for _ in range(runs):
            speeds, weights = random_assumptions(rng)
            on_foot = danger_by_school(foot_flow, foot_edges, danger_per_metre(foot_edges, actual_speed(foot_edges, **speeds), **weights))
            by_bike = danger_by_school(ride_flow, ride_edges, danger_per_metre(ride_edges, actual_speed(ride_edges, **speeds), **weights))
            count[np.argsort(-school_score(on_foot, by_bike))[:10]] += 1
        return count / runs

    priority = pd.DataFrame({
        "school": schools.label, "score": school_score(danger_now["walk"], danger_now["bike"]), "in_top_10": share_in_top_10(),
    }).sort_values("score", ascending=False)
    return (priority,)


@app.cell
def _(BLUE, GREY, bars, go, priority, tidy):
    def plot_priority():
        top = priority.head(15).iloc[::-1]
        colors = [BLUE if v >= 0.9 else GREY for v in top.in_top_10]
        fig = go.Figure(bars(top.school, top.in_top_10, colors, [f"{v:.0%}" for v in top.in_top_10]))
        fig.update_xaxes(visible=False, range=[0, 1.15])
        return tidy(
            fig,
            f"{(priority.in_top_10 >= 0.9).sum()} schools stay in the top 10 under nearly every assumption we tested",
            "How often each school ranks in the top 10 across 500 sets of assumptions. Blue: at least 90%",
            "own model. Order from top: score with our best estimates",
            height=520,
        )

    plot_priority()


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ### From danger to design

    Now the most practical table: **which streets to redesign first**. We rank main streets inside the blue zones by danger per metre, walking and cycling together,
    so a short street with a lot of danger beats a long street with the same total. The treatment follows the GSDG.
    **Hills change the answer.** Speed humps are not advised on slopes above 8%
    ([Washington DC guidance](https://ddot.dc.gov/sites/default/files/dc/sites/ddot/DDOT%20Vertical%20Traffic%20Calming%20Guidelines%5B93%5D.pdf)),
    so steep streets need narrowing instead.
    """)


@app.cell
def _(
    bike_edges,
    bike_flow,
    bike_weight_now,
    bike_zone,
    car_edges,
    car_zone,
    mo,
    pd,
    street_km,
    walk_edges,
    walk_flow,
    walk_weight_now,
    walk_zone,
):
    def treatment(main, steep):
        """A rule of thumb, not a design. An engineer must check every site."""
        if main and steep > 0.08:
            return "30 km/h, lanes narrowed to 3 m, refuge islands, high-grip surface before crossings (too steep for humps)"
        if main:
            return "30 km/h, raised crossings every 80–100 m, lanes narrowed to 3 m, refuge islands at least 1.8 m deep"
        if steep > 0.08:
            return "20 km/h, chicanes or pinch points (too steep for humps), wider sidewalk"
        return "20 km/h shared street, raised entrances, tight corners, no parking within 6–8 m of corners"

    # Space for a complete street, with GSDG sizes: two 2.4 m sidewalks, two 3 m bike tracks (with buffer) and two 3.3 m lanes
    COMPLETE_STREET_M = 2 * 2.4 + 2 * 3 + 2 * 3.3

    def rank_main_streets():
        in_zone = bike_zone & bike_edges.main.values & (bike_edges.road != "motorway").values
        streets = bike_edges[in_zone].assign(km=street_km(bike_edges)[in_zone], steep=bike_edges.slope.abs()[in_zone])
        streets = streets.groupby("street").agg(km=("km", "sum"), steep=("steep", lambda s: s.quantile(0.9)), limit=("limit", "median"), width=("open_width", "median"))
        for mode, edges, flow, weight, zone in (
            ("walk", walk_edges, walk_flow, walk_weight_now, walk_zone), ("bike", bike_edges, bike_flow, bike_weight_now, bike_zone)
        ):
            danger = flow.sum(axis=0).A1 * edges["length"] * weight
            inside = zone & edges.main.values
            streets[mode] = danger[inside].groupby(edges.street[inside]).sum() / danger[inside].sum()
        streets[["walk", "bike"]] = streets[["walk", "bike"]].fillna(0)
        streets = streets[streets.km >= 0.15]
        streets["per_km"] = (streets.walk + streets.bike) / 2 / streets.km
        return streets.sort_values("per_km", ascending=False)

    main_streets = rank_main_streets()
    zone_main_km = street_km(car_edges)[car_zone & car_edges.main.values].sum()
    first_streets = main_streets.head(12)
    near_main = bike_edges[bike_zone & bike_edges.main.values & bike_edges.open_width.notna().values]
    share_with_room = street_km(near_main)[near_main.open_width >= COMPLETE_STREET_M].sum() / street_km(near_main).sum()
    mo.vstack([
        mo.md(f"""
    The blue zones contain about **{zone_main_km:.0f} km** of main streets. These 12 streets are only **{first_streets.km.sum():.0f} km** of that,
    but hold **{first_streets.walk.sum():.0%}** of the walking danger and **{first_streets.bike.sum():.0%}** of the cycling danger on main streets near schools.

    **A wide street is a problem and an opportunity.** The GSDG sizes for two good sidewalks, two protected bike tracks and two traffic lanes add up to
    **{COMPLETE_STREET_M:.0f} m**. On **{share_with_room:.0%}** of the main street length we could measure near schools, the buildings are further apart than that.
    So space is rarely the obstacle. But part of it may be gardens, parking or a park, so check on site.
    """),
        pd.DataFrame({
            "street": first_streets.index,
            "km near schools": first_streets.km.round(1).values,
            "limit km/h": first_streets.limit.astype(int).values,
            "m between buildings": first_streets.width.round().values,
            "steep parts": first_streets.steep.map("{:.0%}".format).values,
            "treatment to study": [treatment(True, s) for s in first_streets.steep],
        }, index=range(1, 13)),
    ])
    return first_streets, treatment, zone_main_km


@app.cell
def _(
    bike_edges,
    bike_zone,
    blue_zone,
    first_streets,
    gpd,
    metric_crs,
    mo,
    priority,
    schools,
):
    def map_plan():
        named = bike_edges[bike_zone & bike_edges.main.values]
        zone = gpd.GeoDataFrame(geometry=[blue_zone], crs=metric_crs)
        zone["geometry"] = zone.simplify(5)
        layers = zone.explore(color="blue", style_kwds={"weight": 0, "fillOpacity": 0.25}, location=[38.532, -8.885], zoom_start=14)
        rest = named[~named.street.isin(first_streets.index)][["geometry"]].dissolve()
        layers = rest.explore(m=layers, color="orange", style_kwds={"weight": 2})
        first = named[named.street.isin(first_streets.index)][["street", "geometry"]].dissolve("street").reset_index()
        layers = first.explore(m=layers, color="red", style_kwds={"weight": 5})
        schools.loc[priority.index[:10], ["name", "geometry"]].explore(m=layers, color="black", marker_kwds={"radius": 7})
        return layers

    mo.vstack([
        mo.md("""
    **The plan on one map.** Red: the 12 main streets to redesign first. Orange: other main streets near schools. Blue: 5-minute walking zones.
    Black dots: the 10 priority schools. Hover for names.
    """),
        map_plan(),
    ])


@app.cell
def _(
    bike_speed_now,
    calm_by_school,
    danger_now,
    mo,
    pd,
    priority,
    reach,
    scenario_runs,
    schools,
    treatment,
    walk_edges,
    walk_flow,
    walk_weight_now,
):
    def plan_for_schools(n=10):
        calm = calm_by_school(bike_speed_now)
        package = list(scenario_runs.values())[-1]
        rows = []
        for school in priority.index[:n]:
            users = walk_flow[school].toarray().ravel()
            danger = pd.Series(users * walk_edges["length"].values * walk_weight_now)
            by_street = danger.groupby(walk_edges.street.values).sum()
            worst = by_street.idxmax()
            on_worst = walk_edges[(walk_edges.street == worst) & (users > 0)]
            steep = on_worst.slope.abs().quantile(0.9)
            rows.append({
                "school": schools.label[school],
                "residents 5 min walk": round(reach.walk[school]),
                "worst street on foot": worst,
                "share of its walking danger": f"{by_street[worst] / danger.sum():.0%}",
                "steep parts": f"{steep:.0%}",
                "treatment to study": treatment(on_worst.main.any(), steep),
                "calm route by bike today": f"{calm[school] / max(reach.bike[school], 1):.0%}",
                "walking danger with everything (G)": f"{package['walk'][school] / danger_now['walk'][school] - 1:+.0%}",
            })
        return pd.DataFrame(rows, index=range(1, n + 1))

    school_plan = plan_for_schools()
    mo.vstack([mo.md("**The same idea, school by school.** Each row shows the one street that adds the most danger on foot."), school_plan])
    return (school_plan,)


@app.cell
def _(bike_edges, bike_streets, mo, needs_track, track_km, track_ranking):
    # Only the parts on school routes: other towns nearby have streets with the same name
    track_width = bike_edges[needs_track].groupby("street").open_width.median()
    tracks_built = track_ranking[track_ranking.total_km <= track_km.value]
    mo.vstack([
        mo.md(f"**Where the {track_km.value} km of protected bike track would go**, busiest school routes first:"),
        tracks_built[["km"]].round(1).join(bike_streets[["limit"]]).join(track_width.round().rename("m between buildings")).rename(columns={"limit": "limit km/h"}),
    ])


@app.cell(hide_code=True)
def _(
    calm_now,
    closures,
    crossing_share,
    danger_now,
    first_streets,
    hill_loss,
    one_way,
    priority,
    scenarios,
    school_plan,
    track_km,
    typical_drive,
    zone_main_km,
):
    headline = f"""
    **The short version**

    - **Main streets near schools matter more than back streets.** Redesigning only small streets for 30 km/h cuts walking danger by {-scenarios.walk.iloc[2]:.0%}.
      Including main streets makes it {-scenarios.walk.iloc[3]:.0%}.
    - **Signs are not enough.** 30 km/h signs on every street near schools cut walking danger by {-scenarios.walk.iloc[1]:.0%}. Redesigned streets cut it by {-scenarios.walk.iloc[3]:.0%},
      and cost drivers about {scenarios.drive.iloc[3]:.1f} minutes on a {typical_drive:.0f}-minute trip.
    - **A few fast avenues block cycling to school.** Only {calm_now:.0%} of residents in range have a calm route today. The same redesign makes it {scenarios.calm.iloc[3]:.0%},
      and {track_km.value} km of bike track makes it {scenarios.calm.iloc[-1]:.0%}.
    - **Hills matter for bikes.** They remove {hill_loss['bike']:.0%} of cycling reach, against {hill_loss['walk']:.0%} for walking.

    These are comparisons from a model, not crash forecasts. Car speeds are estimates, so **measure speeds first**.
    """

    plan_numbers = {
        "covered": danger_now["walk"][priority.index[:10]].sum() / danger_now["walk"].sum(),
        "marked_only": crossing_share.get("Marked only", 0),
        "streets": ", ".join(first_streets.index[:5]),
        "first_km": first_streets.km.sum(),
        "zone_km": zone_main_km,
        "contraflow_km": one_way["existing_km"],
        "permits": closures["people_cut_off"],
        "track_km": track_km.value,
        "schools": "; ".join(school_plan.school.head(3)),
    }
    return headline, plan_numbers


@app.cell(hide_code=True)
def _(mo, plan_numbers):
    mo.md(f"""
    ## 9. The plan

    Cities that do this well start cheap, measure, and then build. The GSDG calls it moving from **pilot** to **interim** to **permanent**.

    ### Step 0. Measure (month 0 to 2)

    - Record car speeds on the priority streets, starting with **{plan_numbers['streets']}**.
      Measure some **small streets** too: if cars there are fast and many, small streets move up the list.
      To know the average speed to within 1 km/h you need about **250 cars** per street: $n = (1.96 \\times 8 / 1)^2$.
    - Ask the police (PSP and GNR) and ANSR for crash locations. The city's own mobility plan recommended mapping every crash.
    - Ask each school how many pupils walk and cycle, and where they feel unsafe.

    ### Step 1. Quick and reversible (month 2 to 6)

    The first 10 schools cover **{plan_numbers['covered']:.0%}** of all walking danger. Start with {plan_numbers['schools']}.

    - Try **school streets** with volunteers and movable barriers. If every school joined, about {plan_numbers['permits']:,.0f} residents would need permits, so start with a few.
    - Remove parking within **6 to 8 m** of corners and crossings, so drivers and children can see each other.
    - Tighten corners and narrow lanes with paint and planters.
    - Open about **{plan_numbers['contraflow_km']:.0f} km** of one-way small streets to contraflow cycling.

    ### Step 2. Slow the main streets (month 6 to 24)

    This is where most of the gain is. Start with the 12 streets on the map (**{plan_numbers['first_km']:.0f} km**), not all {plan_numbers['zone_km']:.0f} km.

    - Set 30 km/h on main streets inside the blue zones, **together with** the redesign.
    - Raise the existing painted crossings. Those without traffic lights serve **{plan_numbers['marked_only']:.0%}** of the people who cross main streets on these routes.
    - Add refuge islands at least 1.8 m deep where there are three or more lanes.
    - On slopes above 8%, use narrowing and refuge islands instead of humps.
    - Agree bus and ambulance routes early. Keep one 3.3 m lane each way on bus streets.

    ### Step 3. Connect the bikes (year 2 to 5)

    - Build the first **{plan_numbers['track_km']} km** of protected track on the busiest school routes.
    - On climbs, put the track on the uphill side first. That is where a child is slowest compared with the cars.

    ### Step 4. Check it worked

    | Measure | Before and after | Good result |
    |---|---|---|
    | Typical speed, and speed of the fastest 15% | same place, same hour | at or below 30 km/h |
    | Cars on neighbouring streets | 2 weeks each | no lasting increase |
    | Children walking and cycling | hands-up survey | rising |
    | Injuries | 3 years each | falling, but numbers per street are too small to judge early |

    Always measure a few similar streets that you **did not** change. Without them, you cannot tell your effect from a general trend.

    ### This fits what the city already wants

    The 2017 [action plan](https://www.mun-setubal.pt/wp-content/uploads/2018/11/durb-dipu-gamot-50-18-anexo-v.pdf) already proposes Zonas 30 around schools and
    20 km/h shared streets in the old centre. But it limits Zonas 30 to streets **below** the main distribution network, with two exceptions on the waterfront.
    The city's own [diagnosis](https://www.mun-setubal.pt/wp-content/uploads/2018/11/durb-dipu-gamot-50-18-anexo-ii.pdf) found that crashes concentrate on the main streets and the EN10.
    Our result points the same way: **the streets left out of the 30 zones are the ones that matter most near schools**.
    That plan is now [being revised](https://noticias.mun-setubal.pt/homepage-noticias/plano-de-mobilidade-sustentavel-e-transportes-de-setubal-em-processo-de-revisao/), which is a good moment to raise it.
    """)


@app.cell(hide_code=True)
def _(mo):
    mo.md("""
    ## What this does not capture

    - **Actual speeds are estimated.** This is the biggest weakness. Move the slider at the top and see which conclusions survive.
    - **Width is measured between buildings, not between kerbs.** It cannot tell a wide roadway from a wide garden, and missing buildings make a street look wider. About one main street metre in ten near schools could not be measured, and gets no adjustment.
    - **No crash locations.** The latest municipal series I found stops in 2014, when 73 pedestrians were hit. We rank *danger*, not past crashes.
    - **We count metres walked beside traffic, not each crossing.** Crossing is often the riskiest moment, so use section 6 together with the scenarios.
    - **Every resident counts as a pupil.** Real catchments and pupil numbers would change the ranking. The map's "schools" also include training centres and music schools.
    - **School gates are not mapped.** We use the middle of each school's grounds.
    - **Quickest route is not the chosen route.** Families may already avoid the streets we call dangerous.
    - **The map has gaps.** Sidewalk width, parked cars and lighting are rarely mapped, and only some limits are.
    - **Slopes are approximate.** The height grid is 30 m and includes roofs and trees.
    - **UK evidence.** Portuguese drivers and streets may respond differently.

    ## Your turn

    1. **Break the main conclusion.** Raise the small street speed to 45 km/h. How much of the gain in D now comes from C?
    2. **Follow one school.** Pick the school you know best in the map. Does the red match what you see on the street?
    3. **A stricter standard.** Change `CALM_SMALL_KMH` from 35 to 30, the real GSDG value. What happens to calm routes, and why is it so sudden?
    4. **Rainy day.** Lower the friction in `stopping_distance` from 0.7 to 0.4. Compare 30 km/h in the rain with 50 km/h in the dry.
    5. **Better weights.** Give each school its real number of pupils and scale the rows of `walk_flow`. Does the top 10 change?
    6. **Go and measure.** Time 30 cars over a known distance on one street from the plan. Pace out the roadway between the kerbs too. Is our estimate too high or too low, and does width explain why?

    ## Sources

    - Design: Global Street Design Guide pages on
      [design speed](https://globaldesigningcities.org/publication/global-street-design-guide/design-controls/design-speed/),
      [crossings](https://globaldesigningcities.org/publication/global-street-design-guide/designing-streets-people/designing-for-pedestrians/pedestrian-crossings/),
      [refuge islands](https://globaldesigningcities.org/publication/global-street-design-guide/designing-streets-people/designing-for-pedestrians/pedestrian-refuges/),
      [lanes](https://globaldesigningcities.org/publication/global-street-design-guide/designing-streets-people/designing-for-motorists/travel-lanes/),
      [corners](https://globaldesigningcities.org/publication/global-street-design-guide/designing-streets-people/designing-for-motorists/corner-radii/) and
      [traffic calming](https://globaldesigningcities.org/publication/global-street-design-guide/designing-streets-people/designing-for-motorists/traffic-calming-strategies/)
    - Speed and crashes: [Elvik et al. 2019](https://trid.trb.org/View/1569665),
      [Hussain et al. 2019](https://pubmed.ncbi.nlm.nih.gov/31176144/),
      [Grundy et al. 2009](https://pubmed.ncbi.nlm.nih.gov/20007666/)
    - Setúbal: [mobility diagnosis, 2016 counts and crash data](https://www.mun-setubal.pt/wp-content/uploads/2018/11/durb-dipu-gamot-50-18-anexo-ii.pdf)
      and [action plan](https://www.mun-setubal.pt/wp-content/uploads/2018/11/durb-dipu-gamot-50-18-anexo-v.pdf)
    - Law: [Código da Estrada, art. 78.º-A](https://www.togai.pt/legislacao/codigo-estrada/artigo-78-a) (20 km/h in *zonas de coexistência*)
    """)


if __name__ == "__main__":
    app.run()

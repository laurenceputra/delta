#!/usr/bin/env python3
"""Print directed CTE intersections for the two reviewed shapefile components."""
import argparse
import json
import math
from pathlib import Path


# Identifies a shape component, not the ERP tariff ID.
COMPONENTS = [
    ("GDMDM20120716-004", "E", 1.351967, "osm-way-174552484", "S"),
    ("GDMDM20141110-003", "P", 1.332735, "osm-way-406854699", "N"),
]


def vector(a, b):
    return b[0] - a[0], b[1] - a[1]


def cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


def intersections(line, way):
    for a, b in zip(line, line[1:]):
        p = vector(a, b)
        along = 0
        for c, d in zip(way, way[1:]):
            q, w = vector(c, d), vector(a, c)
            meters = 111195 * math.hypot(q[0] * math.cos(math.radians(c[1])), q[1])
            determinant = cross(p, q)
            if determinant:
                s, t = cross(w, q) / determinant, cross(w, p) / determinant
                if 0 <= s <= 1 and 0 <= t <= 1:
                    yield round(along + t * meters, 2), [round(a[i] + s * p[i], 8) for i in range(2)]
            along += meters


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gantry_geojson", type=Path, help="Gantry shapefile reprojected to EPSG:4326")
    parser.add_argument("roads_json", type=Path)
    args = parser.parse_args()
    features = json.loads(args.gantry_geojson.read_text())["features"]
    roads = [r for r in json.loads(args.roads_json.read_text())["roads"] if r["ref"] == "CTE"]
    for job, kind, latitude, expected, expected_direction in COMPONENTS:
        lines = {tuple(map(tuple, f["geometry"]["coordinates"])) for f in features
                 if f["properties"]["RD_CD"] == "CEE00K" and f["properties"]["JOB_NUM"] == job
                 and f["properties"]["TYP_CD"] == kind and f["geometry"]["type"] == "LineString"
                 and abs(f["geometry"]["coordinates"][0][1] - latitude) < .0000005}
        if len(lines) != 1:
            raise SystemExit(f"Expected one distinct shape for {job} near {latitude}")
        line, = lines
        hits = [(road["id"], road["direction"], along, point) for road in roads
                for along, point in intersections(line, road["coordinates"])]
        if len(hits) != 1 or hits[0][:2] != (expected, expected_direction):
            raise SystemExit(f"Unexpected directed crossings {hits!r}")
        print(json.dumps(hits[0]))

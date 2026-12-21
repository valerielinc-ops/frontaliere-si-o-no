#!/usr/bin/env python3
"""Ritaglia uno snapshot SOSM ODbL 1.0 per l'audit V4, senza rete.

Usare PyOsmium 4.4.0 in un ambiente isolato. Il catalogo JSON si ottiene con
    node scripts/build-border-routing-geometry.mjs --catalogue > /tmp/catalogue.json
Passare il PBF scaricato, il catalogo JSON e il JSON.GZ di destinazione.
Il PBF, il catalogo temporaneo e il ritaglio vanno fuori dal repository.
"""
import gzip
import hashlib
import json
import math
import sys
from collections import Counter
from pathlib import Path

import osmium

BOUNDARY_RELATION = 51701
TILE_FACTOR = 20
LONGITUDE_BUFFER = 0.045
LATITUDE_BUFFER = 0.030


def tile(lon, lat):
    return math.floor(lon * TILE_FACTOR), math.floor(lat * TILE_FACTOR)


def catalogue_grid(crossings):
    grid = set()
    for crossing in crossings:
        lon, lat = crossing["lng"], crossing["lat"]
        west, south = tile(lon - LONGITUDE_BUFFER, lat - LATITUDE_BUFFER)
        east, north = tile(lon + LONGITUDE_BUFFER, lat + LATITUDE_BUFFER)
        grid.update((x, y) for x in range(west, east + 1) for y in range(south, north + 1))
    return grid


def swiss_relation(source):
    for relation in osmium.FileProcessor(source, entities=osmium.osm.RELATION):
        if relation.id != BOUNDARY_RELATION:
            continue
        if relation.tags.get("admin_level") != "2" or relation.tags.get("ISO3166-1") != "CH":
            raise ValueError("La relazione 51701 non attesta più il confine CH atteso")
        members = {}
        for member in relation.members:
            if member.role in {"outer", "inner"}:
                if member.type != "w":
                    raise ValueError("Il confine CH contiene una relazione annidata da verificare")
                members[member.ref] = member.role
        if members:
            return relation.version, members
    raise ValueError("Confine della Svizzera assente dallo snapshot")


def extract(source, crossings):
    grid = catalogue_grid(crossings)
    relation_version, members = swiss_relation(source)
    ways, boundaries, barriers = {}, {}, {}
    restrictions = []
    processor = osmium.FileProcessor(source).with_locations("sparse_mem_array")
    timestamp = processor.header.get("osmosis_replication_timestamp")
    if not timestamp:
        raise ValueError("Timestamp di replica assente")
    # Le way del confine si selezionano per appartenenza alla relazione.
    # Alcune non hanno tag boundary. I nodi si leggono prima delle way.
    for item in processor:
        if item.is_node():
            if item.tags.get("barrier") and tile(item.lon, item.lat) in grid:
                barriers[item.id] = dict(item.tags)
            continue
        if item.is_relation():
            if item.tags.get("type", "").startswith("restriction"):
                parts = [[member.type, member.ref, member.role] for member in item.members]
                if any(kind == "w" and ref in ways for kind, ref, _ in parts):
                    restrictions.append([item.id, dict(item.tags), parts])
            continue
        is_boundary = item.id in members
        highway = item.tags.get("highway")
        if not is_boundary and not highway:
            continue
        nodes = [node for node in item.nodes if node.location.valid()]
        if len(nodes) != len(item.nodes):
            if is_boundary:
                raise ValueError(f"Nodi assenti nella way di confine {item.id}")
            continue
        coords = [[node.lon, node.lat] for node in nodes]
        if is_boundary:
            boundaries[item.id] = [members[item.id], item.version, coords]
        if highway and any(tile(*point) in grid for point in coords):
            ways[item.id] = [item.version, dict(item.tags), [node.ref for node in nodes], coords]
    if boundaries.keys() != members.keys():
        missing = sorted(members.keys() - boundaries.keys())
        raise ValueError(f"Way di confine assenti: {missing}")
    endpoints = Counter(tuple(point) for _, _, coords in boundaries.values() for point in (coords[0], coords[-1]))
    if any(count % 2 for count in endpoints.values()):
        raise ValueError("Le way della frontiera non formano anelli chiusi")
    with open(source, "rb") as stream:
        fingerprint = hashlib.file_digest(stream, "sha256").hexdigest()
    return {
        "timestamp": timestamp, "relationVersion": relation_version, "sha256": fingerprint,
        "boundary": boundaries, "roads": ways, "restrictions": restrictions, "barriers": barriers,
    }


def main(source, catalogue, output):
    crossings = json.loads(Path(catalogue).read_text())
    snapshot = extract(source, crossings)
    with gzip.open(output, "wt", encoding="utf-8") as stream:
        json.dump(snapshot, stream, separators=(",", ":"))
    print(
        f"OSM {snapshot['timestamp']}: {len(snapshot['boundary'])} way del confine, "
        f"{len(snapshot['roads'])} way stradali, {len(snapshot['restrictions'])} restrizioni, "
        f"{len(snapshot['barriers'])} barriere"
    )


if __name__ == "__main__":
    main(*sys.argv[1:])

"""Operator-only, aggregate ATS probe of the two pinned 2026-51 row groups."""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import gzip
import http.client
import io
import json
import os
import stat
import time

import duckdb

from commoncrawl_parquet_slice import MAX_BYTES, RangeBudget, SliceError, read_projected_group


HOST = "data.commoncrawl.org"
CRAWL = "CC-MAIN-2026-51"
LOCATOR_RUN = "50923451028"
MANIFEST_PATH = f"/crawl-data/{CRAWL}/cc-index-table.paths.gz"
PARQUET_PREFIX = f"/cc-index/table/cc-main/warc/crawl={CRAWL}/subset=warc/"
MANIFEST_CAP = 128 * 1024
MANIFEST_UNPACKED_CAP = 512 * 1024
PERSONIO_HOST = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.jobs\.personio\.com"
REFLINE_HOST = "apply.refline.ch"


@dataclass(frozen=True)
class Locator:
    provider: str
    filename: str
    etag: str
    size: int
    chunk_bytes: int
    ordinal: int = 0

    @property
    def path(self):
        return PARQUET_PREFIX + self.filename


# Provenance: https://github.com/valerielinc-ops/frontaliere-si-o-no/actions/runs/50923451028
LOCATORS = (
    Locator("personio.com", "part-00210-21a7ccff-78c4-47c1-a545-17d7848861ed.c000.zstd.parquet",
            '"d9ccaab92a3369407d05490102070576-10"', 653585939, 20767527),
    Locator("refline.ch", "part-00175-21a7ccff-78c4-47c1-a545-17d7848861ed.c000.zstd.parquet",
            '"2507941e0c39f54270a75bd11f776317-10"', 666459794, 20407691),
)
ALLOWED_PATHS = {MANIFEST_PATH, *(locator.path for locator in LOCATORS)}


@contextmanager
def get_official(path, headers, connect=http.client.HTTPSConnection):
    if path not in ALLOWED_PATHS:
        raise SliceError("path outside pilot selection")
    connection = connect(HOST, timeout=20)
    try:
        connection.request("GET", path, headers={
            "User-Agent": "FrontalieriTicino-Prospector/P11",
            "Accept-Encoding": "identity",
            **headers,
        })
        with connection.getresponse() as response:
            for name in ("Content-Range", "Content-Length", "ETag", "Content-Encoding"):
                if len(response.headers.get_all(name, [])) > 1:
                    raise SliceError("duplicate response header")
            yield response
    finally:
        connection.close()


def read_manifest(request, locators):
    with request(MANIFEST_PATH, {}) as response:
        length = response.headers.get("Content-Length", "")
        if (
            response.status != 200
            or not length.isascii() or not length.isdecimal() or len(length) > 6
            or not 0 < int(length) <= MANIFEST_CAP
            or response.headers.get("Transfer-Encoding") is not None
            or response.headers.get("Content-Encoding", "identity").lower() != "identity"
        ):
            raise SliceError("invalid manifest response")
        archive = response.read(int(length))
        if len(archive) != int(length):
            raise SliceError("manifest body length mismatch")
    with gzip.GzipFile(fileobj=io.BytesIO(archive)) as stream:
        contents = stream.read(MANIFEST_UNPACKED_CAP + 1)
    if len(contents) > MANIFEST_UNPACKED_CAP:
        raise SliceError("manifest expansion exceeds cap")
    entries = contents.decode("ascii").splitlines()
    paths = ["/" + entry for entry in entries if entry.startswith(PARQUET_PREFIX[1:])]
    if len(paths) != 300 or len(set(paths)) != 300 or any(loc.path not in paths for loc in locators):
        raise SliceError("locator absent from fixed 300-shard manifest")
    return len(archive)


def tenant_selection(provider):
    if provider == "personio.com":
        return (
            r"""SELECT lower(url_host_name) AS tenant
                FROM captures WHERE fetch_status = 200
                AND regexp_full_match(lower(url_host_name), ?)
                AND lower(regexp_extract(url, '^https?://([^/?#]+)(?:[/?#]|$)', 1))
                    = lower(url_host_name)""",
            [PERSONIO_HOST],
        )
    if provider == "refline.ch":
        return (
            r"""SELECT regexp_extract(url, '^https?://apply\.refline\.ch/([0-9]+)(?:[/?#]|$)', 1) AS tenant
                FROM captures WHERE fetch_status = 200 AND lower(url_host_name) = ?""",
            [REFLINE_HOST],
        )
    raise SliceError("unknown ATS selector")


def counts(connection, table, provider):
    selection, args = tenant_selection(provider)
    with connection.cursor() as cursor:
        cursor.register("captures", table)
        matching, tenants = cursor.execute(
            f"SELECT count(*), count(DISTINCT tenant) FROM ({selection}) WHERE tenant <> ''", args,
        ).fetchone()
    return {"rows": table.num_rows, "matching_http_200": matching, "historical_tenants": tenants}


def collect_candidate_keys(connection, table, provider):
    """Return bounded, private keys for an observer, never the pilot CLI report."""
    selection, args = tenant_selection(provider)
    with connection.cursor() as cursor:
        cursor.register("captures", table)
        keys = cursor.execute(
            f"SELECT DISTINCT tenant FROM ({selection}) WHERE tenant <> '' ORDER BY tenant LIMIT 2049", args,
        ).fetchall()
    if len(keys) > 2048:
        raise SliceError("ATS observer key cap exceeded")
    return tuple(row[0] for row in keys)

def paced_requests(request, *, clock=time.monotonic, wait=time.sleep):
    last_start = None

    def paced(path, headers):
        nonlocal last_start
        if last_start is not None:
            while (remaining := last_start + 0.5 - clock()) > 0:
                wait(remaining)
        last_start = clock()
        return request(path, headers)

    return paced


def _inspect(locator_run, request, *, collect_keys=False):
    if locator_run != LOCATOR_RUN:
        raise SliceError("unknown locator run")
    if request is None:
        request = paced_requests(get_official)
    manifest_bytes = read_manifest(request, LOCATORS)
    budget = RangeBudget(max_bytes=MAX_BYTES - manifest_bytes)
    report = {}
    keys = {}
    with duckdb.connect(config={"enable_external_access": "false", "threads": 1}) as connection:
        for loc in LOCATORS:
            table, _ = read_projected_group(
                lambda headers: request(loc.path, headers), loc.etag, loc.ordinal, budget,
                expected_size=loc.size, expected_chunks=loc.chunk_bytes,
            )
            if collect_keys:
                keys[loc.provider] = collect_candidate_keys(connection, table, loc.provider)
            else:
                report[loc.provider] = counts(connection, table, loc.provider)
    receipt = {
        "locator_run": LOCATOR_RUN,
        "crawl": CRAWL,
        "groups": len(keys) if collect_keys else len(report),
        "requests": budget.requests + 1,
        "manifest_bytes": manifest_bytes,
        "metadata_range_bytes": budget.metadata_bytes,
        "chunk_bytes": budget.chunk_bytes,
        "total_http_body_bytes": manifest_bytes + budget.metadata_bytes + budget.chunk_bytes,
    }
    if collect_keys:
        return {"keys": keys, "index": receipt}
    return {**receipt, "providers": report, "live_verified": 0}


def run_pilot(locator_run, request=None):
    return _inspect(locator_run, request)


def collect_pinned_tenant_keys(locator_run, request):
    """Private in-memory mode, with a caller-supplied bounded transport."""
    if request is None:
        raise SliceError("observer transport is required")
    return _inspect(locator_run, request, collect_keys=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--locator-run", required=True, choices=[LOCATOR_RUN])
    parser.add_argument("--private-observer", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        if args.private_observer:
            mode = os.fstat(3).st_mode
            if not (stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)):
                raise SliceError("private observer pipe required")
            with os.fdopen(3, "w", encoding="ascii") as pipe:
                result = collect_pinned_tenant_keys(args.locator_run, paced_requests(get_official))
                payload = json.dumps(result, sort_keys=True, separators=(",", ":"))
                if len(payload) > 256 * 1024:
                    raise SliceError("private observer payload cap exceeded")
                pipe.write(payload)
        else:
            print(json.dumps(run_pilot(args.locator_run), sort_keys=True))
    except Exception as error:
        # HTTP errors and parser exceptions can carry raw response or captured URL text.
        parser.exit(1, f"P11 pilot failed ({type(error).__name__})\n")


if __name__ == "__main__":
    main()

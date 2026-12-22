"""Pinned operator ATS probe and transport-injected historical census."""

import argparse
from contextlib import contextmanager
from dataclasses import dataclass
import gzip
from hashlib import sha256
import http.client
import io
import json
import os
import re
import stat
import time

import duckdb

from commoncrawl_parquet_slice import (
    COLUMNS, MAX_BYTES, MAX_CENSUS_RANGE_REQUESTS, STRONG_ETAG,
    RangeBudget, SliceError, read_projected_group, reject_duplicate_headers,
)


HOST = "data.commoncrawl.org"
CRAWL = "CC-MAIN-2026-51"
LOCATOR_RUN = "50923451028"
MANIFEST_PATH = f"/crawl-data/{CRAWL}/cc-index-table.paths.gz"
PARQUET_PREFIX = f"/cc-index/table/cc-main/warc/crawl={CRAWL}/subset=warc/"
MANIFEST_CAP = 128 * 1024
MANIFEST_UNPACKED_CAP = 512 * 1024
PERSONIO_HOST = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.jobs\.personio\.com"
REFLINE_HOST = "apply.refline.ch"
CRAWL_ID = re.compile(r"CC-MAIN-[0-9]{4}-(?:0[1-9]|[1-4][0-9]|5[0-3])")
PARQUET_FILENAME = re.compile(r"part-[0-9]{5}-[0-9a-f-]{36}\.c[0-9]{3}\.zstd\.parquet")
PROVIDERS = ("personio.com", "refline.ch")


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
def get_official(path, headers, connect=http.client.HTTPSConnection, *, allowed_paths=ALLOWED_PATHS):
    if path not in allowed_paths:
        raise SliceError("path outside pinned selection")
    connection = connect(HOST, timeout=20)
    try:
        connection.request("GET", path, headers={
            "User-Agent": "FrontalieriTicino-Prospector/P11",
            "Accept-Encoding": "identity",
            **headers,
        })
        with connection.getresponse() as response:
            reject_duplicate_headers(response.headers)
            yield response
    finally:
        connection.close()


def read_manifest(
    request, locator_paths, *, manifest_path=MANIFEST_PATH, parquet_prefix=PARQUET_PREFIX,
    expected_sha256=None, shard_count=300,
):
    with request(manifest_path, {}) as response:
        reject_duplicate_headers(response.headers)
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
    if expected_sha256 is not None and sha256(archive).hexdigest() != expected_sha256:
        raise SliceError("collection manifest digest mismatch")
    with gzip.GzipFile(fileobj=io.BytesIO(archive)) as stream:
        contents = stream.read(MANIFEST_UNPACKED_CAP + 1)
    if len(contents) > MANIFEST_UNPACKED_CAP:
        raise SliceError("manifest expansion exceeds cap")
    entries = contents.decode("ascii").splitlines()
    paths = ["/" + entry for entry in entries if entry.startswith(parquet_prefix[1:])
             and (expected_sha256 is None or PARQUET_FILENAME.fullmatch(entry[len(parquet_prefix) - 1:]))]
    if len(paths) != shard_count or len(set(paths)) != shard_count or not set(locator_paths) <= set(paths):
        raise SliceError("locator absent from pinned collection manifest")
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
    manifest_bytes = read_manifest(request, (loc.path for loc in LOCATORS))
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



@dataclass(frozen=True)
class CollectionReceipt:
    """Metadata pins for one Common Crawl collection."""

    crawl: str
    manifest_sha256: str
    shard_count: int
    locators: tuple[Locator, ...]
    version: int = 1
    columns: tuple[str, ...] = tuple(COLUMNS)

    @property
    def manifest_path(self):
        return f"/crawl-data/{self.crawl}/cc-index-table.paths.gz"

    @property
    def parquet_prefix(self):
        return f"/cc-index/table/cc-main/warc/crawl={self.crawl}/subset=warc/"


def validate_census_receipts(receipts):
    if (
        not isinstance(receipts, (tuple, list)) or len(receipts) != 2
        or not all(isinstance(receipt, CollectionReceipt) for receipt in receipts)
    ):
        raise SliceError("exactly two collection receipts are required")

    seen_crawls = set()
    groups = 0
    projected = 0
    for receipt in receipts:
        if (
            type(receipt.version) is not int or receipt.version != 1
            or receipt.columns != tuple(COLUMNS)
            or not isinstance(receipt.crawl, str) or not CRAWL_ID.fullmatch(receipt.crawl)
            or receipt.crawl in seen_crawls
            or not isinstance(receipt.manifest_sha256, str)
            or not re.fullmatch(r"[a-f0-9]{64}", receipt.manifest_sha256)
            or type(receipt.shard_count) is not int or not 0 < receipt.shard_count <= 300
            or not isinstance(receipt.locators, tuple) or not 1 <= len(receipt.locators) <= 3
        ):
            raise SliceError("invalid collection receipt")
        seen_crawls.add(receipt.crawl)
        seen_groups = set()
        shard_versions = {}
        for loc in receipt.locators:
            if (
                not isinstance(loc, Locator) or loc.provider not in PROVIDERS
                or not isinstance(loc.filename, str) or not PARQUET_FILENAME.fullmatch(loc.filename)
                or not isinstance(loc.etag, str) or not STRONG_ETAG.fullmatch(loc.etag)
                or type(loc.size) is not int or not 0 < loc.size
                or type(loc.chunk_bytes) is not int or not 0 < loc.chunk_bytes < loc.size
                or type(loc.ordinal) is not int or not 0 <= loc.ordinal
            ):
                raise SliceError("invalid census locator")
            group = (loc.filename, loc.ordinal)
            if group in seen_groups:
                raise SliceError("duplicate census locator")
            seen_groups.add(group)
            version = (loc.etag, loc.size)
            if shard_versions.setdefault(loc.filename, version) != version:
                raise SliceError("conflicting census shard versions")
            groups += 1
            projected += loc.chunk_bytes
    if groups > 4 or projected >= MAX_BYTES:
        raise SliceError("census budget exceeded by locators")
    return projected


def _accumulate_census_group(connection, table, provider):
    selection, args = tenant_selection(provider)
    connection.register("captures", table)
    try:
        connection.execute(
            f"""INSERT INTO historical
                SELECT ?, tenant, count(*) FROM ({selection}) WHERE tenant <> '' GROUP BY tenant""",
            [provider, *args],
        )
    finally:
        connection.unregister("captures")


def run_historical_census(receipts, *, request):
    """Read two pinned collections through an injected transport and return only aggregates."""
    if not callable(request):
        raise SliceError("census transport is required")
    projected = validate_census_receipts(receipts)
    manifest_bytes = 0
    collections = []
    for receipt in receipts:
        manifest_bytes += read_manifest(
            request, (receipt.parquet_prefix + loc.filename for loc in receipt.locators),
            manifest_path=receipt.manifest_path, parquet_prefix=receipt.parquet_prefix,
            expected_sha256=receipt.manifest_sha256, shard_count=receipt.shard_count,
        )
        collections.append({
            "crawl": receipt.crawl, "manifest_sha256": receipt.manifest_sha256,
            "inventory_shards": receipt.shard_count,
            "read_shards": len({loc.filename for loc in receipt.locators}),
            "groups": len(receipt.locators),
        })
    if projected >= MAX_BYTES - manifest_bytes:
        raise SliceError("census budget exceeded after manifests")
    budget = RangeBudget(max_bytes=MAX_BYTES - manifest_bytes, max_requests=MAX_CENSUS_RANGE_REQUESTS)
    providers = {}
    with duckdb.connect(config={"enable_external_access": "false", "threads": 1}) as connection:
        connection.execute("CREATE TABLE historical (provider VARCHAR, tenant VARCHAR, hits BIGINT)")
        for receipt in receipts:
            for loc in receipt.locators:
                path = receipt.parquet_prefix + loc.filename
                table, _ = read_projected_group(
                    lambda headers: request(path, headers), loc.etag, loc.ordinal, budget,
                    expected_size=loc.size, expected_chunks=loc.chunk_bytes,
                )
                summary = providers.setdefault(loc.provider, {"groups": 0, "rows": 0})
                summary["groups"] += 1
                summary["rows"] += table.num_rows
                _accumulate_census_group(connection, table, loc.provider)
                del table
        for provider, summary in providers.items():
            matching, tenants = connection.execute(
                "SELECT coalesce(sum(hits), 0), count(DISTINCT tenant) FROM historical WHERE provider = ?", [provider],
            ).fetchone()
            summary.update(matching_http_200=matching, historical_tenants=tenants)
    return {
        "version": 1, "mode": "historical-census", "partial": True,
        "projected_columns": list(COLUMNS), "collections": collections,
        "groups": sum(item["groups"] for item in collections),
        "requests": budget.requests + len(collections), "manifest_bytes": manifest_bytes,
        "max_requests": MAX_CENSUS_RANGE_REQUESTS + 2, "max_bytes": MAX_BYTES,
        "metadata_range_bytes": budget.metadata_bytes, "chunk_bytes": budget.chunk_bytes,
        "total_http_body_bytes": manifest_bytes + budget.metadata_bytes + budget.chunk_bytes,
        "providers": providers, "live_verified": 0,
    }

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

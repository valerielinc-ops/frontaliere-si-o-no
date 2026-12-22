"""Manual historical census from verified Common Crawl metadata receipts."""

from argparse import ArgumentParser
from functools import partial
from hashlib import sha256
import json
import os
import re
import resource
import sys

from commoncrawl_parquet_pilot import (
    CollectionReceipt, Locator, get_official, paced_requests, run_historical_census,
    validate_census_receipts,
)
from commoncrawl_parquet_slice import SliceError


MAX_RECEIPT_BYTES = 16 * 1024
CENSUS_CRAWLS = {"CC-MAIN-2026-51", "CC-MAIN-2026-47"}


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise SliceError("duplicate receipt field")
    return fields


def require_fields(value, names):
    if not isinstance(value, dict) or value.keys() != set(names.split()):
        raise SliceError("unexpected receipt fields")


def load_receipts(stream, digest, *, expected_crawls=CENSUS_CRAWLS):
    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise SliceError("invalid receipt checksum")
    payload = stream.read(MAX_RECEIPT_BYTES + 1)
    if len(payload) > MAX_RECEIPT_BYTES or sha256(payload).hexdigest() != digest:
        raise SliceError("invalid receipt bytes or checksum")
    envelope = json.loads(payload.decode("utf-8"), object_pairs_hook=unique_fields)
    require_fields(envelope, "version receipts")
    if type(envelope["version"]) is not int or envelope["version"] != 1:
        raise SliceError("unknown receipt version")
    records = envelope["receipts"]
    if not isinstance(records, list) or len(records) != 2:
        raise SliceError("exactly two receipts are required")

    receipts = []
    for item in records:
        require_fields(item, "crawl manifest_sha256 shard_count columns locators")
        if not isinstance(item["locators"], list) or not isinstance(item["columns"], list):
            raise SliceError("invalid receipt arrays")
        locators = []
        for locator in item["locators"]:
            require_fields(locator, "provider filename etag size chunk_bytes ordinal")
            locators.append(Locator(**locator))
        receipts.append(CollectionReceipt(
            crawl=item["crawl"], manifest_sha256=item["manifest_sha256"],
            shard_count=item["shard_count"], locators=tuple(locators), columns=tuple(item["columns"]),
        ))
    validate_census_receipts(receipts)
    if {receipt.crawl for receipt in receipts} != set(expected_crawls):
        raise SliceError("unexpected collection pair")
    return receipts


def run_dry(stream, digest, *, expected_crawls=CENSUS_CRAWLS, connect=None, clock=None, wait=None):
    receipts = load_receipts(stream, digest, expected_crawls=expected_crawls)
    paths = {receipt.manifest_path for receipt in receipts}
    paths.update(receipt.parquet_prefix + locator.filename
                 for receipt in receipts for locator in receipt.locators)
    transport = partial(get_official, allowed_paths=paths)
    if connect is not None:
        transport = partial(transport, connect=connect)
    timing = {}
    if clock is not None:
        timing["clock"] = clock
    if wait is not None:
        timing["wait"] = wait
    report = run_historical_census(receipts, request=paced_requests(transport, **timing))
    peak_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {
        "receipt_sha256": digest,
        "peak_rss_bytes": peak_rss if sys.platform == "darwin" else peak_rss * 1024,
        "groups_by_provider_and_collection": {
            receipt.crawl: {provider: sum(loc.provider == provider for loc in receipt.locators)
                            for provider in report["providers"]}
            for receipt in receipts
        },
        "report": report,
    }


def main():
    try:
        parser = ArgumentParser()
        parser.add_argument("--expected-crawls", nargs=2, default=CENSUS_CRAWLS)
        args = parser.parse_args()
        print(json.dumps(run_dry(sys.stdin.buffer, os.environ.get("RECEIPT_SHA256"),
                                 expected_crawls=args.expected_crawls), sort_keys=True))
    except Exception as error:
        # Parser and transport errors can contain raw receipt fields or URLs.
        sys.exit(f"P11 historical dry failed ({type(error).__name__})")


if __name__ == "__main__":
    main()

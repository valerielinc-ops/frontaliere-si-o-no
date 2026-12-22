"""Offline fixture for Common Crawl Parquet projection."""

import io
from pathlib import Path
import sys
import unittest

import pyarrow as pa
import pyarrow.parquet as pq

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/lib/prospector"))
from commoncrawl_parquet_slice import COLUMNS, RangeBudget, SliceError, read_projected_group


ETAG = '"synthetic-object-7"'


class FakeResponse(io.BytesIO):
    def read(self, size=-1):
        self.counts.append(size)
        return super().read(size)


class FixtureTransport:
    def __init__(self, content):
        self.content = content
        self.requests = []
        self.read_sizes = []
        self.mutate = None

    def __call__(self, headers):
        if headers["If-Match"] != ETAG or headers["Accept-Encoding"] != "identity":
            raise AssertionError("missing range pin")
        first, last = headers["Range"].removeprefix("bytes=").split("-")
        size = len(self.content)
        start, stop = (int(first), int(last) + 1) if first else (size - int(last), size)
        self.requests.append((start, stop))
        response = FakeResponse(self.content[start:stop])
        response.counts = self.read_sizes
        response.status = 206
        response.headers = {
            "ETag": ETAG,
            "Content-Range": f"bytes {start}-{stop - 1}/{size}",
            "Content-Length": str(stop - start),
        }
        if self.mutate:
            self.mutate(response)
        return response


def parquet_fixture():
    sink = pa.BufferOutputStream()
    pq.write_table(
        pa.table({
            "url": ["https://example.invalid/a", "https://example.invalid/b"] * 4,
            "url_host_name": ["example.invalid"] * 8,
            "fetch_status": [200, 404] * 4,
            "sentinella": ["non leggere"] * 8,
        }),
        sink, row_group_size=4, use_dictionary=True,
    )
    return sink.getvalue().to_pybytes()


class ProjectedSliceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.content = parquet_fixture()

    def test_decodes_two_groups_under_shared_cap(self):
        full = pq.ParquetFile(pa.BufferReader(self.content))
        budget = RangeBudget(max_bytes=4096)
        for ordinal in (1, 0):
            with self.subTest(ordinal=ordinal):
                transport = FixtureTransport(self.content)
                actual, decoder_reads = read_projected_group(transport, ETAG, ordinal, budget)
                expected = full.read_row_group(ordinal, columns=list(COLUMNS))
                self.assertTrue(actual.equals(expected))
                group = full.metadata.row_group(ordinal)
                allowed = []
                for index in range(3):
                    column = group.column(index)
                    self.assertTrue(column.has_dictionary_page)
                    start = column.dictionary_page_offset
                    allowed.append((start, start + column.total_compressed_size))
                self.assertEqual(transport.requests[3:], allowed)
                self.assertEqual(len(transport.requests), 6)
                self.assertTrue(decoder_reads)
                for start, stop in decoder_reads:
                    self.assertTrue(any(lo <= start < stop <= hi for lo, hi in allowed))
        self.assertEqual(budget.requests, 12)
        self.assertEqual(budget.metadata_bytes + budget.chunk_bytes, budget.reserved)
        print(f"Fixture: {budget.requests} GET, {budget.metadata_bytes} B metadata, "
              f"{budget.chunk_bytes} B chunk, 0 letture fuori intervallo")

    def test_stops_at_response_headers(self):
        cases = (
            lambda response: setattr(response, "status", 200),
            lambda response: setattr(response, "status", 302),
            lambda response: setattr(response, "status", 412),
            lambda response: response.headers.update(ETag='"changed"'),
            lambda response: response.headers.update({"Content-Range": "bytes 0-7/100"}),
            lambda response: response.headers.update({"Content-Encoding": "gzip"}),
            lambda response: response.headers.update({"Content-Length": "9"}),
        )
        for mutate in cases:
            with self.subTest(mutate=mutate):
                transport = FixtureTransport(self.content)
                transport.mutate = mutate
                budget = RangeBudget()
                with self.assertRaises(SliceError):
                    read_projected_group(transport, ETAG, 0, budget)
                self.assertEqual(budget.requests, 1)
                self.assertEqual(budget.reserved, 8)
                self.assertEqual(transport.read_sizes, [])

    def test_truncated_body_keeps_received_and_reserved_bytes(self):
        transport = FixtureTransport(self.content)
        transport.mutate = lambda response: response.truncate(7)
        budget = RangeBudget()
        with self.assertRaisesRegex(SliceError, "truncated"):
            read_projected_group(transport, ETAG, 0, budget)
        self.assertEqual(budget.metadata_bytes, 7)
        self.assertEqual(budget.reserved, 8)

    def test_cap_checks_whole_projection_before_opening_chunks(self):
        footer = int.from_bytes(self.content[-8:-4], "little")
        for budget in (RangeBudget(max_bytes=footer + 12), RangeBudget(max_requests=5)):
            with self.subTest(budget=budget):
                transport = FixtureTransport(self.content)
                with self.assertRaisesRegex(SliceError, "budget"):
                    read_projected_group(transport, ETAG, 0, budget)
                self.assertEqual(len(transport.requests), 3)
                self.assertEqual(budget.chunk_bytes, 0)

    def test_weak_etag_and_bad_ordinal(self):
        transport = FixtureTransport(self.content)
        with self.assertRaisesRegex(SliceError, "strong"):
            read_projected_group(transport, f"W/{ETAG}", 0, RangeBudget())
        self.assertEqual(transport.requests, [])
        with self.assertRaisesRegex(SliceError, "ordinal"):
            read_projected_group(transport, ETAG, 2, RangeBudget())
        self.assertEqual(len(transport.requests), 3)


class PilotTest(unittest.TestCase):
    def test_duckdb_projects_candidate_counts(self):
        import duckdb
        from commoncrawl_parquet_pilot import counts

        records = [
            ("https://alpha.jobs.personio.com/job/1", "alpha.jobs.personio.com", 200),
            ("https://alpha.jobs.personio.com/job/2", "alpha.jobs.personio.com", 200),
            ("https://beta.jobs.personio.com/job/3", "beta.jobs.personio.com", 404),
            ("https://fake.jobs.personio.com.invalid/job/4", "fake.jobs.personio.com.invalid", 200),
            ("https://example.invalid/", "alpha.jobs.personio.com", 200),
            ("https://apply.refline.ch/12/offer", "apply.refline.ch", 200),
            ("https://apply.refline.ch/12/other", "apply.refline.ch", 200),
            ("https://apply.refline.ch/no-id/offer", "apply.refline.ch", 200),
            ("https://apply.refline.ch/34", "apply.refline.ch", 404),
            ("https://other.refline.ch/56", "other.refline.ch", 200),
        ]
        table = pa.Table.from_pylist([dict(zip(COLUMNS, row)) for row in records])
        with duckdb.connect(config={"enable_external_access": "false"}) as connection:
            for provider in ("personio.com", "refline.ch"):
                with self.subTest(provider=provider):
                    self.assertEqual(counts(connection, table, provider),
                                     {"rows": 10, "matching_http_200": 2, "historical_tenants": 1})

    def test_adapter_does_not_follow_redirect_and_only_constructs_the_pinned_host(self):
        from email.message import Message
        from unittest.mock import MagicMock

        from commoncrawl_parquet_pilot import HOST, LOCATORS, get_official

        response = MagicMock(status=302)
        response.headers = Message()
        response.headers["Location"] = "https://example.invalid/redirect"
        connection = MagicMock()
        connection.getresponse.return_value.__enter__.return_value = response
        connect = MagicMock(return_value=connection)
        with self.assertRaisesRegex(SliceError, "path outside"):
            with get_official("/unlisted", {}, connect=connect):
                self.fail("unlisted path reached transport")
        connect.assert_not_called()

        def request(headers):
            return get_official(LOCATORS[0].path, headers, connect=connect)

        with self.assertRaisesRegex(SliceError, "status"):
            read_projected_group(request, LOCATORS[0].etag, 0, RangeBudget())
        connect.assert_called_once_with(HOST, timeout=20)
        connection.request.assert_called_once()
        connection.close.assert_called_once()
        response.read.assert_not_called()

    def test_full_pilot_with_manifest_and_both_projected_groups(self):
        from contextlib import contextmanager
        from dataclasses import replace
        import gzip
        from unittest.mock import patch

        import commoncrawl_parquet_pilot as pilot

        sink = pa.BufferOutputStream()
        pq.write_table(pa.table({
            "url": ["https://alpha.jobs.personio.com/job/1", "https://apply.refline.ch/12/offer"],
            "url_host_name": ["alpha.jobs.personio.com", "apply.refline.ch"],
            "fetch_status": [200, 200],
            "sentinella": ["A", "B"],
        }), sink, row_group_size=1, use_dictionary=True)
        content = sink.getvalue().to_pybytes()
        metadata = pq.read_metadata(pa.BufferReader(content))
        locators = tuple(replace(locator, etag=ETAG, size=len(content), ordinal=i,
                                 chunk_bytes=sum(metadata.row_group(i).column(c).total_compressed_size
                                                 for c in range(3)))
                         for i, locator in enumerate(pilot.LOCATORS))
        paths = [loc.path[1:] for loc in locators]
        paths.extend(pilot.PARQUET_PREFIX[1:] + f"fixture-{n:03d}.parquet" for n in range(298))
        archive = gzip.compress(("\n".join(paths) + "\n").encode("ascii"))
        transport = FixtureTransport(content)
        reads = []

        @contextmanager
        def request(path, headers):
            reads.append(path)
            if path == pilot.MANIFEST_PATH:
                with FakeResponse(archive) as body:
                    body.status = 200
                    body.headers = {"Content-Length": str(len(archive))}
                    body.counts = []
                    yield body
            else:
                with transport(headers) as body:
                    yield body

        with patch.object(pilot, "LOCATORS", locators):
            with self.assertRaisesRegex(SliceError, "unknown locator"):
                pilot.run_pilot("other", request)
            self.assertEqual(reads, [])
            report = pilot.run_pilot(pilot.LOCATOR_RUN, request)
            self.assertEqual(reads.count(pilot.MANIFEST_PATH), 1)
            self.assertEqual(report["requests"], 13)
            self.assertEqual(report["groups"], 2)
            self.assertEqual(report["live_verified"], 0)
            self.assertEqual(report["manifest_bytes"], len(archive))
            self.assertEqual(report["chunk_bytes"], sum(loc.chunk_bytes for loc in locators))
            self.assertEqual(report["total_http_body_bytes"], sum(hi - lo for lo, hi in
                                                                  transport.requests) + len(archive))
            self.assertEqual([entry["historical_tenants"] for entry in report["providers"].values()],
                             [1, 1])
            self.assertNotIn("alpha", repr(report))
            reads.clear()
            paths[0] = pilot.PARQUET_PREFIX[1:] + "fixture-missing.parquet"
            archive = gzip.compress(("\n".join(paths) + "\n").encode("ascii"))
            with self.assertRaisesRegex(SliceError, "locator absent"):
                pilot.run_pilot(pilot.LOCATOR_RUN, request)
            self.assertEqual(reads, [pilot.MANIFEST_PATH])
            print(f'Fixture pilot: {report["requests"]} GET, {report["total_http_body_bytes"]} B, '
                  '2 candidati storici, 0 verifiche live')

    def test_locator_mismatch_stops_before_chunk_reads(self):
        content = parquet_fixture()
        transport = FixtureTransport(content)
        with self.assertRaisesRegex(SliceError, "size differs"):
            read_projected_group(transport, ETAG, 0, RangeBudget(),
                                 expected_size=len(transport.content) + 1)
        self.assertEqual(len(transport.requests), 1)
        content = parquet_fixture()
        transport = FixtureTransport(content)
        with self.assertRaisesRegex(SliceError, "projected size differs"):
            read_projected_group(transport, ETAG, 0, RangeBudget(), expected_chunks=1)
        self.assertEqual(len(transport.requests), 3)

    def test_pacing_includes_manifest_before_first_range(self):
        from commoncrawl_parquet_pilot import MANIFEST_PATH, LOCATORS, paced_requests

        now = 0
        starts = []

        def wait(delay):
            nonlocal now
            now += delay

        def request(path, headers):
            starts.append((path, now))

        paced = paced_requests(request, clock=lambda: now, wait=wait)
        paced(MANIFEST_PATH, {})
        paced(LOCATORS[0].path, {"Range": "bytes=-8"})
        paced(LOCATORS[1].path, {"Range": "bytes=-8"})
        self.assertEqual([stamp for _, stamp in starts], [0, 0.5, 1])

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


class ProjectedSliceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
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
        cls.content = sink.getvalue().to_pybytes()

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

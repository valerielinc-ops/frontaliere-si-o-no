"""Decode one projected Parquet row group from explicitly bounded byte ranges.

The caller supplies a single-request transport for a pinned object. A future
HTTP adapter must disable redirects, retries and automatic decompression.
"""

import io
import re

import pyarrow as pa
import pyarrow.parquet as pq


COLUMNS = ("url", "url_host_name", "fetch_status")
CONTENT_RANGE = re.compile(r"bytes ([0-9]+)-([0-9]+)/([0-9]+)", re.ASCII)
STRONG_ETAG = re.compile(r'"[!#-~]+"', re.ASCII)
MAX_BYTES = 64 * 1024**2
MAX_REQUESTS = 12
MAX_CENSUS_RANGE_REQUESTS = 24
MAX_FOOTER = 512 * 1024


class SliceError(ValueError):
    """Object, projection or transport violated the slice contract."""


def reject_duplicate_headers(headers):
    get_all = getattr(headers, "get_all", None)
    if get_all is not None:
        for name in ("Content-Range", "Content-Length", "ETag", "Content-Encoding"):
            if len(get_all(name, [])) > 1:
                raise SliceError("duplicate response header")


class RangeBudget:
    def __init__(self, max_bytes=MAX_BYTES, max_requests=MAX_REQUESTS):
        if (
            type(max_bytes) is not int
            or type(max_requests) is not int
            or not 0 < max_bytes <= MAX_BYTES
            or not 0 < max_requests <= MAX_CENSUS_RANGE_REQUESTS
        ):
            raise SliceError("invalid slice budget")
        self.max_bytes = max_bytes
        self.max_requests = max_requests
        self.requests = 0
        self.reserved = 0
        self.metadata_bytes = 0
        self.chunk_bytes = 0

    def reserve(self, length):
        if self.requests >= self.max_requests or length > self.max_bytes - self.reserved:
            raise SliceError("slice budget exhausted")
        self.requests += 1
        self.reserved += length


def _read_range(request, budget, etag, start, stop, *, total=None, metadata=False):
    length = stop - start
    range_header = f"bytes={start}-{stop - 1}" if start >= 0 else f"bytes=-{length}"
    budget.reserve(length)
    headers = {"Range": range_header, "If-Match": etag, "Accept-Encoding": "identity"}
    with request(headers) as response:
        reject_duplicate_headers(response.headers)
        if response.status != 206 or response.headers.get("ETag") != etag:
            raise SliceError("range status or ETag mismatch")
        match = CONTENT_RANGE.fullmatch(response.headers.get("Content-Range", ""))
        if not match:
            raise SliceError("invalid Content-Range")
        first, last, size = map(int, match.groups())
        expected_start = start if start >= 0 else size + start
        if (
            (total is not None and size != total)
            or first != expected_start
            or last != first + length - 1
            or last >= size
            or response.headers.get("Content-Encoding", "identity").lower() != "identity"
            or response.headers.get("Content-Length") != str(length)
            or response.headers.get("Transfer-Encoding") is not None
        ):
            raise SliceError("range headers do not match requested bytes")
        data = bytearray()
        while len(data) < length:
            block = response.read(length - len(data))
            if metadata:
                budget.metadata_bytes += len(block)
            else:
                budget.chunk_bytes += len(block)
            if not block:
                raise SliceError("range body truncated")
            if len(block) > length - len(data):
                raise SliceError("transport read exceeded requested bytes")
            data.extend(block)
    return bytes(data), size


class _RangeFile(io.RawIOBase):
    """Seek across the pinned object, but read only cached exact ranges."""

    def __init__(self, size, ranges):
        super().__init__()
        self.size = size
        self.ranges = ranges
        self.position = 0
        self.reads = []

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=io.SEEK_SET):
        base = {io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.size}[whence]
        position = base + offset
        if not 0 <= position <= self.size:
            raise SliceError("decoder seek outside object")
        self.position = position
        return position

    def readinto(self, buffer):
        start = self.position
        stop = min(self.size, start + len(buffer))
        if stop == start:
            return 0
        for offset, value in self.ranges:
            if offset <= start and stop <= offset + len(value):
                buffer[:stop - start] = value[start - offset:stop - offset]
                self.position = stop
                self.reads.append((start, stop))
                return stop - start
        raise SliceError(f"decoder requested uncached bytes [{start}, {stop})")


def _column_ranges(metadata, ordinal, footer_start):
    if not 0 <= ordinal < metadata.num_row_groups:
        raise SliceError("invalid row group ordinal")
    spans = []
    selected = {}
    for group_index in range(metadata.num_row_groups):
        row_group = metadata.row_group(group_index)
        for column_index in range(row_group.num_columns):
            column = row_group.column(column_index)
            start = column.data_page_offset
            if column.has_dictionary_page:
                start = min(start, column.dictionary_page_offset)
            stop = start + column.total_compressed_size
            if column.file_path or not 4 <= start < stop <= footer_start:
                raise SliceError("invalid column chunk extent")
            spans.append((start, stop))
            name = column.path_in_schema
            if group_index == ordinal and name in COLUMNS:
                if name in selected:
                    raise SliceError("duplicate projected column")
                selected[name] = (start, stop)
    if set(selected) != set(COLUMNS):
        raise SliceError("projected columns not present")
    spans.sort()
    if any(first[1] > second[0] for first, second in zip(spans, spans[1:])):
        raise SliceError("overlapping column chunks")
    return [selected[name] for name in COLUMNS]


def read_projected_group(request, etag, ordinal, budget, *, expected_size=None, expected_chunks=None):
    """Return the fixture-compatible table and exact decoder intervals."""
    if not isinstance(etag, str) or not STRONG_ETAG.fullmatch(etag):
        raise SliceError("a pinned strong ETag is required")
    trailer, size = _read_range(request, budget, etag, -8, 0, metadata=True)
    if expected_size is not None and size != expected_size:
        raise SliceError("Parquet size differs from locator")
    footer_length = int.from_bytes(trailer[:4], "little")
    footer_start = size - 8 - footer_length
    if trailer[4:] != b"PAR1" or not 0 < footer_length <= MAX_FOOTER or footer_start < 4:
        raise SliceError("invalid Parquet trailer")
    header, _ = _read_range(request, budget, etag, 0, 4, total=size, metadata=True)
    if header != b"PAR1":
        raise SliceError("invalid Parquet header")
    footer, _ = _read_range(request, budget, etag, footer_start, size - 8, total=size, metadata=True)
    metadata = pq.read_metadata(pa.BufferReader(header + footer + trailer))
    ranges = _column_ranges(metadata, ordinal, footer_start)
    total_chunks = sum(stop - start for start, stop in ranges)
    if expected_chunks is not None and total_chunks != expected_chunks:
        raise SliceError("projected size differs from locator")
    if (
        total_chunks > budget.max_bytes - budget.reserved
        or len(ranges) > budget.max_requests - budget.requests
    ):
        raise SliceError("slice budget cannot cover projected chunks")
    cached = []
    for start, stop in ranges:
        data, _ = _read_range(request, budget, etag, start, stop, total=size)
        cached.append((start, data))
    stream = _RangeFile(size, cached)
    with pq.ParquetFile(stream, metadata=metadata, buffer_size=0, pre_buffer=False) as reader:
        batches = list(reader.iter_batches(row_groups=[ordinal], columns=COLUMNS, use_threads=False))
    full_schema = metadata.schema.to_arrow_schema()
    schema = pa.schema([full_schema.field(name) for name in COLUMNS])
    return pa.Table.from_batches(batches, schema=schema), tuple(stream.reads)

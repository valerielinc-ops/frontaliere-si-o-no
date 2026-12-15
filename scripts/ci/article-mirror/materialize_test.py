import hashlib
import io
import json
import tarfile
import unittest
from unittest.mock import patch

from materialize import canonical_tar, check_member, materialize

COMMIT = "a" * 40
SITEMAP = {"kind": "sitemap", "prefixes": ["/articoli-ticino/"]}
INDEX = {"kind": "index", "section": "canton-ti", "locale": "it"}


def pack(entries):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w") as archive:
        for name, body, kind in entries:
            info = tarfile.TarInfo(name)
            info.size = len(body)
            info.type = kind
            archive.addfile(info, io.BytesIO(body))
    return stream.getvalue()


class MirrorValidation(unittest.TestCase):
    def test_index_semantic_failures(self):
        for bad in [
            {},
            {"section": "canton-ti", "locale": "en", "count": 0, "articles": []},
            {"section": "canton-ti", "locale": "it", "count": 3, "articles": []},
            {"section": "canton-ti", "locale": "it", "count": 1, "articles": [{"id": "x", "title": "x", "date": "not a date"}]},
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                check_member(json.dumps(bad).encode(), INDEX, COMMIT)

    def test_sitemap_wrong_section(self):
        for path in ["https://example.com/articoli-ticino/", "https://frontaliereticino.ch/articoli-frontalieri/"]:
            body = f'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>{path}</loc></url></urlset>'.encode()
            with self.subTest(path=path), self.assertRaises(ValueError):
                check_member(body, SITEMAP, COMMIT)

    def test_rejects_sparse(self):
        body = pack([("index.json", b"{}", tarfile.GNUTYPE_SPARSE)])
        with self.assertRaisesRegex(ValueError, "Unexpected mirror member"):
            materialize(body, None, {"roles": {"index.json": INDEX}, "commit": COMMIT})

    def test_raw_headers_and_trailing_bytes_must_be_canonical(self):
        name = "index.json"
        doc = {"section": "canton-ti", "locale": "it", "count": 0, "articles": []}
        body = json.dumps(doc).encode()
        spec = {"roles": {name: INDEX}, "commit": COMMIT, "requireCanonical": True,
                "publicFileSha256": {name: hashlib.sha256(body).hexdigest()}}
        correct = canonical_tar({name: body})
        materialize(correct, None, spec)
        named = io.BytesIO()
        with tarfile.open(fileobj=named, mode="w", format=tarfile.PAX_FORMAT) as archive:
            member = tarfile.TarInfo(name)
            member.uname = "unexpected-owner"
            member.pax_headers = {"comment": "unexpected metadata"}
            member.size = len(body)
            archive.addfile(member, io.BytesIO(body))
        for wrong in [correct + b"unexpected trailing bytes", named.getvalue()]:
            with self.subTest(), self.assertRaisesRegex(ValueError, "Noncanonical"):
                materialize(wrong, None, spec)

    def test_cumulative_output_limit(self):
        index = json.dumps({"section": "canton-ti", "locale": "it", "count": 0, "articles": []}).encode()
        body = pack([("first.json", index, tarfile.REGTYPE), ("second.json", index, tarfile.REGTYPE)])
        with patch("materialize.MAX_BYTES", len(index) + 1):
            with self.assertRaisesRegex(ValueError, "Invalid cumulative mirror size"):
                materialize(body, None, {"roles": {"first.json": INDEX, "second.json": INDEX}, "commit": COMMIT})


if __name__ == "__main__":
    unittest.main()

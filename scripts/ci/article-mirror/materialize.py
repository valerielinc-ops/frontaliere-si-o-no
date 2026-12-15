"""Verify the digest-pinned public article projection before optional materialization."""
import hashlib
import io
import json
import pathlib
import re
import sys
import tarfile
import xml.etree.ElementTree as ET
from datetime import date, datetime
from urllib.parse import urlsplit

MAX_BYTES = 24 * 1024 * 1024
NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
LOCALES = {"it", "en", "de", "fr"}
XHTML = "{http://www.w3.org/1999/xhtml}"


def check_public_url(value, prefixes):
    url = urlsplit(value)
    if (url.scheme != "https" or url.netloc != "frontaliereticino.ch" or url.query or url.fragment
            or not url.path.endswith("/") or not any(url.path.startswith(p) for p in prefixes)):
        raise ValueError("Sitemap URL is outside the article section")


def check_member(body, role, commit):
    if role["kind"] == "sitemap":
        if b"<!DOCTYPE" in body or b"<!ENTITY" in body:
            raise ValueError("Unsupported sitemap markup")
        root = ET.fromstring(body.decode("utf-8"))
        if root.tag != NS + "urlset":
            raise ValueError("Invalid article sitemap")
        observed = set()
        for url in root:
            locs = url.findall(NS + "loc")
            if url.tag != NS + "url" or len(locs) != 1 or not locs[0].text:
                raise ValueError("Invalid sitemap entry")
            check_public_url(locs[0].text, role["prefixes"])
            observed.add(urlsplit(locs[0].text).path)
            for link in url.findall(XHTML + "link"):
                if link.get("rel") != "alternate" or link.get("href") is None:
                    raise ValueError("Invalid sitemap alternate")
                check_public_url(link.get("href"), role["prefixes"])
                observed.add(urlsplit(link.get("href")).path)
        return observed

    doc = json.loads(body.decode("utf-8"))
    if not isinstance(doc, dict):
        raise ValueError("Expected article JSON object")
    if role["kind"] in ("manifest", "slugs"):
        if doc.get("commit") != commit:
            raise ValueError("Incompatible article configuration revision")
        if role["kind"] == "slugs" and not all(isinstance(doc.get(k), dict) for k in ("blog", "swiss", "cantons")):
            raise ValueError("Invalid slug tables")
        if role["kind"] == "slugs":
            if "cantons" in role and set(doc["cantons"]) != set(role["cantons"]):
                raise ValueError("Invalid canton slug table inventory")
            for table in [doc["blog"], doc["swiss"], *doc["cantons"].values()]:
                if not isinstance(table, dict):
                    raise ValueError("Invalid nested slug table")
                for article_id, locales in table.items():
                    if (not article_id or not isinstance(locales, dict) or not locales or not set(locales) <= LOCALES
                            or any(not isinstance(slug, str) or not slug or slug in (".", "..")
                                   or re.search(r"[\\/\s%?#\x00-\x1f\x7f]", slug) for slug in locales.values())):
                        raise ValueError("Invalid localized slug row")
        return doc

    rows = doc.get("articles")
    if (doc.get("section") != role["section"] or doc.get("locale") != role["locale"]
            or not isinstance(rows, list) or type(doc.get("count")) is not int or doc["count"] != len(rows)):
        raise ValueError("Article index has wrong locale, section or count")
    ids = set()
    for row in rows:
        if not isinstance(row, dict) or any(not isinstance(row.get(k), str) or not row[k].strip()
                                            for k in ("id", "title", "date")) or row["id"] in ids:
            raise ValueError("Invalid article index row")
        published = row["date"]
        if len(published) == 10:
            date.fromisoformat(published)
        elif datetime.fromisoformat(published.replace("Z", "+00:00")).tzinfo is None:
            raise ValueError("Article timestamp lacks a time zone")
        ids.add(row["id"])
    return ids


def canonical_tar(bodies):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as archive:
        for name, body in sorted(bodies.items()):
            member = tarfile.TarInfo(name)
            member.size = len(body)
            member.mode = 0o444
            archive.addfile(member, io.BytesIO(body))
    return stream.getvalue()


def materialize(archive_bytes, output, spec):
    roles = spec["roles"]
    proof = spec.get("publicFileSha256")
    if proof is not None and set(proof) != set(roles):
        raise ValueError("Incomplete independent file evidence")
    bodies = {}
    parsed = {}
    total = 0
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:") as archive:
        for member in archive:
            if (member.name not in roles or member.name in bodies
                    or member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE) or member.issparse()):
                raise ValueError("Unexpected mirror member")
            if member.size <= 0 or member.size > MAX_BYTES - total:
                raise ValueError("Invalid cumulative mirror size")
            total += member.size
            body = archive.extractfile(member).read()
            if len(body) != member.size:
                raise ValueError("Truncated mirror member")
            if proof is not None and hashlib.sha256(body).hexdigest() != proof[member.name]:
                raise ValueError("Projection differs from independent public evidence")
            if member.name == "manifest.json" and hashlib.sha256(body).hexdigest() != spec["manifestSha256"]:
                raise ValueError("Article API manifest digest does not match the approved pin")
            parsed[member.name] = check_member(body, roles[member.name], spec["commit"])
            bodies[member.name] = body
    if set(roles) != set(bodies):
        raise ValueError("Incomplete mirror inventory")
    if spec.get("requireCanonical") and canonical_tar(bodies) != archive_bytes:
        raise ValueError("Noncanonical projection archive")
    if output is not None:
        for name, body in bodies.items():
            dest = output / name
            dest.parent.mkdir(exist_ok=True)
            with dest.open("xb") as destination:
                destination.write(body)

    coverage = {}
    if spec.get("verifyCoverage"):
        slugs = parsed["slugs.json"]
        sections = {"frontaliere": slugs["blog"], "svizzera": slugs["swiss"], **slugs["cantons"]}
        for name, role in roles.items():
            if role["kind"] != "index":
                continue
            section, locale = role["section"], role["locale"]
            table = sections[section]
            candidates = parsed[name]
            indexable = parsed[role["sitemap"]]
            count = 0
            for article_id in candidates:
                slug = table.get(article_id, {}).get(locale)
                if slug and role["prefix"] + slug + "/" in indexable:
                    count += 1
            coverage.setdefault(section, {})[locale] = count
    return coverage


if __name__ == "__main__":
    try:
        destination = None if sys.argv[1] == "-" else pathlib.Path(sys.argv[1])
        spec = json.loads(sys.argv[2])
        archive = sys.stdin.buffer.read(MAX_BYTES + 1)
        if len(archive) > MAX_BYTES:
            raise ValueError("Mirror exceeds input limit")
        print(json.dumps(materialize(archive, destination, spec)))
    except (ValueError, TypeError, KeyError, ET.ParseError, OSError, EOFError, tarfile.TarError):
        sys.exit("Article mirror failed file-level validation")

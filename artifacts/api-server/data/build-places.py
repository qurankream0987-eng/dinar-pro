"""Builds places-jo.tsv.gz from Overture Maps places (open data, no key). Run by hand about twice a year:
    python3 -m venv v && v/bin/pip install pyarrow && v/bin/python build-places.py 2026-12-16.0 places-jo.tsv.gz
Only the parts of the release that touch Jordan are read (about 100 MB)."""
import gzip, io, re, sys, urllib.request
import pyarrow.compute as pc
import pyarrow.parquet as pq

RELEASE, TARGET = sys.argv[1], sys.argv[2]
BASE = "https://overturemaps-us-west-2.s3.amazonaws.com/"
COUNTRY, (X0, X1, Y0, Y1) = "JO", (34.88, 39.31, 29.18, 33.38)
MIN_CONFIDENCE = 0.6
LEFT_OUT = {"geographic_entities"}


class Remote(io.RawIOBase):
    def __init__(self, url, size): self.url, self.size, self.at = url, size, 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.at
    def seek(self, offset, whence=0):
        self.at = {0: offset, 1: self.at + offset, 2: self.size + offset}[whence]
        return self.at
    def read(self, count=-1):
        count = self.size - self.at if count < 0 else count
        if not count: return b""
        request = urllib.request.Request(self.url, headers={"Range": f"bytes={self.at}-{self.at + count - 1}"})
        data = urllib.request.urlopen(request, timeout=60).read()
        self.at += len(data)
        return data


def clean(value, limit): return re.sub(r"\s+", " ", value or "").strip()[:limit]


listing = urllib.request.urlopen(f"{BASE}?list-type=2&prefix=release/{RELEASE}/theme=places/type=place/", timeout=60).read().decode()
rows = []
for key, size in re.findall(r"<Key>([^<]+)</Key>.*?<Size>(\d+)</Size>", listing, re.S):
    file = pq.ParquetFile(Remote(BASE + key, int(size)))
    column = {file.metadata.schema.column(i).path: i for i in range(file.metadata.num_columns)}
    for group in range(file.metadata.num_row_groups):
        stats = lambda name: file.metadata.row_group(group).column(column[name]).statistics
        x, y = stats("bbox.xmin"), stats("bbox.ymin")
        if x.max < X0 or x.min > X1 or y.max < Y0 or y.min > Y1: continue
        table = file.read_row_group(group, columns=["bbox", "names", "taxonomy", "confidence", "websites", "phones", "addresses", "operating_status"])
        for place in table.filter(pc.greater_equal(table["confidence"], MIN_CONFIDENCE)).to_pylist():
            address = next((a for a in place["addresses"] or [] if a.get("country") == COUNTRY), None)
            kinds = (place["taxonomy"] or {}).get("hierarchy") or []
            if not address or not kinds or kinds[0] in LEFT_OUT or (place["operating_status"] or "open") != "open": continue
            phone = re.sub(r"\D", "", (place["phones"] or [""])[0])
            site = next((w for w in place["websites"] or [] if w.startswith("https://") and len(w) <= 120), "")
            street = clean(address.get("freeform"), 90)
            if not phone and not street: continue
            rows.append((clean(place["names"]["primary"], 80), kinds[-1], f"{place['bbox']['ymin']:.5f}", f"{place['bbox']['xmin']:.5f}",
                         phone if 8 <= len(phone) <= 15 else "", clean(site, 120), street, clean(address.get("locality"), 40), f"{place['confidence']:.2f}"))
rows = sorted({(r[0], r[4] or r[6]): r for r in rows if r[0]}.values())
with gzip.GzipFile(TARGET, "wb", mtime=0) as out:
    out.write(f"#{COUNTRY}\t{RELEASE}\n".encode() + "\n".join("\t".join(r) for r in rows).encode())
print(len(rows), "places")

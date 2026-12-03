#!/usr/bin/env python3
"""Leonida Atlası için yaklaşık bölge sınırlarını üretir: site/data/bolgeler.json

Kullanım:
    python3 tools/bolgeler.py [onizleme.png]

Hazır bir sınır verisi yok. Sınırlar, GTADB.ORG binalarının taşıdığı semt,
kasaba ve ilçe etiketlerinden türetilir: karadaki her nokta, çevresindeki
etiketli binaların çoğunluğuna göre bir bölgeye atanır. Sonuç resmî sınır
değil, topluluk verisine dayalı bir tahmindir.

Gerekenler: numpy, scipy, pillow, shapely, contourpy (matplotlib ile gelir).
"""
import collections
import json
import os
import re
import sys

import contourpy
import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree
from shapely.geometry import Polygon
from shapely.ops import polylabel

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CELL = 16          # metre
HALF = 16384
N = 2 * HALF // CELL
COUNTIES = ["Vice-Dale County", "Kelly County", "Leonard County", "Mariana County", "Lummox County"]
CITIES = ("Vice City", "Vice Beach")
STREET = re.compile(r"&|\b(Ave|St|Dr|Blvd|Ct|Cir|Cswy|Ln|Rd|Pkwy|Cr|Route|Lot|Mid)\b|^(I|US|SR)-\d+|^\d+$|^$")
FIX = {"Vice CIty": "Vice City", "Vice Veach": "Vice Beach", "Stafish Island": "Starfish Island",
       "Salton Vice City": "Salton", "Decor District": "Vice Decor District",
       "Port Gellhorn International Raceway": "Gellhorn International Raceway"}
MIN_HOOD, MIN_PLACE = 12, 7


def parse(label):
    parts = [FIX.get(p.strip(), p.strip()) for p in label.split(",")]
    parts = [p for p in parts if not STREET.search(p)]
    out = []
    for p in parts:                       # "Little Cuba, Vice City, Vice City"
        if not out or out[-1] != p:
            out.append(p)
    return out


def land_mask():
    z, n = 2, 16
    img = Image.new("RGB", (n * 256, n * 256))
    have = Image.new("L", (n * 256, n * 256))
    for r in range(n):
        for c in range(n):
            path = os.path.join(ROOT, "site", "tiles", str(z), f"{z},{r},{c}.jpg")
            if os.path.exists(path):
                img.paste(Image.open(path), (c * 256, r * 256))
                have.paste(255, (c * 256, r * 256, c * 256 + 256, r * 256 + 256))
    a = np.asarray(img).astype(int)
    water = (a[..., 2] - a[..., 0] > 70) & (a[..., 2] >= a[..., 1])
    land = ~water & (np.asarray(have) > 0)
    land = np.asarray(Image.fromarray((land * 255).astype(np.uint8)).resize((N, N), Image.BILINEAR)) > 127
    land = ndimage.binary_opening(land, iterations=1)
    land = ndimage.binary_closing(land, iterations=6)       # kanalları ve dar koyları kapat
    return land                                                # satır 0 = kuzey


def main():
    src = json.load(open(os.path.join(ROOT, "data-kaynak", "places.json"), encoding="utf-8"))
    pts = [(p["x"], p["y"], parse(p["area"])) for p in src["items"] if p["source"] == "gtadb" and p.get("area")]
    pts = [(x, y, parts) for x, y, parts in pts if parts and parts != ["Leonida"]]

    hood_count = collections.Counter(parts[-2] for _, _, parts in pts if len(parts) > 1 and parts[-1] in CITIES)
    hoods = {h: n for h, n in hood_count.items() if n >= MIN_HOOD}
    hood_city = {}
    for _, _, parts in pts:
        if len(parts) > 1 and parts[-1] in CITIES and parts[-2] in hoods:
            hood_city.setdefault(parts[-2], collections.Counter())[parts[-1]] += 1
    hood_city = {h: c.most_common(1)[0][0] for h, c in hood_city.items()}

    rows = []                                   # x, y, yer, semt
    for x, y, parts in pts:
        if parts[-1] == "Leonida":
            parts = parts[:-1]
        if parts[-1] in COUNTIES and len(parts) > 1:
            parts = parts[:-1]
        place, hood = parts[-1], None
        if place in hood_city:                  # "La Perle" tek başına yazılmış
            place, hood = hood_city[place], place
        elif place in CITIES and len(parts) > 1 and parts[-2] in hoods:
            hood = parts[-2]
        rows.append([x, y, place, hood])

    place_count = collections.Counter(r[2] for r in rows)
    xy = np.array([(r[0], r[1]) for r in rows], float)
    county_idx = [i for i, r in enumerate(rows) if r[2] in COUNTIES]
    ctree = cKDTree(xy[county_idx])
    parent = {}
    for place in place_count:
        if place in COUNTIES:
            continue
        idx = [i for i, r in enumerate(rows) if r[2] == place]
        _, near = ctree.query(xy[idx], k=5)
        votes = collections.Counter(rows[county_idx[j]][2] for j in near.ravel())
        parent[place] = votes.most_common(1)[0][0]
    print("yer → ilçe:")
    for place, county in sorted(parent.items(), key=lambda kv: (kv[1], -place_count[kv[0]])):
        print(f"  {county:18s} {place_count[place]:4d}  {place}")

    def label(r, level):
        place, hood = r[2], r[3]
        county = place if place in COUNTIES else parent[place]
        if level == 0:
            return county
        if place not in COUNTIES and place_count[place] < MIN_PLACE:
            return county
        if level == 2 and place in CITIES:
            return hood                         # semtsiz şehir etiketleri komşu semte bırakılır
        return place

    land = land_mask()
    near_land = ndimage.gaussian_filter(land.astype(np.float32), 7) > 0.15   # ~150 m kıyı payı, yumuşak
    ys, xs = np.nonzero(near_land)
    cells = np.column_stack([xs * CELL - HALF + CELL / 2, HALF - ys * CELL - CELL / 2])

    palette, levels, preview = 7, [], []
    for level in range(3):
        names = [label(r, level) for r in rows]
        keep = [i for i, n in enumerate(names) if n]
        ids = sorted(set(names[i] for i in keep))
        tree = cKDTree(xy[keep])
        dist, near = tree.query(cells, k=9, distance_upper_bound=6000, workers=-1)
        code = np.array([ids.index(names[i]) for i in keep] + [-1])
        votes = code[near]                                      # eksik komşu → -1
        weight = np.where(np.isfinite(dist), 1 / (dist + 150), 0)
        score = np.zeros((len(cells), len(ids)), np.float32)
        for k in range(votes.shape[1]):
            ok = votes[:, k] >= 0
            np.add.at(score, (np.nonzero(ok)[0], votes[ok, k]), weight[ok, k])
        best = np.where(score.max(1) > 0, score.argmax(1), -1)
        grid = np.full((N, N), -1, np.int16)
        grid[ys, xs] = best

        sigma = (10, 5, 3)[level]
        top = np.full((N, N), 0.02, np.float32)
        win = np.full((N, N), -1, np.int16)
        for i in range(len(ids)):                               # yumuşat, yeniden en güçlüyü seç
            f = ndimage.gaussian_filter((grid == i).astype(np.float32), sigma)
            win[f > top] = i
            np.maximum(top, f, out=top)
        win[~near_land] = -1

        min_area = (400000, 60000, 30000)[level]
        shapes = []
        xs_axis = np.arange(N) * CELL - HALF + CELL / 2
        ys_axis = HALF - np.arange(N) * CELL - CELL / 2
        for i, name in enumerate(ids):
            mask = ndimage.gaussian_filter((win == i).astype(np.float32), 1.2)
            gen = contourpy.contour_generator(xs_axis, ys_axis, mask, fill_type="OuterOffset")
            polys = []
            for ring, offsets in zip(*gen.filled(0.5, 2)):
                parts = [ring[offsets[k]:offsets[k + 1]] for k in range(len(offsets) - 1)]
                poly = Polygon(parts[0], [h for h in parts[1:] if Polygon(h).area > min_area / 4])
                poly = poly.buffer(0).simplify(7)
                for g in getattr(poly, "geoms", [poly]):
                    if g.area >= min_area:
                        polys.append(g)
            if not polys:
                continue
            polys.sort(key=lambda g: -g.area)
            spot = polylabel(polys[0], 20)
            shapes.append({"name": name, "polys": polys, "at": [round(spot.x), round(spot.y)],
                           "area": sum(g.area for g in polys)})
        # komşular farklı renk alsın
        shapes.sort(key=lambda s: -s["area"])
        fat = [ndimage.binary_dilation(win == ids.index(s["name"]), iterations=4) for s in shapes]
        for a, s in enumerate(shapes):
            used = {shapes[b]["color"] for b in range(a) if (fat[a] & fat[b]).any()}
            s["color"] = next((c for c in range(palette) if c not in used), a % palette)
        del fat
        levels.append([[s["name"], s["color"], s["at"], round(s["area"] / 1e6, 2),
                        [[[c for x, y in ring.coords for c in (round(x), round(y))]
                          for ring in [g.exterior, *g.interiors]] for g in s["polys"]]] for s in shapes])
        preview.append(win)
        print(f"düzey {level}: {len(shapes)} bölge, {sum(len(r) for s in levels[-1] for p in s[4] for r in p) // 2} köşe")

    out = {"note": "GTADB.ORG bina etiketlerinden türetilmiş yaklaşık sınırlar; resmî değildir.",
           "source": "GTA VI Landmarks Data (CC BY 4.0) — https://map.gtadb.org", "levels": levels}
    path = os.path.join(ROOT, "site", "data", "bolgeler.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{path}: {os.path.getsize(path) / 1024:.0f} kB")

    if len(sys.argv) > 1:
        rng = np.random.default_rng(4)
        colors = rng.integers(60, 255, (400, 3)).astype(np.uint8)
        tiles = [Image.fromarray(np.where((w >= 0)[..., None], colors[w % 400], np.where(land[..., None], 90, 20)).astype(np.uint8))
                 .crop((300, 380, 1300, 1620)) for w in preview]
        sheet = Image.new("RGB", (sum(t.width for t in tiles), tiles[0].height))
        for k, t in enumerate(tiles):
            sheet.paste(t, (k * t.width, 0))
        sheet.save(sys.argv[1])


if __name__ == "__main__":
    main()

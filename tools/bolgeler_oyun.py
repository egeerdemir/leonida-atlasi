#!/usr/bin/env python3
"""Oyun içi haritadan izlenen bölge sınırlarını siteye aktarır: site/data/bolgeler.json

Kullanım:
    python3 tools/bolgeler_oyun.py

Kaynak: data-kaynak/bolge-yuzleri.npz. Bu dosya, oyunun harita ekranından alınan üç
ekran kaydındaki beyaz bölge çizgilerinin harita karolarına oturtulmasıyla elde
edilen yüz (bölge) rasteridir (4 m/piksel). Çizginin kayıtta eksik kaldığı kısa
aralıklar otomatik kapatıldı; adlar oyundaki etiketlerden ve GTADB yer etiketlerinden
elle eşlendi. Kayıtta sınırı görünmeyen bölgeler burada yoktur.

Gerekenler: numpy, opencv-python.
"""
import json
import os

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# yüz numarası → ad. Birden çok numara aynı adı alırsa birleştirilir.
NAMES = {
    83: "Shoeless Keys",
    2: "Featherstone Islands",
    3: "Hyde Island",
    4: "Bonanza",
    5: "Saint Attaway Islands",
    6: "Frampton Islands",
    7: "Moreau",
    8: "East Lummox County",
    9: "Kalaga National Park",
    10: "South West Lummox County",
    11: "Zephyr Islands",
    12: "Millport",
    13: "Grayson",
    14: "South West Lummox County",
    15: "Little Hardin Island",
    16: "Richard Barebone State Park",
    17: "North Leonard County",
    18: "Waning Sands",
    19: "Manifest Canyon",
    20: "North Kelly County",
    21: "Draper Island",
    22: "Frogswater",
    23: "Ambrosia",
    24: "Port Gellhorn",
    25: "Belville",
    26: "Gellhorn International Raceway",
    27: "Sandbars",
    28: "Wild Hog Point",
    29: "Emerald Springs",
    30: "Washington Beach",
    31: "Leaf Links",
    32: "South Leonard County",
    33: "Crude Islands",
    34: "Vice Decor District",
    35: "Buckskin Swamp",
    36: "Bayside",
    37: "La Perle",
    38: "Balsero",
    39: "Rialto Islands",
    40: "Ocean Beach",
    41: "Belpoint",
    42: "North Mariana County",
    43: "Rockridge",
    44: "Crosstown",
    45: "Capri",
    46: "Waxman Island",
    47: "Starfish Island",
    48: "Downtown",
    49: "West Vice-Dale County",
    50: "Little Cuba",
    51: "Waxman Island",
    52: "Port Vice City",
    53: "Salton",
    54: "Bobcat Key",
    55: "Salton",
    57: "Tequesta",
    58: "Tequesta Retreat",
    59: "Dalton Island",
    60: "Gloriana Key",
    61: "Grassrivers",
    62: "Catalan Key",
    63: "South Vice-Dale County",
    64: "Southside",
    65: "Hamlet",
    66: "Watson Bay",
    67: "Corsair Key",
    68: "Corsair Key",
    69: "Corsair Key",
    70: "Riquezas Keys",
    71: "Key Lento",
    72: "Mile Zero Air Station",
    73: "Permit Keys",
    74: "Maroon Key",
    75: "Mile Zero Air Station",
    76: "Abismo Key",
    77: "Stockyard",
    78: "Southwind",
    80: "South Kelly County",
    81: "Vice City International Airport",
    82: "Peacock Bay",
}
PALETTE = 7


def main():
    src = np.load(os.path.join(ROOT, "data-kaynak", "bolge-yuzleri.npz"))
    lab, x0, y1, mpp = src["lab"], float(src["x0"]), float(src["y1"]), float(src["mpp"])
    names = sorted(set(NAMES.values()))
    reg = np.zeros(lab.shape, np.int32)
    for face, name in NAMES.items():
        reg[lab == face] = names.index(name) + 1

    shapes = []
    for i, name in enumerate(names, 1):
        mask = (reg == i).astype(np.uint8)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        cs, hier = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        polys, area = [], 0.0
        for k, c in enumerate(cs):
            if hier[0][k][3] != -1 or cv2.contourArea(c) * mpp * mpp < 20000:
                continue
            rings = [c]
            h = hier[0][k][2]
            while h != -1:
                if cv2.contourArea(cs[h]) * mpp * mpp > 20000:
                    rings.append(cs[h])
                h = hier[0][h][0]
            area += cv2.contourArea(c) - sum(cv2.contourArea(r) for r in rings[1:])
            polys.append([[v for x, y in cv2.approxPolyDP(r, 1.6, True)[:, 0, :]
                           for v in (round(x0 + x * mpp), round(y1 - y * mpp))] for r in rings])
        dist = cv2.distanceTransform(np.pad(mask, 1), cv2.DIST_L2, 5)[1:-1, 1:-1]
        py, px = np.unravel_index(dist.argmax(), dist.shape)
        shapes.append({"name": name, "polys": polys, "at": [round(x0 + px * mpp), round(y1 - py * mpp)],
                       "area": area * mpp * mpp, "fat": cv2.dilate(mask, np.ones((9, 9), np.uint8)) > 0})

    order = sorted(range(len(shapes)), key=lambda k: -shapes[k]["area"])     # komşular farklı renk alsın
    for n, a in enumerate(order):
        used = {shapes[b]["color"] for b in order[:n] if (shapes[a]["fat"] & shapes[b]["fat"]).any()}
        shapes[a]["color"] = next((c for c in range(PALETTE) if c not in used), n % PALETTE)
    level = [[s["name"], s["color"], s["at"], round(s["area"] / 1e6, 2), s["polys"]] for s in (shapes[k] for k in order)]

    out = {"note": "Oyun içi harita ekranındaki bölge çizgilerinden izlendi; kayıtta sınırı görünmeyen bölgeler yok.",
           "source": "Oyun içi harita ekran kaydı (kullanıcı) + GTA VI Map Tiles (CC BY 4.0) — https://map.gtadb.org",
           "levels": [level, level, level]}
    path = os.path.join(ROOT, "site", "data", "bolgeler.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(level)} bölge, {sum(len(r) for s in level for p in s[4] for r in p) // 2} köşe, {os.path.getsize(path) / 1024:.0f} kB")


if __name__ == "__main__":
    main()

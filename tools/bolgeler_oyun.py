#!/usr/bin/env python3
"""Oyun içi haritadan izlenen bölge sınırlarını siteye aktarır: site/data/bolgeler.json

Kullanım:
    python3 tools/bolgeler_oyun.py

Kaynak: data-kaynak/bolge-yuzleri.npz. Bu dosya, oyunun harita ekranından alınan iki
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
    2: "Featherstone Islands", 3: "Hyde Island", 4: "Bonanza", 5: "Saint Attaway Islands",
    6: "Moreau", 8: "Zephyr Islands", 9: "Grayson", 7: "South West Lummox County",
    10: "South West Lummox County", 11: "Little Hardin Island", 12: "Richard Barebone State Park",
    13: "North Leonard County", 14: "Waning Sands", 15: "Manifest Canyon", 16: "North Kelly County",
    17: "Draper Island", 18: "Frogswater", 19: "Ambrosia", 20: "Port Gellhorn", 21: "Belville",
    22: "Gellhorn International Raceway", 23: "Sandbars", 24: "Wild Hog Point", 25: "Emerald Springs",
    26: "Washington Beach", 27: "Leaf Links", 28: "South Leonard County", 29: "Crude Islands",
    30: "Vice Decor District", 32: "Bayside", 33: "La Perle", 34: "Balsero", 35: "Rialto Islands",
    36: "Ocean Beach", 37: "Belpoint", 38: "Rockridge", 39: "Crosstown", 40: "Waxman Island",
    44: "Waxman Island", 41: "Starfish Island", 42: "Downtown", 43: "Little Cuba",
    45: "Vice City International Airport", 46: "Port Vice City", 47: "Bobcat Key", 48: "Salton",
    49: "Salton", 50: "Tequesta", 51: "Tequesta Retreat", 52: "Dalton Island", 53: "Gloriana Key",
    54: "Catalan Key", 55: "South Vice-Dale County", 56: "Peacock Bay", 57: "Southside", 58: "Hamlet",
    59: "Watson Bay", 60: "Corsair Key", 61: "Corsair Key", 62: "Corsair Key", 63: "Corsair Key",
    64: "Corsair Key", 65: "Riquezas Keys", 66: "Key Lento", 67: "Mile Zero Air Station",
    70: "Mile Zero Air Station", 68: "Permit Keys", 69: "Maroon Key", 71: "Abismo Key",
    72: "Stockyard", 73: "Southwind",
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

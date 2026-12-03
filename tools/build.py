#!/usr/bin/env python3
"""Leonida Atlası için karo ve konum verisini site/ klasörüne hazırlar.

Kullanım:
    python3 tools/build.py <gtadb-klonu> <places.json>

    <gtadb-klonu>  https://github.com/rolux/gtadb.org deposunun yerel kopyası
                   (git sparse-checkout set maps/tiles/6/day yeterli)
    <places.json>  https://gta6help.com/map/data/places.json dosyasının kopyası

Karolar değiştirilmeden kopyalanır; yedi düzeyin (z0–z6) tamamı alınır.
Barındırma sınırı dar olursa Z6_RADIUS ile en yakın düzey, yalnızca bir
konumun o kadar metre çevresindeki karolarla sınırlanabilir.
"""
import base64
import json
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
Z6_RADIUS = None  # metre; None = z6'nın tamamı

GROUPS = {
    "Landmarks": "Şehir ve yapılar",
    "Food and drink": "Yeme içme",
    "Shops and services": "Dükkân ve hizmet",
    "Clothing and shoe stores": "Giyim",
    "Cars and travel": "Araç ve ulaşım",
    "Activities": "Etkinlikler",
    "Stunts and races": "Akrobasi ve yarış",
    "Crime": "Suç",
    "Collectibles": "Koleksiyon",
    "Collectible cards": "Koleksiyon kartları",
}

CATEGORIES = {
    "arcade": "Atari makineleri", "basketball": "Basket potaları", "car-meets": "Araba buluşmaları",
    "easter-eggs": "Sürprizler ve gizemler", "fishing": "Balık tutma noktaları", "golf": "Golf sahaları",
    "gyms": "Spor salonları", "mini-golf": "Mini golf", "pool": "Bilardo masaları",
    "random-events": "Rastgele olaylar", "shooting-ranges": "Atış poligonları",
    "bus-stops": "Otobüs durakları", "car-washes": "Oto yıkama", "contact-cars": "Randy, Moses ve Wyman için arabalar",
    "ev-chargers": "Elektrikli araç şarjı", "ferry-terminals": "Feribot iskeleleri", "garages": "Garajlar",
    "gas-stations": "Benzin istasyonları", "mod-shops": "Modifiye dükkânları", "pay-n-spray": "Pay 'n' Spray",
    "standout-vehicles": "Dikkat çeken araçlar", "train-stations": "Tren istasyonları",
    "casual-street": "Günlük ve sokak giyimi", "footwear": "Ayakkabı", "formal": "Resmî giyim",
    "souvenir-swimwear": "Hediyelik ve plaj giyimi", "sportswear": "Spor giyim", "thrift": "İkinci el giyim",
    "cards-amhero": "Kart: Right Wing America's Hero", "cards-bywrestling": "Kart: Backyard Wrestling",
    "cards-clubfutbol": "Kart: Vice City Club de Futbol", "cards-corkers": "Kart: Los Santos Corkers",
    "cards-delights": "Kart: Delights dansçıları", "cards-eduni": "Kart: Ed Comics Universe",
    "cards-flamingos": "Kart: Vice City Flamingos", "cards-hooker": "Kart: America's Next Top Hooker",
    "cards-jack-of-hearts": "Kart: Jack of Hearts dansçıları", "cards-manatees": "Kart: Vice City Manatees",
    "cards-narcos": "Kart: Vice City Narcos", "cards-nine1nine": "Kart: NINE1NINE dansçıları",
    "cards-panic": "Kart: Los Santos Panic", "cards-penetrators": "Kart: Liberty City Penetrators",
    "cards-pounders": "Kart: Los Santos Pounders", "cards-ratface": "Kart: The Legends of Ratface",
    "cards-swingers": "Kart: Liberty City Swingers", "cards-wrath": "Kart: Liberty City Wrath",
    "ahol-street-art": "Ahol sokak sanatı", "book-swaps": "Kitap takas kutuları",
    "cocaine-flamingos": "Kokain flamingoları", "doubloons": "Altın sikkeler",
    "kenton-treasures": "Kenton'ın hazineleri", "luxury-watches": "Lüks saatler",
    "meditations": "Meditasyon noktaları", "meteorites": "Meteor parçaları", "murals": "1010 duvar resimleri",
    "playlists": "Özel çalma listeleri", "reading": "Dergi, kitap ve çizgi roman",
    "scoop-containers": "SCOOP konteynerleri", "style-magazines": "Stil dergileri",
    "tattoo-magazines": "Dövme dergileri", "underwater": "Su altı keşifleri", "waink-scans": "WAiNK taramaları",
    "banks": "Bankalar", "contacts": "Bağlantılar", "criminal-compounds": "Suç örgütü yerleşkeleri",
    "illegal-operations": "Yasadışı işler", "jewelry-stores": "Kuyumcular", "pawn-shops": "Rehinciler",
    "payday-loans": "Hızlı kredi dükkânları", "safes": "Kasalar", "towable-atms": "Çekilebilir ATM'ler",
    "bars-clubs": "Barlar ve kulüpler", "cafes": "Kafe ve paket servis", "fast-food": "Fast food",
    "street-food": "Sokak lezzetleri ve büfeler",
    "airports": "Havaalanları", "landmark-named": "Adı olan yapılar", "landmark-real": "Gerçek hayattan yerler",
    "landmark-unnamed": "Adsız binalar", "marinas": "Marinalar",
    "public-services": "Polis, hastane ve cezaevi", "safehouses": "Güvenli evler", "sights": "Görülecek yerler",
    "atms": "ATM'ler", "barbers": "Kuaför ve güzellik", "convenience-stores": "Marketler",
    "electronics": "Elektronik mağazaları", "gun-stores": "Silah dükkânları", "liquor-stores": "İçki dükkânları",
    "tattoos": "Dövmeciler",
    "base-jumps": "BASE atlayışları", "drone-races": "Top Fun dron yarışları", "knife-flights": "Bıçak sırtı uçuşlar",
    "race-challenges": "Yarış meydan okumaları", "races": "Yarışlar", "stunt-jumps": "Akrobatik atlayışlar",
    "under-the-bridge": "Köprü altı uçuşları",
}

NOTES = {"Approximate position": "Yaklaşık konum", "Ultimate Edition owners only": "Yalnızca Ultimate Edition sahipleri için"}


def main():
    repo, places_path = sys.argv[1], sys.argv[2]
    tiles_src = os.path.join(repo, "maps", "tiles", "6", "day")
    src = json.load(open(places_path, encoding="utf-8"))
    items = src["items"]

    # --- konumlar ---------------------------------------------------------
    group_ids = list(GROUPS)
    cat_ids, cats = {}, []
    out = []
    for p in items:
        slug = p["category"]
        if slug not in cat_ids:
            cat_ids[slug] = len(cats)
            cats.append([slug, CATEGORIES.get(slug, p["categoryName"]), p["categoryName"],
                         group_ids.index(p["group"]), 0])
        cats[cat_ids[slug]][4] += 1
        note = p.get("note") or ""
        out.append([p["key"], p["name"], cat_ids[slug], p["x"], p["y"],
                    p.get("area") or p.get("near") or "", NOTES.get(note, note.replace("Code ", "Kasa kodu: ")), p.get("realPlace") or "",
                    {"gtavimap": 0, "gtadb": 1, "gta6help": 2}[p["source"]]])
    missing = [c[0] for c in cats if c[0] not in CATEGORIES]
    if missing:
        print("Türkçe adı eksik kategoriler:", missing)
    os.makedirs(os.path.join(SITE, "data"), exist_ok=True)
    data = {"updated": src["updated"], "count": len(out),
            "groups": [[g, GROUPS[g]] for g in group_ids], "categories": cats, "items": out}

    # --- karolar ----------------------------------------------------------
    tiles_dst = os.path.join(SITE, "tiles")
    shutil.rmtree(tiles_dst, ignore_errors=True)
    masks, total, size = {}, 0, 0
    wanted6 = set()
    for p in (items if Z6_RADIUS else []):
        c0 = int((p["x"] - Z6_RADIUS + 16384) // 128)
        c1 = int((p["x"] + Z6_RADIUS + 16384) // 128)
        r0 = int((16384 - p["y"] - Z6_RADIUS) // 128)
        r1 = int((16384 - p["y"] + Z6_RADIUS) // 128)
        for c in range(c0, c1 + 1):
            for r in range(r0, r1 + 1):
                wanted6.add((c, r))
    for z in range(7):
        n = 4 * 2 ** z
        bits = bytearray((n * n + 7) // 8)
        os.makedirs(os.path.join(tiles_dst, str(z)))
        for name in os.listdir(os.path.join(tiles_src, str(z))):
            if not name.endswith(".jpg"):
                continue
            _, r, c = (int(v) for v in name[:-4].split(","))  # z,satır,sütun
            if z == 6 and Z6_RADIUS and (c, r) not in wanted6:
                continue
            shutil.copyfile(os.path.join(tiles_src, str(z), name), os.path.join(tiles_dst, str(z), name))
            i = r * n + c
            bits[i >> 3] |= 1 << (i & 7)
            total += 1
            size += os.path.getsize(os.path.join(tiles_src, str(z), name))
        masks[z] = base64.b64encode(bytes(bits)).decode()
    data["tiles"] = masks
    with open(os.path.join(SITE, "data", "atlas.json"), "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(out)} konum, {len(cats)} kategori, {total} karo ({size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()

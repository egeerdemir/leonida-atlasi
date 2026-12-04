# Leonida Atlası

GTA VI'ın Leonida eyaleti için hayran yapımı, Türkçe, tarayıcıda çalışan etkileşimli harita.
Bağımlılığı yoktur: tek bir HTML, CSS ve JavaScript dosyası ile yerel karolardan oluşur.

**Canlı adres:** https://egeerdemir.github.io/leonida-atlasi/

Rockstar Games veya Take-Two Interactive ile bağlantısı yoktur.

Yayın GitHub Pages üzerinden: `site/` klasörü `gh-pages` dalına gönderilir (`git subtree push --prefix site origin gh-pages`).

## Özellikler

- Fare ve dokunmayla sürükleme, tekerlek ve iki parmakla yakınlaştırma, ataletli kaydırma
- Yedi yakınlaştırma düzeyi (en yakın: 0,5 m/piksel); yalnızca görünen karolar yüklenir ve bellekte tutulur
- 10.247 konum, 97 kategori; uzaktayken yakın işaretçiler gruplanır
- Arama, grup ve kategori filtreleri, konum ayrıntısı, paylaşılabilir bağlantı
- Vice City'ye tek tıkla gitme, haritayı sıfırlama, tarayıcıda saklanan yer imleri

## Yerelde çalıştırma

```bash
python3 -m http.server 4173 --directory site
```

Sonra tarayıcıda `http://localhost:4173` adresini aç.

## Veriyi yeniden üretme

```bash
git clone --depth 1 --filter=blob:none --sparse https://github.com/rolux/gtadb.org gtadb
git -C gtadb sparse-checkout set maps/tiles/6/day
curl -o data-kaynak/places.json https://gta6help.com/map/data/places.json
python3 tools/build.py gtadb data-kaynak/places.json
```

## Kaynaklar ve lisanslar

| İçerik | Kaynak | Koşul |
|---|---|---|
| Harita karoları (`site/tiles`) | GTA VI Map Tiles (CC BY 4.0) — https://map.gtadb.org, GTADB.ORG ve katkı verenler | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Karolar değiştirilmedi. |
| Binalar ve gerçek hayattaki karşılıkları | GTA VI Landmarks Data (CC BY 4.0) — https://map.gtadb.org | CC BY 4.0. Koordinatlar GTA6Help tarafından tam metreye yuvarlanmış. |
| Koleksiyonlar, etkinlikler, dükkânlar, yarışlar | [GTAVIMap by jeanropke](https://jeanropke.github.io/GTAVIMap/) | Veriler, oyunun sahiplerinin hakları saklı kalmak üzere yeniden kullanılabilir. |
| Giyim mağazaları, araba buluşmaları, birleştirilmiş veri dosyası | [GTA6Help harita verisi](https://gta6help.com/map/data/) | Atıf ve bağlantı ile serbest. |

Bu projede yapılan değişiklikler: kategori adları Türkçeye çevrildi, kayıtlar tek dosyada (`site/data/atlas.json`) birleştirildi.
Sitenin kendi kodu (`site/atlas.js`, `site/atlas.css`, `site/index.html`, `tools/build.py`) MIT lisanslıdır.

Grand Theft Auto, oyunun haritası ve içindeki adlar Take-Two Interactive ve Rockstar Games'e aittir.

## Bölge sınırları

`site/data/bolgeler.json`, `python3 tools/bolgeler_oyun.py` ile üretilir (numpy ve opencv-python gerekir). Sınırlar, oyunun harita ekranında bir bölgenin üstüne gelince çıkan beyaz çizgilerden izlendi: ekran kaydının kareleri harita karolarına oturtuldu, çizgiler birleştirilip `data-kaynak/bolge-yuzleri.npz` içindeki bölge rasterine çevrildi (4 m/piksel). Kayıtta kopuk kalan kısa aralıklar otomatik kapatıldı; kayıtta sınırı görünmeyen bölgeler yok. Adlar betikteki `NAMES` tablosunda, elle eşlendi.

Eski `tools/bolgeler.py` (GTADB etiketlerinden tahmin) artık kullanılmıyor.

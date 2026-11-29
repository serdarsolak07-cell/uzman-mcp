**Dil / Language:** **Türkçe** (bu sayfa) | [English](README.en.md)

# Uzman Master MCP

Alana özel (domain-specific), tak-çıkar bir **MCP toplayıcı kapısı**. Her uzmanlık alanı kendi sürecinde, kendi portunda ve kendi token'ıyla çalışır; arka planda kaç alt MCP olduğunu dışarıya belli etmez. Tek bir `master_analyze` çağrısı tüm kaynakları paralel toplar, normalize eder, kaynaklar arası çelişki/anomali/tazelik ve tek kaynakta kalan fırsatları çıkarır, doğrulanmış bir rapor döndürür. Ayar ve izleme için yerleşik bir **Web Kontrol Paneli** vardır.

```mermaid
flowchart LR
  AI["İstemci AI<br/>Capy · Claude · yerel ajan"] -->|"tek MCP kapısı<br/>/mcp"| M["Uzman Master MCP<br/>profil: futbol · port 7801"]
  UI["Web Kontrol Paneli<br/>/"] -.->|"ayar · durum · canlı log"| M
  M --> N["Normalizasyon"]
  N --> X["Çapraz kurgu motoru"]
  X --> R["Saf rapor"]
  M --- S1["Alt MCP · Alpha Bahis"]
  M --- S2["Alt MCP · Beta Exchange"]
  M --- S3["Alt MCP · Form Endeksi"]
  M --- S4["Alt MCP · ..."]
```

## Üç prensip, üç karşılık

| Hedef | Karşılığı |
| --- | --- |
| Konu bazlı izolasyon | Her profil ayrı süreç: `data/profiles/<ad>.json`, ayrı port, ayrı token, ayrı araç seti. Futbol profili finans profilinin bağlamını görmez. |
| Sistemden bağımsız kara kutu | Dışarıya **5 temiz araç** açılır; hangi istemci bağlanırsa bağlansın aynı MCP protokolü. Alt kaynakların sayısı, adı, taşıma tipi istemciyi ilgilendirmez. |
| Kod yazmadan yönetim | Panelden kaynak ekle/çıkar, API anahtarı gir, hedef aracı seç, port/token/CORS ayarla, durumu yeşil-kırmızı gör, analizi çalıştır. |

## Hızlı başlangıç

```bash
./install.sh                       # node sürümü + bağımlılıklar + ilk profil
npm start -- --profile default     # varsayılan profili başlat
npm run new-profile -- futbol --domain "futbol bahis analizi" --demo
npm start -- --profile futbol
```

Kurulum çıktısı panel adresini token'ıyla birlikte yazar:

```
Kontrol paneli: http://localhost:7801/?token=mcp_...
Streamable   : http://localhost:7801/mcp
SSE          : http://localhost:7801/sse
Yerel ağ     : http://192.168.1.99:7801/mcp
```

`--demo` ile oluşturulan profilde üç örnek alt MCP hazırdır (kasten çelişkili oranlar içerir, motorun ne yakaladığını görmek için). Gerçek kurulumda panelden silin.

## Panoya bağlanma

Panelde **Ağ & Erişim** sekmesi tüm adresleri ve token'ı kopyalanabilir şekilde verir. İstemci tarafında gereken tek şey adres + `Authorization: Bearer <token>`.

Claude Code / CLI:

```bash
claude mcp add --transport http uzman-futbol http://192.168.1.99:7801/mcp \
  --header "Authorization: Bearer mcp_..."
```

JSON tabanlı istemciler (uzak HTTP destekleyenler):

```json
{
  "mcpServers": {
    "uzman-futbol": {
      "url": "http://192.168.1.99:7801/mcp",
      "headers": { "Authorization": "Bearer mcp_..." }
    }
  }
}
```

Yalnızca `stdio` konuşan eski istemciler için köprü:

```json
{
  "mcpServers": {
    "uzman-futbol": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://192.168.1.99:7801/mcp",
               "--header", "Authorization: Bearer mcp_..."]
    }
  }
}
```

Eski SSE istemcileri `http://<host>:7801/sse?token=...` adresini kullanabilir.

## Dışarıya açılan araçlar

| Araç | Ne yapar |
| --- | --- |
| `master_analyze` | Ana giriş noktası. Paralel toplama → normalizasyon → çapraz kurgu → nihai rapor (markdown veya JSON). Parametreler: `query`, `sources`, `fields`, `tolerance`, `limit`, `format`, `language`, `synthesize`. |
| `master_collect` | Çapraz kurgu yapmadan normalize edilmiş kayıtlar. Şema keşfi ve hata ayıklama için. |
| `master_call` | Tek bir alt kaynaktaki tek bir aracı doğrudan çağırır. Kaçış kapısı. |
| `master_sources` | Kaynakların canlı durumu, araç listeleri, gecikme, hata. |
| `master_reconnect` | Çevrimdışı kaynağa yeniden bağlanmayı dener. |

Ham alt araçların hepsi varsayılan olarak **kapalıdır** (araç karmaşası yok). Gerekirse panelde *Analiz motoru → Ham alt araçları da MCP'ye aç* ile `<kaynak>__<araç>` biçiminde yayınlanır.

## Çapraz kurgu nasıl çalışıyor

1. **Paralel toplama.** Seçili kaynaklar eşzamanlı çağrılır (`master_collect` / `master_analyze`). Her kaynak için hedef araç ve argüman şablonu panelden tanımlanır; `{{query}}` yer tutucusu analiz brifini kaynağa geçirir. Hiçbir araç seçilmediyse kaynağın `inputSchema`'sındaki `query/q/search` alanı otomatik kullanılır.
2. **Normalizasyon.** `structuredContent`, JSON metin veya düz metin fark etmez: ortak `data/items/results/…` kapları bulunur, kayıtlar düzleştirilir, sayılar TR/EN biçimlerinden (`1.234,56` ↔ `1,234.56`, `%`, `₺`) çözülür, her kayda çapraz kurgu anahtarı atanır (`match`, `symbol`, `id`, `name`…; panelden `map.keyField` ile sabitlenebilir).
3. **Çapraz kurgu.** Ortak anahtarlı kayıtlar alan alan karşılaştırılır:
   - **Çelişki**: sayısal alanda kaynaklar toleransın üzerinde ayrışıyor (`tolerancePct`, varsayılan %2).
   - **Anomali**: üç ve daha fazla kaynakta tek bir kaynak medyandan sapıyor.
   - **Tazelik**: bir kaynağın zaman damgaları diğerlerinden belirgin eski (kaynak bazında tek bulgu).
   - **Tek kaynak**: yalnızca bir kaynakta görülen kayıtlar (kapsam farkı / fırsat).
   - **Uzlaşı**: uyuşan alanlar için medyan/moda ve uyuşma oranı; güven skoru.
4. **Saf çıktı.** İstemciye ham veri değil, kaynak durumu + tanılama + bulgular + doğrulanmış değerler tablosu döner. Motor tamamen deterministiktir: aynı veri aynı raporu verir, her bulgu hangi kaynaktan geldiğini gösterir.

## Web Kontrol Paneli

- **Kaynaklar** — kart bazında yeşil/kırmızı durum, gecikme, araç sayısı, çağrı/hata sayacı. Aç-kapa anahtarı, test, düzenle, sil. Düzenleyicide taşıma tipi (Streamable HTTP / SSE / stdio), adres, başlıklar (API anahtarı), komut/argüman/ortam değişkenleri, hedef araç, sorgu argümanı, sabit JSON argümanlar, anahtar alanı ve güven ağırlığı. **Bağlantıyı test et** kaynağın araçlarını canlı listeler.
- **Ağ & Erişim** — modül kimliği, host/port/yol ayarları, yerel + LAN + dış adresler, token (göster/kopyala/yenile), dış erişim taban adresi (ters proxy/tünel), CORS, analiz motoru parametreleri.
- **Sentez** — LLM katmanı: yerel/bulut sağlayıcı, hazır ayarlar, model, anahtar, token bütçesi ve bağlantı testi.
- **Analiz** — panelden analiz çalıştır, raporu tablo ve başlıklarıyla oku.
- **Canlı Log** — bağlantı, çağrı ve analiz olayları SSE ile akar; seviye filtresi.

Arayüz tek dosyalık, derleme adımı yoktur (`src/web/`). Token `?token=` ile bir kez verilir, tarayıcıda saklanır; tüm API uçları `Authorization: Bearer` ister.

## LLM sentez katmanı

Motor çelişkiyi, anomaliyi ve tazelik farkını sayısal olarak bulur; yorum yapmaz. Sentez katmanı bu bulguları okunur bir yoruma çevirir ve rapora `Sentez (model yorumu)` bölümü olarak eklenir. Panelde **Sentez** sekmesinden yönetilir.

| Ayar | Anlamı |
| --- | --- |
| Etkinleştir | Kapatıldığında rapor yalnızca deterministik çıktıdan oluşur. |
| Konum | `yerel` veya `bulut`. Yalnızca etiket ve hazır ayar davranışını belirler; ikisi de OpenAI uyumlu HTTP konuşur. |
| Hazır ayar | Unsloth Studio (`:8888`), Ollama (`:11434`), LM Studio (`:1234`), llama.cpp (`:8080`), OpenAI, OpenRouter, Groq, Gemini veya özel adres. |
| Model adresi | `…/v1` kökü; uç `chat/completions` olarak tamamlanır. |
| Model | Sağlayıcıdaki model kimliği. |
| API anahtarı | Bulut için gerekir; profilde `0600` saklanır, panelde maskelenir. |
| Sıcaklık / maks. token | Yorumun yaratıcılığı ve uzunluğu. Düşünen (reasoning) modellerde en az 1500 bırakın. |
| Zaman aşımı | Model yanıtı için üst sınır; akışta *yeni veri gelmezse* geçen süre (varsayılan 60 sn). |
| Düşünme modu | `Model kararı` ya da `Kapalı`. Kapalıyken sistem istemine `/no_think` eklenir ve yerel sağlayıcılara `chat_template_kwargs.enable_thinking=false` gönderilir; qwen3 gibi düşünen modeller tüm bütçeyi düşünmeye harcamaz. |

**Akış (streaming):** Panel, sentez üretilirken modelin yazdığını canlı gösterir — önce "Kaynaklardan veri toplanıyor", sonra "model düşünüyor · N karakter", ardından akan maddeler ve en sonda tam rapor. Bu, `POST /api/analyze/stream` üzerinden SSE ile yürür (`phase`, `progress`, `delta`, `done` olayları); MCP istemcileri aynı analizi tek parça olarak `master_analyze` ile alır. Akış, model yavaşken de paneli kilitlemez ve zaman aşımı "yeni veri gelmedi" mantığıyla çalışır.

Davranış sözleşmesi:

- Modele **yalnızca bulgu JSON'u** gider: tip, anahtar, alan, kaynak değerleri, medyan, sapma yüzdesi. Ham kayıt dökümü gönderilmez.
- Prompt sayı uydurmayı yasaklar; eksik veri varsa modelin bunu söylemesi istenir. Çıktı biçimi sabittir: 3-6 madde + tek cümlelik `Öneri:`.
- Model erişilemezse rapor **yine üretilir**; sentez bölümünde hata notu görünür, çağrı `synthesis.ok: false` döner. Sessiz yutma yok.
- `master_analyze` çağrısında `synthesize: true/false` ile profil ayarı tek istek için geçersiz kılınabilir.
- Düşünen modeller (qwen3 gibi) çıktıyı önce `reasoning` alanına yazar. Katman bunu tespit eder, token bütçesini büyütüp bir kez yeniden dener; hâlâ yanıt gelmezse açık hata döner.

Yerel model seçildiğinde veri makineden çıkmaz; bulut seçildiğinde bulgular sağlayıcıya gider. Karar bu tek ayarda.

## Birden çok uzmanlık

```bash
npm run new-profile -- finans --port 7810 --domain "finansal veri analizi"
npm start -- --profile finans
```

İki profil aynı anda çalışır: `:7801` futbol, `:7810` finans. Her biri kendi token'ı, kendi kaynakları ve kendi paneliyle bağımsızdır; birbirinin bağlamına dokunmaz. Aynı profile birden fazla istemci bağlanabilir.

## Klasör düzeni

```
src/
  index.js            CLI: profil yükleme, port/token geçersiz kılma, başlatma
  config.js           profil şeması, doğrulama, atomik kayıt, token, maskeleme
  gateway/
    manager.js        alt MCP bağlantı havuzu, sağlık döngüsü, yeniden bağlanma
    mcpServer.js      dışarıya açılan 5 araç
    normalize.js      keyfi araç çıktısından kayıt çıkarma
    analyze.js        toplama + çapraz kurgu + rapor
  http/app.js         REST API, /mcp, /sse, kimlik doğrulama, CORS
  web/                kontrol paneli (HTML/CSS/JS, derleme yok)
scripts/              setup.js, new-profile.js
demo/sources/         üç örnek alt MCP (stdio)
test/smoke.js         uçtan uca test: 30 kontrol
data/profiles/        profil dosyaları (0600, git'e girmez)
```

## Token nedir, neden var?

Sunucu LAN'a açık dinlediği için (`0.0.0.0`) gelen her isteğin sizin olduğunu bilmesi gerekir. Token bu kapının anahtarıdır: panel API'si, `/mcp` ve `/sse` uçları `Authorization: Bearer <token>` (ya da `?token=`) ister. Token olmasaydı aynı ağdaki herhangi bir cihaz kaynaklarınızı okuyabilir, ayarlarınızı değiştirebilir, kayıtlı API anahtarlarınızı kullanabilirdi.

Günlük kullanımda bunu hiç görmezsiniz: sunucu, **yalnızca aynı makineden** gelen panel isteklerine imzalı bir oturum çerezi (`uzman_session`, HttpOnly + SameSite=Strict) verir; tarayıcı bir kez açar, sonrasında token sormaz. Başka bir bilgisayardan bağlanırken panel adresini token'ıyla açarsınız (`?token=…`), MCP istemcileri ise başlıkla gönderir.

Tek makinede çalışıp LAN erişimi istemiyorsanız `--host 127.0.0.1` ile başlatın; o zaman servis ağa hiç açılmaz. Token'ı yine de bırakmanızı öneririm: maliyeti bir kez kopyalamak, kazancı kaynaklarınızın ve anahtarlarınızın ağa kapanması.

## Güvenlik

- Panel ve MCP uçları aynı token ile korunur; karşılaştırma zamanlama saldırısına dirençlidir.
- Yerel oturum çerezi yalnızca loopback isteklerine verilir ve token'ın HMAC imzasıdır; token yenilenince otomatik geçersizleşir.
- Profil dosyaları `0600` yazılır, atomik güncellenir. `data/` git dışındadır.
- Panel API'si başlık değerlerini maskeler; kaydederken maskeli değer korunur.
- LAN'a açarken (varsayılan `0.0.0.0`) token'ı paylaştığınız kişiler tüm kaynaklarınıza erişebilir. İnternete açacaksanız TLS sonlandıran bir ters proxy/tünel kullanın ve **Ağ & Erişim → Dış erişim adresi** alanını doldurun.

## Sorun giderme

| Belirti | Bakılacak |
| --- | --- |
| Kaynak kırmızı | Kart üzerindeki hata metni; **Test** ile canlı deneme; stdio ise komutun `node` ile çalıştığını doğrulayın. |
| `401` | Panel token'ı ile istemci başlığı aynı mı? Token yenilendiyse istemciyi güncelleyin. |
| `0 kayıt` | Kaynağın hedef aracı ve `map.keyField` doğru mu? `master_collect` ile ham çıktıya bakın. |
| Bulgu yok | Tolerans çok yüksek olabilir; `tolerance` düşürün veya `fields` ile daraltın. |
| Port dolu | `--port` ile değiştirin; panelde port değişikliği yeniden başlatma ister. |
| Sentez: "Sentez üretilemedi" | Sentez sekmesinde **Bağlantıyı test et**. 401/403 ise API anahtarı geçersiz; sağlayıcının kendi panelinden yenisini üretin (Unsloth Studio → Settings → API Keys). |
| Sentez yavaş / zaman aşımı | Yerel model CPU'da çalışıyor olabilir (`ollama ps` işlemci dağılımını gösterir). Maks. token'ı düşürün, daha küçük model seçin veya GPU'daki bir sağlayıcıya geçin. |
| Sentez yalnızca "Öneri:" satırı döndürüyor | Düşünen (reasoning) model token bütçesini düşünmeye harcadı; maks. token'ı 1500 ve üzerine çıkarın. |

## Test

```bash
npm run smoke
```

Gerçek bir alt MCP kümesi başlatır; profil yazımı, token, otomatik bağlanma, MCP el sıkışması, araç seti, çapraz kurgu bulguları, JSON çıkışı, panel API'si, SSE taşıması, kaynak ekleme/silme ve token yenilemeyi doğrular.

## Sınırlar ve sonraki adımlar

Motor deterministiktir: ölçülebilir çelişki, anomali ve kapsam farkını bulur; serbest metin yorumu yapmaz. Yorum/özet katmanı istenirse `runAnalysis` çıktısı bir LLM'e verilebilir — mevcut yapı buna hazır (`payload.findings` yapılandırılmış, `payload.markdown` insan okunur). Kimlik doğrulamalı alt kaynaklar için başlık alanı bugün de yeterli; OAuth akışı gereken kaynaklar ayrı bir entegrasyon işidir.

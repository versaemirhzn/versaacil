// Nevşehir Eczacı Odası'ndan MERKEZ nöbetçi eczane listesini okuyup nobetci.json dosyasına yazar.
// GitHub Actions tarafından saatte bir çalıştırılır (.github/workflows/nobetci.yml).
// Kaynak: Nevşehir Eczacı Odası nöbet kartı (nevsehireo.org.tr > Nöbetçi Eczaneler > Kart Yazdır), ilçe kodu 1543 = Merkez
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const KAYNAK = "https://eczaciodasi.org/nkart/nevsehir/nobetkarti";   // Odası'nın basılı nöbet kartı
const ILCE_MERKEZ = "1543";
const DOSYA = "nobetci.json";
const GUN_GERI = 1;   // dünden başla (gece yarısından sabah 08:30'a kadar dünkü liste geçerli)
const GUN_ILERI = 3;  // 3 gün ilerisini önceden sakla (görev birkaç gün çalışmasa da ekran doğru kalır)

// Nöbet günü: sabah 08:30'a kadar bir önceki günün nöbeti sürer. Türkiye saati UTC+3 (yaz saati yok).
const trSimdi = new Date(Date.now() + 3 * 3600e3 - 8.5 * 3600e3);
const gunStr = (d) => d.toISOString().slice(0, 10);
const bugun = new Date(Date.UTC(trSimdi.getUTCFullYear(), trSimdi.getUTCMonth(), trSimdi.getUTCDate()));

function baslikHarfi(s) {
  // "ULUKUŞ ECZANESİ" -> "Ulukuş Eczanesi", "CAD.NO:41" -> "Cad.No:41"
  return s.toLocaleLowerCase("tr").replace(/(^|[\s.\/\-(])(\p{L})/gu, (_, a, b) => a + b.toLocaleUpperCase("tr"));
}
const temizle = (s) => s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

const AYLAR = ["OCAK","ŞUBAT","MART","NİSAN","MAYIS","HAZİRAN","TEMMUZ","AĞUSTOS","EYLÜL","EKİM","KASIM","ARALIK"];

function metinCoz(buf) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return new TextDecoder("windows-1254").decode(buf); }
}

function kartCoz(html, beklenenBaslik) {
  const baslik = /class="baslik"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  if (!baslik || !temizle(baslik[1]).toLocaleUpperCase("tr").includes(beklenenBaslik))
    throw new Error("kart başlığındaki tarih beklenenle uyuşmuyor");
  const liste = [];
  for (const b of html.split('<div class="eczane">').slice(1)) {
    const ad = /<div class="adi">([\s\S]*?)<\/div>/.exec(b);
    // Adres: eczane adı ile "TEL:" arasındaki her şey (uzun adreslerde kart <br> vb. kullanabiliyor)
    const adres = /<div class="adi">[\s\S]*?<\/div>([\s\S]*?)TEL:/.exec(b);
    const tel = /TEL:<\/b>([^<]*)</.exec(b);
    const ilce = /<div class="tel">([^<]*)<\/div>/.exec(b);
    if (!ad || !ilce) continue;
    if (temizle(ilce[1]).toLocaleUpperCase("tr") !== "MERKEZ") continue;   // sadece Merkez
    liste.push({ ad: baslikHarfi(temizle(ad[1])), adres: adres ? baslikHarfi(temizle(adres[1])) : "", telefon: tel ? temizle(tel[1]) : "" });
  }
  return liste;
}

function siteCoz(html, tarih) {
  const [y, a, g] = tarih.split("-");
  const liste = [];
  for (const b of html.split('class="col-md-12 nobetci"').slice(1)) {
    const ad = /<h4 class="tred"><strong>(.*?)<\/strong>/s.exec(b);
    const ilce = /fa-arrow-right[^>]*><\/i>\s*([^<]+)<br/.exec(b);
    if (!ad || !ilce) continue;
    if (temizle(ilce[1]).toLocaleUpperCase("tr") !== "MERKEZ") continue;   // sadece Merkez
    if (!ad[1].includes(`${g}.${a}.${y}`)) throw new Error("sayfadaki tarih beklenenle uyuşmuyor");
    const adres = /fa-home[^>]*><\/i>([\s\S]*?)<i class=.fa fa-phone/.exec(b);
    const tel = /<a\s+href="tel:[^"]*">([^<]*)<\/a>/.exec(b);
    liste.push({
      ad: baslikHarfi(temizle(ad[1]).replace(/\s*-\s*\d{2}\.\d{2}\.\d{4}\s*$/, "")),
      adres: adres ? baslikHarfi(temizle(adres[1])) : "",
      telefon: tel ? temizle(tel[1]) : "",
    });
  }
  return liste;
}

// Kaynaklar sırayla denenir; biri açılmazsa (ör. yurt dışı erişim engeli) diğerine geçilir.
const KAYNAKLAR = [
  { ad: "Eczacı Odası nöbet kartı", url: "https://eczaciodasi.org/nkart/nevsehir/nobetkarti", alan: "tarihk", dugme: "KART YAZDIR", coz: kartCoz },
  { ad: "Nevşehir Eczacı Odası sitesi", url: "https://www.nevsehireo.org.tr/nobetci-eczaneler", alan: "tarih1", dugme: "NÖBET GÖSTER", coz: (h, t) => siteCoz(h, t) },
];

async function gunuOku(tarih) {
  const [y, a, g] = tarih.split("-").map(Number);
  const beklenenBaslik = `${g} ${AYLAR[a - 1]} ${y}`;
  for (const k of KAYNAKLAR) {
    for (let deneme = 1; deneme <= 2; deneme++) {
      try {
        const yanit = await fetch(k.url, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ [k.alan]: tarih, ilce: ILCE_MERKEZ, gnr: k.dugme }),
          signal: AbortSignal.timeout(15000),
        });
        if (!yanit.ok) throw new Error("HTTP " + yanit.status);
        const html = metinCoz(new Uint8Array(await yanit.arrayBuffer()));
        const liste = k.coz(html, k.coz === kartCoz ? beklenenBaslik : tarih);
        if (liste.length > 0) return liste;
        throw new Error("listede Merkez eczanesi bulunamadı");
      } catch (e) {
        const neden = e.cause ? ` [${e.cause.code || e.cause.message}]` : "";
        console.error(`${tarih} | ${k.ad} | deneme ${deneme}: ${e.message}${neden}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }
  return null;
}

const eski = existsSync(DOSYA) ? JSON.parse(readFileSync(DOSYA, "utf8")) : { gunler: {} };
const yeni = {};

for (let i = -GUN_GERI; i <= GUN_ILERI; i++) {
  const t = gunStr(new Date(bugun.getTime() + i * 86400e3));
  const liste = await gunuOku(t);
  if (liste && liste.length > 0) yeni[t] = liste;
  else if (eski.gunler?.[t]) { yeni[t] = eski.gunler[t]; console.error(`${t}: yeni veri alınamadı, eski liste korundu`); }
  else console.error(`${t}: liste yok`);
}

// Bugünün listesi hiç yoksa hata ver (eski veriyi bozma)
if (!yeni[gunStr(bugun)]) {
  console.error("Bugünün nöbetçi listesi alınamadı, dosya değiştirilmedi.");
  process.exit(1);
}

const sonuc = { kaynak: KAYNAK, ilce: "Merkez", gunler: yeni };
const eskiMetin = JSON.stringify({ ...eski, guncelleme: undefined });
const yeniMetin = JSON.stringify(sonuc);
if (eskiMetin === yeniMetin) { console.log("Değişiklik yok."); process.exit(0); }
writeFileSync(DOSYA, JSON.stringify(sonuc, null, 2) + "\n");
console.log("nobetci.json güncellendi:", Object.keys(yeni).join(", "));

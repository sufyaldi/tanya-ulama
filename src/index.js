/**
 * Cloudflare Worker: proxy "Tanya Ulama" MUI Pusat -> JSON untuk muiparepare.or.id
 *
 * Endpoint:
 *   GET /list?page=1&q=kata&kategori=puasa   -> daftar pertanyaan (12 per halaman)
 *   GET /detail?id=<uuid>                     -> isi lengkap jawaban
 *   GET /halal?produk=mi&produsen=&nomor=&page=1 -> produk halal LPPOM MUI (halalmui.org)
 *
 * Sumber: https://mui.or.id/info-pertanyaan (server-rendered, tanpa API & tanpa CORS)
 */

const SOURCE = "https://mui.or.id";
const ALLOWED_ORIGINS = [
  "https://www.muiparepare.or.id",
  "https://muiparepare.or.id",
];
const CACHE_TTL = 3600; // detik (1 jam)

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Vary": "Origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: "GET" });
    const hit = await cache.match(cacheKey);
    if (hit) {
      const r = new Response(hit.body, hit);
      Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v));
      return r;
    }

    let data;
    try {
      if (url.pathname === "/halal") {
        const produk = (url.searchParams.get("produk") || "").trim().slice(0, 80);
        const produsen = (url.searchParams.get("produsen") || "").trim().slice(0, 80);
        const nomor = (url.searchParams.get("nomor") || "").trim().slice(0, 60);
        // catatan: pencarian nomor di halalmui.org tidak berfungsi, jadi nomor hanya dipakai
        // untuk menyaring hasil pencarian nama produk / produsen.
        if (produk.length < 2 && produsen.length < 2)
          return json({ error: nomor
            ? "Pencarian nomor sertifikat saja belum didukung sumber data LPPOM. Isi juga nama produk atau produsen."
            : "Isi nama produk atau produsen (minimal 2 huruf)." }, 400, cors);
        const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
        const per = Math.min(48, Math.max(6, parseInt(url.searchParams.get("per") || "12", 10) || 12));
        data = await getHalal(produk, produsen, nomor, page, per, ctx);
      } else if (url.pathname === "/detail") {
        const id = (url.searchParams.get("id") || "").toLowerCase();
        if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: "id tidak valid" }, 400, cors);
        data = await getDetail(id);
      } else {
        const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);
        const q = (url.searchParams.get("q") || "").slice(0, 100);
        const kategori = (url.searchParams.get("kategori") || "").replace(/[^a-z0-9-]/g, "");
        data = await getList(page, q, kategori);
      }
    } catch (e) {
      return json({ error: "Gagal mengambil data sumber", detail: String(e) }, 502, cors);
    }

    const res = json(data, 200, {
      ...cors,
      "Cache-Control": `public, max-age=${CACHE_TTL}`,
    });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
    return res;
  },
};

/* ---------- Daftar ---------- */
async function getList(page, q, kategori) {
  const u = new URL(SOURCE + "/info-pertanyaan");
  if (page > 1) u.searchParams.set("page", page);
  if (q) u.searchParams.set("q", q);
  if (kategori) u.searchParams.set("kategori", kategori);
  const html = await fetchText(u.toString());

  const items = [];
  const chunks = html.split(/<article\b/i).slice(1);
  for (const raw of chunks) {
    const c = raw.split(/<\/article>/i)[0];
    const link = (c.match(/href="(https?:\/\/mui\.or\.id\/baca\/pertanyaan\/([0-9a-f-]{36}))"/i) || []);
    if (!link[1]) continue;
    const h3 = [...c.matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/gi)].map((m) => clean(m[1]));
    const ps = [...c.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => clean(m[1]));
    const loc = c.match(/<\/h3>\s*<div[^>]*>([\s\S]*?)<\/div>/i);
    const cat = c.match(/<a[^>]*kategori=([a-z0-9-]+)[^>]*>([\s\S]*?)<\/a>/i);
    items.push({
      id: link[2],
      url: link[1],
      penanya: h3[0] || "",
      lokasi: loc ? clean(loc[1]) : "",
      kategori: cat ? clean(cat[2]) : "",
      kategoriSlug: cat ? cat[1] : "",
      pertanyaan: (ps[0] || "").replace(/^"|"$/g, ""),
      penjawab: h3[1] || "",
      cuplikan: ps[1] || "",
    });
  }

  const pages = [...html.matchAll(/[?&]page=(\d+)/g)].map((m) => +m[1]);
  const lastPage = Math.max(page, ...pages, 1);

  const sel = html.match(/<select[^>]*name="kategori"[^>]*>([\s\S]*?)<\/select>/i);
  const categories = sel
    ? [...sel[1].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)]
        .filter((m) => m[1])
        .map((m) => ({ slug: m[1], nama: clean(m[2]) }))
    : [];

  return { page, lastPage, q, kategori, items, categories, sumber: u.toString() };
}

/* ---------- Detail ---------- */
async function getDetail(id) {
  const src = `${SOURCE}/baca/pertanyaan/${id}`;
  const html = await fetchText(src);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const proseStart = html.search(/<div[^>]*class="[^"]*\bprose\b/i);
  let jawaban = proseStart >= 0 ? balancedDiv(html, proseStart) : "";
  jawaban = sanitize(jawaban);
  const ogImg = html.match(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/i);
  return {
    id,
    pertanyaan: h1 ? clean(h1[1]) : "",
    jawabanHtml: jawaban,
    gambar: ogImg ? ogImg[1] : "",
    sumber: src,
  };
}

/* ---------- Produk Halal (LPPOM MUI) ---------- */
const HALAL_SOURCE = "https://halalmui.org/produk-halal/";
const HALAL_TTL = 21600; // 6 jam

async function getHalal(produk, produsen, nomor, page, per, ctx) {
  const u = new URL(HALAL_SOURCE);
  u.searchParams.set("post_type", "produk-halal");
  u.searchParams.set("nama_product", produk);
  u.searchParams.set("nama_produsen", produsen);
  u.searchParams.set("certified_no", "");

  // simpan daftar lengkap hasil parsing (halaman sumber bisa ~2 MB)
  const key = new Request("https://cache.local/halal?" + u.searchParams.toString());
  let all;
  const hit = await caches.default.match(key);
  if (hit) {
    all = await hit.json();
  } else {
    const html = await fetchText(u.toString());
    all = [];
    const chunks = html.split(/class="product-list-item"/i).slice(1);
    for (const c of chunks) {
      const btn = c.match(/<button[^>]*view-detail[^>]*>/i);
      const attr = (n) => {
        const m = btn && btn[0].match(new RegExp("data-" + n + '="([^"]*)"', "i"));
        return m ? clean(m[1]) : "";
      };
      const name = attr("nama") || clean((c.match(/<h5[^>]*product-name[^>]*>([\s\S]*?)<\/h5>/i) || [])[1] || "");
      const no = attr("sertifikat") || clean((c.match(/product-sertificate-number[^>]*>([\s\S]*?)<\/p>/i) || [])[1] || "");
      const prod = attr("produsen") || clean((c.match(/<h6[^>]*product-value[^>]*>([\s\S]*?)<\/h6>/i) || [])[1] || "");
      const tgl = clean((c.match(/<h4[^>]*product-value[^>]*>([\s\S]*?)<\/h4>/i) || [])[1] || "");
      if (name || no) all.push({ nama: name, nomor: no, produsen: prod, tanggal: tgl });
    }
    ctx.waitUntil(caches.default.put(key, new Response(JSON.stringify(all), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${HALAL_TTL}` },
    })));
  }

  if (nomor) {
    const norm = (s) => String(s || "").replace(/\D/g, "");
    const n = norm(nomor);
    if (n) all = all.filter((it) => norm(it.nomor).includes(n));
  }

  const total = all.length;
  const lastPage = Math.max(1, Math.ceil(total / per));
  const p = Math.min(page, lastPage);
  return {
    page: p, lastPage, total, per,
    query: { produk, produsen, nomor },
    items: all.slice((p - 1) * per, p * per),
    sumber: u.toString(),
  };
}

/* ---------- Util ---------- */
async function fetchText(u) {
  const r = await fetch(u, {
    headers: { "User-Agent": "Mozilla/5.0 (MUI Parepare widget)", "Accept": "text/html" },
    cf: { cacheTtl: CACHE_TTL, cacheEverything: true },
  });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.text();
}

function balancedDiv(html, start) {
  const re = /<\/?div\b[^>]*>/gi;
  re.lastIndex = start;
  let depth = 0, m, contentStart = -1;
  while ((m = re.exec(html))) {
    if (m[0][1] !== "/") {
      depth++;
      if (contentStart < 0) contentStart = re.lastIndex;
    } else if (--depth === 0) {
      return html.slice(contentStart, m.index);
    }
  }
  return "";
}

function sanitize(h) {
  return h
    .replace(/<(script|style|iframe|object|embed|form)[\s\S]*?<\/\1>/gi, "")
    .replace(/\son\w+="[^"]*"/gi, "")
    .replace(/\son\w+='[^']*'/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/(src|href)="\/(?!\/)/gi, `$1="${SOURCE}/`)
    .replace(/&amp;nbsp;/g, " ");
}

function clean(s) {
  return decode(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""))
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

function decode(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

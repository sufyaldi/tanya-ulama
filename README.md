# tanya-ulama

Cloudflare Worker proxy untuk widget website MUI Kota Parepare (muiparepare.or.id).

## Endpoint

| Endpoint | Sumber | Keterangan |
|---|---|---|
| `GET /list?page=1&q=&kategori=` | mui.or.id/info-pertanyaan | Daftar tanya-jawab (12 per halaman) |
| `GET /detail?id=<uuid>` | mui.or.id/baca/pertanyaan | Jawaban lengkap |
| `GET /halal?produk=&produsen=&nomor=&page=1` | halalmui.org/produk-halal | Produk halal LPPOM MUI (12 per halaman) |

CORS hanya untuk `muiparepare.or.id`. Cache: 1 jam (Tanya Ulama), 6 jam (produk halal).

## Deploy

Terhubung ke Cloudflare Workers Builds: setiap push ke `main` otomatis di-deploy (`npx wrangler deploy`).

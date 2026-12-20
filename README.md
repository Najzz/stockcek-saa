# StockCek Admin: pengaturan Gemini API langsung dari website

## Isi paket
- `admin.html`: dashboard admin dengan input, simpan, tes, dan hapus API Key.
- `netlify/functions/admin-gemini-key.mjs`: hanya admin aktif yang dapat menyimpan/menghapus kunci.
- `netlify/functions/gemini-metadata.mjs`: status dan proxy Gemini.
- `supabase/setup-gemini-secrets.sql`: tabel penyimpanan ciphertext.
- `netlify.toml`: konfigurasi deploy Functions.

## 1. Supabase
Jalankan `supabase/setup-gemini-secrets.sql` di SQL Editor.
Pastikan tabel `profiles` sudah ada dan akun admin memiliki `role='admin'` serta `is_active=true`.

## 2. Netlify Environment Variables
Tambahkan variabel berikut di Site configuration > Environment variables:
- `SUPABASE_URL`: URL project Supabase.
- `SUPABASE_ANON_KEY`: anon/public key Supabase.
- `SUPABASE_SERVICE_ROLE_KEY`: service_role key Supabase. Hanya di server Netlify, jangan pernah dimasukkan ke HTML.
- `GEMINI_ENCRYPTION_KEY`: kunci enkripsi 32 byte dalam Base64.

Buat nilai enkripsi dengan Node.js:
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
Simpan hasilnya sebagai `GEMINI_ENCRYPTION_KEY`. Jangan hilangkan nilai ini setelah API Key tersimpan, karena diperlukan untuk mendekripsi kunci.

## 3. Supabase di admin.html
Isi `SUPABASE_URL` dan `SUPABASE_ANON_KEY` di bagian konstanta pada `admin.html`.
Anon key boleh berada di browser; service_role key tidak boleh.

## 4. Deploy
Upload isi folder paket ke repository Netlify, lalu deploy ulang. Pastikan `admin.html` berada di root sehingga dapat dibuka di `/admin.html`.

## 5. Menggunakan
Login sebagai admin, masukkan Gemini API Key di kartu Pengaturan Gemini API, lalu klik Simpan API Key dan Tes koneksi API.
Kunci disimpan terenkripsi di Supabase. Nilai asli tidak dikirim kembali ke browser.

## Catatan
- Endpoint status `GET /.netlify/functions/gemini-metadata` melaporkan apakah kunci tersimpan.
- Tombol tes menggunakan endpoint yang sama dengan `{ "test": true }`.
- Untuk pemakaian metadata dari halaman index, frontend perlu mengirim `imageBase64`, `mimeType`, dan `prompt` ke `POST /.netlify/functions/gemini-metadata`. Fungsi ini tidak menerima API Key dari browser.
- Jangan pernah menaruh `SUPABASE_SERVICE_ROLE_KEY` atau `GEMINI_ENCRYPTION_KEY` dalam file HTML.

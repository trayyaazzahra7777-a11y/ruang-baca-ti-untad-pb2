# API Ruang Baca TI Universitas Tadulako (Kelompok 7)

Pengembangan lanjut dari Evaluasi Sub-CPMK 4 (Sistem Ruang Baca TI) menjadi API berstandar industri menggunakan Node.js (`http` tanpa framework + `graphql`), keamanan berlapis, versioning `/v1` & `/v2`, dokumentasi OpenAPI 3.0, pengujian otomatis Postman, serta integrasi 4 Public API.

## Anggota Kelompok 7
- Trayya Azzahra Baso (F5512520100)
- Rahmita Nurainun R. Hambali (F5512520083)
- Syifa Inayah (F5512530104)
- Safitri (F5512530119)

## Prasyarat & Instalasi
1. Pastikan **Node.js v20.6+** terpasang (`node -v`).
2. Pasang dependency `graphql`:
   ```bash
   npm install
```
3. Salin `.env.example` menjadi `.env`, lalu isi `TOKEN_SECRET` (minimal 16 karakter acak):
   ```env
   PORT=3000
   TOKEN_SECRET=isi-dengan-kalimat-rahasia-minimal-32-karakter
   MASA_TOKEN=3600
   ```
4. Buat file `data/api-keys.json` secara lokal (file ini diabaikan oleh `.gitignore` agar tidak masuk ke repository):
   ```json
   [
     { "client": "Client Console Ruang Baca TI Untad", "key": "<API_KEY_CONSOLE>" },
     { "client": "Postman Pengujian Kelompok 7", "key": "<API_KEY_POSTMAN>" },
     { "client": "Web App Ruang Baca TI Untad", "key": "<API_KEY_WEB>" }
   ]
   ```
5. Daftarkan akun pengguna (`admin` dan `petugas`) menggunakan `buat-user.js`:
   ```bash
   node buat-user.js admin <password_admin> admin
   node buat-user.js petugas <password_petugas> petugas
   ```

## Menjalankan Server, Web, & Client Console
- **Server API & Web:**
  ```bash
  node --watch --env-file=.env server.js
  ```
- **Portal Web (Browser):** `http://localhost:3000/`
- **Client Console (Terminal kedua):**
  ```bash
  node client.js
  ```

## Dokumentasi & Pengujian
- **OpenAPI 3.0:** Impor `openapi.yaml` ke [Swagger Editor](https://editor.swagger.io/) untuk memeriksa spesifikasi endpoint `/v1`, `/v2`, `/login`, dan `/graphql`.
- **Postman Collection:** Impor `postman_collection.json`, atur variable `api_key`, lalu jalankan seluruh skenario pengujian melalui **Collection Runner**.

## Versi API & Masa Berakhir v1
- **`/v1` (Deprecated):** Mendukung `GET /v1/books` dan `GET /v1/books/{id}` dengan format data lama (`status` string, field datar) serta menyertakan header `Sunset: Wed, 30 Jun 2027 00:00:00 GMT`. Dukungan `/v1` berakhir pada **30 Juni 2027**.
- **`/v2` (Aktif):** Mengubah struktur objek buku (`available` boolean dan objek `biblio` berisi `isbn`, `author`, `year`), menambahkan pengecekan hari libur & denda keterlambatan pada `loans`, pencarian jurnal pada `/v2/journals/search`, dan cuaca kampus pada `/v2/library-info`.
- **`POST /graphql`:** Menyediakan query `books`, `book`, `members`, `loans` (relasi `book` & `member`), `searchJournals`, `libraryInfo`, serta mutation `createBook`, `createLoan`, `returnLoan`, dan `deleteBook`.

## Integrasi Public API
1. **Open Library API** (https://openlibrary.org/developers/api) — Metadata buku via ISBN & pencarian katalog.
2. **Nager.Date Public Holiday API** (https://date.nager.at) — Cek hari libur nasional Indonesia pada jatuh tempo peminjaman & jadwal libur terdekat.
3. **Crossref REST API** (https://www.crossref.org/documentation/retrieve-metadata/rest-api/) — Pencarian jurnal ilmiah & DOI untuk mahasiswa TI Untad.
4. **Open-Meteo API** (https://open-meteo.com/en/docs) — Prakiraan cuaca kampus Universitas Tadulako, Palu.
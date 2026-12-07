console.log('NAMA ANGGOTA KELOMPOK 7:');
console.log('Trayya Azzahra Baso - F5512520100');
console.log('Rahmita Nurainun R. Hambali - F5512520083');
console.log('Syifa Inayah - F5512530104');
console.log('Safitri - F5512530119');

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildSchema, graphql } = require('graphql');

// ---------- konfigurasi ----------
const PORT = process.env.PORT || 3000;
const TOKEN_SECRET = process.env.TOKEN_SECRET;
const MASA_TOKEN = Number(process.env.MASA_TOKEN) || 3600;
const V1_BERAKHIR = '2027-06-30T00:00:00Z';

if (!TOKEN_SECRET || TOKEN_SECRET.length < 16) {
  console.error('TOKEN_SECRET belum diatur. Jalankan: node --env-file=.env server.js');
  process.exit(1);
}

const OPENLIBRARY_URL = process.env.OPENLIBRARY_URL || 'https://openlibrary.org';
const NAGER_URL = process.env.NAGER_URL || 'https://date.nager.at';
const CROSSREF_URL = process.env.CROSSREF_URL || 'https://api.crossref.org';
const OPENMETEO_URL = process.env.OPENMETEO_URL || 'https://api.open-meteo.com';

// Koordinat Kampus Universitas Tadulako, Palu, Sulawesi Tengah
const UNTAD_LAT = -0.8364;
const UNTAD_LON = 119.8936;

const USER_AGENT = 'ruang-baca-ti-untad-kelompok7/2.0 (Universitas Tadulako; mailto:kelompok7.ti@untad.ac.id)';
const BATAS_WAKTU_MS = 15000;
const BATAS_BODY = 1024 * 1024;
const MASA_PINJAM_HARI = 7;
const DENDA_PER_HARI = 1000;

const DATA_DIR = path.join(__dirname, 'data');
const FILE_BUKU = path.join(DATA_DIR, 'books.json');
const FILE_ANGGOTA = path.join(DATA_DIR, 'members.json');
const FILE_PINJAMAN = path.join(DATA_DIR, 'loans.json');
const FILE_USER = path.join(DATA_DIR, 'users.json');
const FILE_KEY = path.join(DATA_DIR, 'api-keys.json');

// ---------- helper respons ----------
function kirimJSON(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function kirimError(res, statusCode, pesan) {
  kirimJSON(res, statusCode, { error: pesan });
}

function buatError(statusCode, pesan) {
  const err = new Error(pesan);
  err.statusCode = statusCode;
  return err;
}

function bersihkanEntitasHtml(teks) {
  return String(teks ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

// ---------- helper penyimpanan ----------
function siapkanPenyimpanan() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const file of [FILE_BUKU, FILE_ANGGOTA, FILE_PINJAMAN, FILE_USER]) {
    if (!fs.existsSync(file)) fs.writeFileSync(file, '[]', 'utf8');
  }
  if (!fs.existsSync(FILE_KEY)) {
    fs.writeFileSync(FILE_KEY, '[]', 'utf8');
  }
}

function bacaData(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function simpanData(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function idBerikutnya(...daftarId) {
  let terbesar = 0;
  for (const daftar of daftarId) {
    for (const id of daftar) if (id > terbesar) terbesar = id;
  }
  return terbesar + 1;
}

// ---------- helper request ----------
function bacaBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > BATAS_BODY) {
        reject(buatError(413, 'Body request terlalu besar'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (body === '') return resolve(null);
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(buatError(400, 'Body request bukan JSON yang valid'));
      }
    });
    req.on('error', reject);
  });
}

async function bacaBodyObjek(req) {
  const input = await bacaBody(req);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw buatError(400, 'Body request harus berupa objek JSON');
  }
  return input;
}

function ambilId(teks) {
  if (!/^[1-9]\d*$/.test(teks)) {
    throw buatError(400, 'id harus berupa bilangan bulat positif');
  }
  return Number(teks);
}

// ---------- keamanan (API Key, Password, JWT, Role) ----------
function periksaApiKey(req) {
  const kunci = req.headers['x-api-key'];
  if (!kunci) {
    throw buatError(401, 'API key tidak disertakan. Kirim melalui header x-api-key');
  }
  const daftarKey = bacaData(FILE_KEY);
  const pemilik = daftarKey.find((k) => k.key === kunci);
  if (!pemilik) {
    throw buatError(401, 'API key tidak dikenal');
  }
  return pemilik;
}

function samaAman(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function passwordCocok(password, user) {
  const hash = crypto.scryptSync(password, user.salt, 32).toString('hex');
  return samaAman(hash, user.passwordHash);
}

function keBase64Url(data) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}

function tandaTangan(teks) {
  return crypto.createHmac('sha256', TOKEN_SECRET).update(teks).digest('base64url');
}

function buatToken(user) {
  const header = keBase64Url({ alg: 'HS256', typ: 'JWT' });
  const payload = keBase64Url({
    sub: String(user.id),
    username: user.username,
    role: user.role,
    exp: Math.floor(Date.now() / 1000) + MASA_TOKEN
  });
  const ttd = tandaTangan(`${header}.${payload}`);
  return `${header}.${payload}.${ttd}`;
}

function bacaToken(token) {
  const bagian = token.split('.');
  if (bagian.length !== 3) {
    throw buatError(401, 'Format token tidak valid');
  }
  const [header, payload, ttd] = bagian;
  if (!samaAman(ttd, tandaTangan(`${header}.${payload}`))) {
    throw buatError(401, 'Tanda tangan token tidak cocok');
  }
  let isi;
  try {
    isi = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (err) {
    throw buatError(401, 'Payload token tidak valid');
  }
  if (isi.exp < Math.floor(Date.now() / 1000)) {
    throw buatError(401, 'Token sudah kedaluwarsa, silakan login kembali');
  }
  return isi;
}

function bacaPengguna(req) {
  const nilai = req.headers['authorization'];
  if (!nilai || !nilai.startsWith('Bearer ')) {
    return null;
  }
  return bacaToken(nilai.slice(7));
}

function wajibLogin(pengguna) {
  if (!pengguna) {
    throw buatError(401, 'Anda belum login. Kirim token melalui header Authorization');
  }
  return pengguna;
}

function wajibRole(pengguna, roleYangBoleh) {
  wajibLogin(pengguna);
  if (!roleYangBoleh.includes(pengguna.role)) {
    throw buatError(403, `Role ${pengguna.role} tidak berhak melakukan tindakan ini`);
  }
  return pengguna;
}

// ---------- helper validasi ----------
function teksValid(nilai) {
  return typeof nilai === 'string' && nilai.trim() !== '';
}

function normalisasiIsbn(teks) {
  return teks.replace(/[-\s]/g, '').toUpperCase();
}

function isbnValid(isbn) {
  return /^(\d{9}[\dX]|\d{13})$/.test(isbn);
}

function tahunValid(tahun) {
  return tahun === null || (Number.isInteger(tahun) && tahun >= 0 && tahun <= new Date().getFullYear());
}

function idPositif(nilai) {
  return Number.isInteger(nilai) && nilai >= 1;
}

// ---------- integrasi public API 1: Open Library ----------
async function panggilOpenLibrary(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(BATAS_WAKTU_MS)
    });
  } catch (err) {
    throw buatError(502, 'Open Library tidak dapat dihubungi atau melewati batas waktu');
  }
  if (!res.ok) {
    throw buatError(502, `Open Library membalas dengan status ${res.status}`);
  }
  try {
    return await res.json();
  } catch (err) {
    throw buatError(502, 'Respons Open Library bukan JSON yang valid');
  }
}

function ambilTahun(teks) {
  const cocok = String(teks || '').match(/(?<!\d)(\d{4})(?!\d)/);
  if (!cocok) return null;
  const tahun = Number(cocok[1]);
  return tahunValid(tahun) ? tahun : null;
}

async function ambilBukuDariOpenLibrary(isbn) {
  const kunci = `ISBN:${isbn}`;
  const url = `${OPENLIBRARY_URL}/api/books?bibkeys=${encodeURIComponent(kunci)}&format=json&jscmd=data`;
  const hasil = await panggilOpenLibrary(url);
  const data = hasil[kunci];
  if (!data || !teksValid(data.title)) {
    throw buatError(404, `ISBN ${isbn} tidak ditemukan di Open Library`);
  }
  const penulis = (data.authors || []).map((a) => a.name).filter(teksValid);
  return {
    title: data.title.trim(),
    author: penulis.length > 0 ? penulis.join(', ') : 'Tidak diketahui',
    year: ambilTahun(data.publish_date)
  };
}

async function cariDiOpenLibrary(kataKunci) {
  const url =
    `${OPENLIBRARY_URL}/search.json?q=${encodeURIComponent(kataKunci)}` +
    '&fields=key,title,author_name,first_publish_year&limit=10';
  const hasil = await panggilOpenLibrary(url);
  const docs = Array.isArray(hasil.docs) ? hasil.docs : [];
  return docs.slice(0, 10).map((d) => ({
    key: d.key,
    title: d.title,
    author: Array.isArray(d.author_name) && d.author_name.length > 0 ? d.author_name.join(', ') : 'Tidak diketahui',
    year: d.first_publish_year || null
  }));
}

// ---------- integrasi public API 2: Nager.Date (Hari Libur Nasional Indonesia) ----------
async function cekHariLiburNasional(tanggalIso) {
  const tanggal = tanggalIso.slice(0, 10);
  const tahun = tanggal.slice(0, 4);
  const url = `${NAGER_URL}/api/v3/PublicHolidays/${tahun}/ID`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(BATAS_WAKTU_MS)
    });
    if (!res.ok) {
      return { isHoliday: null, holidayName: null, sourceStatus: `http_${res.status}` };
    }
    const daftar = await res.json();
    const cocok = Array.isArray(daftar) ? daftar.find((h) => h.date === tanggal) : null;
    return {
      isHoliday: Boolean(cocok),
      holidayName: cocok ? cocok.localName || cocok.name : null,
      sourceStatus: 'ok'
    };
  } catch (err) {
    return { isHoliday: null, holidayName: null, sourceStatus: 'unavailable' };
  }
}

async function ambilLiburBerikutnya() {
  const url = `${NAGER_URL}/api/v3/NextPublicHolidays/ID`;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(BATAS_WAKTU_MS)
    });
    if (!res.ok) return [];
    const daftar = await res.json();
    return Array.isArray(daftar)
      ? daftar.slice(0, 3).map((h) => ({ date: h.date, name: h.localName || h.name }))
      : [];
  } catch (err) {
    return [];
  }
}

// ---------- integrasi public API 3: Crossref (Jurnal Ilmiah + Pagination Aman) ----------
async function cariJurnalCrossref(kataKunci, jenis = 'journal-article', rows = 5, offset = 0) {
  const limitRows = Math.min(Math.max(Number(rows) || 5, 1), 10);
  const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), 100);
  const filterList = [];
  if (jenis && jenis !== 'all') filterList.push(`type:${encodeURIComponent(jenis)}`);
  if (jenis === 'journal-article' || jenis === 'proceedings-article') filterList.push('from-pub-date:2021');
  const filterBagian = filterList.length > 0 ? `&filter=${filterList.join(',')}` : '';
  const url =
    `${CROSSREF_URL}/works?query.bibliographic=${encodeURIComponent(kataKunci)}` +
    `${filterBagian}&rows=${limitRows}&offset=${safeOffset}&select=DOI,title,author,editor,published,issued,container-title,publisher,type`;
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(BATAS_WAKTU_MS)
    });
  } catch (err) {
    return { items: [], totalResults: 0, sourceStatus: 'unavailable' };
  }
  if (!res.ok) {
    return { items: [], totalResults: 0, sourceStatus: `http_${res.status}` };
  }
  try {
    const json = await res.json();
    const raw = (json.message && Array.isArray(json.message.items)) ? json.message.items : [];
    const totalResults = (json.message && Number(json.message['total-results'])) || raw.length;
    const items = raw.map((item) => {
      const judul = Array.isArray(item.title) && item.title[0] ? bersihkanEntitasHtml(item.title[0]) : 'Tanpa judul';
      const penerbit = item.publisher ? bersihkanEntitasHtml(item.publisher) : 'Tidak tercantum';
      const jurnal = Array.isArray(item['container-title']) && item['container-title'][0]
        ? bersihkanEntitasHtml(item['container-title'][0])
        : penerbit;
      let penulis = '';
      if (Array.isArray(item.author) && item.author.length > 0) {
        penulis = item.author.slice(0, 3).map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean).join(', ');
      } else if (Array.isArray(item.editor) && item.editor.length > 0) {
        penulis = item.editor.slice(0, 3).map((a) => [a.given, a.family].filter(Boolean).join(' ')).filter(Boolean).join(', ') + ' (Ed.)';
      }
      const tgl = item.published || item.issued;
      const tahun = tgl && tgl['date-parts'] && tgl['date-parts'][0]
        ? tgl['date-parts'][0][0]
        : null;
      return {
        doi: item.DOI || null,
        url: item.DOI ? `https://doi.org/${item.DOI}` : null,
        type: item.type || 'unknown',
        title: judul,
        authors: penulis ? bersihkanEntitasHtml(penulis) : 'Tidak tercantum',
        journal: jurnal,
        publisher: penerbit,
        year: tahun
      };
    });
    return { items, totalResults, sourceStatus: 'ok' };
  } catch (err) {
    return { items: [], totalResults: 0, sourceStatus: 'invalid_json' };
  }
}

// ---------- integrasi public API 4: Open-Meteo (Cuaca Kampus Untad Palu) ----------
async function ambilCuacaUntad() {
  const url =
    `${OPENMETEO_URL}/v1/forecast?latitude=${UNTAD_LAT}&longitude=${UNTAD_LON}` +
    '&current=temperature_2m,relative_humidity_2m,wind_speed_10m&timezone=Asia/Makassar';
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(BATAS_WAKTU_MS)
    });
    if (!res.ok) return null;
    const hasil = await res.json();
    if (!hasil.current) return null;
    return {
      location: 'Kampus Universitas Tadulako, Palu',
      temperature: hasil.current.temperature_2m,
      humidity: hasil.current.relative_humidity_2m,
      windSpeed: hasil.current.wind_speed_10m,
      time: hasil.current.time
    };
  } catch (err) {
    return null;
  }
}

// ---------- versi (v1 vs v2 breaking change) ----------
function formatBukuVersi(versi, b) {
  if (versi === 'v1') {
    return {
      id: b.id,
      isbn: b.isbn,
      title: b.title,
      author: b.author,
      year: b.year,
      category: b.category,
      status: b.status
    };
  }
  return {
    id: b.id,
    title: b.title,
    category: b.category,
    available: b.status === 'available',
    biblio: {
      isbn: b.isbn,
      author: b.author,
      year: b.year
    }
  };
}

// ---------- logika bisnis bersama (REST & GraphQL) ----------
async function buatBukuBaru(input) {
  const kurang = [];
  let isbn = '';
  if (typeof input.isbn !== 'string') {
    kurang.push('isbn (wajib, berupa string)');
  } else {
    isbn = normalisasiIsbn(input.isbn);
    if (!isbnValid(isbn)) {
      kurang.push('isbn (10 atau 13 karakter angka; karakter terakhir ISBN-10 boleh X)');
    }
  }
  if (!teksValid(input.category)) {
    kurang.push('category (wajib, tidak boleh kosong)');
  }
  if (kurang.length > 0) {
    throw buatError(400, `Validasi gagal, periksa field berikut: ${kurang.join('; ')}`);
  }

  const pesanDuplikat = `Buku dengan ISBN ${isbn} sudah terdaftar`;
  if (bacaData(FILE_BUKU).some((b) => b.isbn === isbn)) {
    throw buatError(409, pesanDuplikat);
  }

  const dariOpenLibrary = await ambilBukuDariOpenLibrary(isbn);

  const buku = bacaData(FILE_BUKU);
  if (buku.some((b) => b.isbn === isbn)) {
    throw buatError(409, pesanDuplikat);
  }
  const pinjaman = bacaData(FILE_PINJAMAN);
  const idBaru = idBerikutnya(buku.map((b) => b.id), pinjaman.map((p) => p.bookId));

  const item = {
    id: idBaru,
    isbn,
    title: dariOpenLibrary.title,
    author: dariOpenLibrary.author,
    year: dariOpenLibrary.year,
    category: input.category.trim(),
    status: 'available'
  };
  buku.push(item);
  simpanData(FILE_BUKU, buku);
  return item;
}

function hapusBukuById(id) {
  const buku = bacaData(FILE_BUKU);
  const index = buku.findIndex((b) => b.id === id);
  if (index === -1) throw buatError(404, `Buku dengan id ${id} tidak ditemukan`);
  if (buku[index].status === 'borrowed') {
    throw buatError(409, 'Buku sedang dipinjam sehingga tidak dapat dihapus');
  }
  buku.splice(index, 1);
  simpanData(FILE_BUKU, buku);
}

async function buatPinjamanBaru(input) {
  const bookId = Number(input.bookId);
  const memberId = Number(input.memberId);
  const kurang = [];
  if (!idPositif(bookId)) kurang.push('bookId (wajib, bilangan bulat positif)');
  if (!idPositif(memberId)) kurang.push('memberId (wajib, bilangan bulat positif)');
  if (kurang.length > 0) {
    throw buatError(400, `Validasi gagal, periksa field berikut: ${kurang.join('; ')}`);
  }

  const buku = bacaData(FILE_BUKU);
  const item = buku.find((b) => b.id === bookId);
  if (!item) throw buatError(404, `Buku dengan id ${bookId} tidak ditemukan`);

  const anggota = bacaData(FILE_ANGGOTA).find((m) => m.id === memberId);
  if (!anggota) throw buatError(404, `Anggota dengan id ${memberId} tidak ditemukan`);

  if (item.status !== 'available') {
    throw buatError(409, 'Buku sedang dipinjam dan belum dikembalikan');
  }

  const pinjaman = bacaData(FILE_PINJAMAN);
  const sekarang = new Date();
  const batas = new Date(sekarang.getTime() + MASA_PINJAM_HARI * 24 * 60 * 60 * 1000);
  const dueDateIso = batas.toISOString();
  const dueDateHoliday = await cekHariLiburNasional(dueDateIso);

  const baru = {
    id: idBerikutnya(pinjaman.map((p) => p.id)),
    bookId: item.id,
    memberId: anggota.id,
    loanDate: sekarang.toISOString(),
    dueDate: dueDateIso,
    returnDate: null,
    status: 'active',
    dueDateHoliday
  };
  pinjaman.push(baru);
  item.status = 'borrowed';
  simpanData(FILE_PINJAMAN, pinjaman);
  simpanData(FILE_BUKU, buku);
  return baru;
}

function kembalikanPinjamanById(id) {
  const pinjaman = bacaData(FILE_PINJAMAN);
  const item = pinjaman.find((p) => p.id === id);
  if (!item) throw buatError(404, `Peminjaman dengan id ${id} tidak ditemukan`);
  if (item.status === 'returned') {
    throw buatError(409, 'Peminjaman ini sudah dikembalikan sebelumnya');
  }
  item.status = 'returned';
  item.returnDate = new Date().toISOString();

  const buku = bacaData(FILE_BUKU);
  const bukuDipinjam = buku.find((b) => b.id === item.bookId);
  if (bukuDipinjam) bukuDipinjam.status = 'available';

  simpanData(FILE_PINJAMAN, pinjaman);
  simpanData(FILE_BUKU, buku);
  return item;
}

// ---------- handler: login ----------
async function tanganiLogin(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return kirimError(res, 405, 'Endpoint /login hanya menerima method POST');
  }
  const input = await bacaBody(req);
  const lengkap = input !== null && typeof input.username === 'string' && typeof input.password === 'string';
  if (!lengkap) {
    return kirimError(res, 400, 'Body harus memuat username dan password');
  }
  const users = bacaData(FILE_USER);
  const user = users.find((u) => u.username === input.username);
  if (!user || !passwordCocok(input.password, user)) {
    return kirimError(res, 401, 'Username atau password salah');
  }
  kirimJSON(res, 200, {
    token: buatToken(user),
    tokenType: 'Bearer',
    expiresIn: MASA_TOKEN
  });
}

// ---------- handler: books ----------
function daftarBuku(req, res, { url, versi }) {
  let data = bacaData(FILE_BUKU);
  const kategori = url.searchParams.get('category');
  const penulis = url.searchParams.get('author');
  const kataKunci = url.searchParams.get('q');
  const status = url.searchParams.get('status');

  if (kategori) {
    data = data.filter((b) => b.category.toLowerCase() === kategori.trim().toLowerCase());
  }
  if (penulis) {
    data = data.filter((b) => b.author.toLowerCase().includes(penulis.trim().toLowerCase()));
  }
  if (kataKunci) {
    const k = kataKunci.trim().toLowerCase();
    data = data.filter((b) => `${b.title} ${b.author}`.toLowerCase().includes(k));
  }
  if (status) {
    data = data.filter((b) => b.status === status);
  }
  kirimJSON(res, 200, data.map((b) => formatBukuVersi(versi, b)));
}

async function cariBukuOpenLibrary(req, res, { url }) {
  const kataKunci = (url.searchParams.get('q') || '').trim();
  if (kataKunci === '') {
    return kirimError(res, 400, 'Parameter q wajib diisi');
  }
  const results = await cariDiOpenLibrary(kataKunci);
  kirimJSON(res, 200, { query: kataKunci, count: results.length, results });
}

function detailBuku(req, res, { id, versi }) {
  const item = bacaData(FILE_BUKU).find((b) => b.id === id);
  if (!item) return kirimError(res, 404, `Buku dengan id ${id} tidak ditemukan`);
  kirimJSON(res, 200, formatBukuVersi(versi, item));
}

async function tambahBuku(req, res, { versi }) {
  const input = await bacaBodyObjek(req);
  const item = await buatBukuBaru(input);
  res.setHeader('Location', `/${versi}/books/${item.id}`);
  kirimJSON(res, 201, formatBukuVersi(versi, item));
}

async function ubahBuku(req, res, { id, versi }) {
  const input = await bacaBodyObjek(req);
  const buku = bacaData(FILE_BUKU);
  const index = buku.findIndex((b) => b.id === id);
  if (index === -1) return kirimError(res, 404, `Buku dengan id ${id} tidak ditemukan`);

  const kurang = [];
  if (!teksValid(input.title)) kurang.push('title (wajib, tidak boleh kosong)');
  if (!teksValid(input.author)) kurang.push('author (wajib, tidak boleh kosong)');
  if (!teksValid(input.category)) kurang.push('category (wajib, tidak boleh kosong)');
  if (input.year === undefined || !tahunValid(input.year)) {
    kurang.push('year (bilangan bulat 0 sampai tahun berjalan, atau null)');
  }
  if (kurang.length > 0) {
    return kirimError(res, 400, `Validasi gagal, periksa field berikut: ${kurang.join('; ')}`);
  }

  buku[index] = {
    ...buku[index],
    title: input.title.trim(),
    author: input.author.trim(),
    year: input.year,
    category: input.category.trim()
  };
  simpanData(FILE_BUKU, buku);
  kirimJSON(res, 200, formatBukuVersi(versi, buku[index]));
}

function hapusBuku(req, res, { id }) {
  hapusBukuById(id);
  res.writeHead(204);
  res.end();
}

// ---------- handler: members ----------
function cekValidasiAnggota(input) {
  const kurang = [];
  if (!teksValid(input.name)) kurang.push('name (wajib, tidak boleh kosong)');
  if (!teksValid(input.stambuk)) kurang.push('stambuk (wajib, tidak boleh kosong)');
  return kurang;
}

function stambukSama(a, b) {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function daftarAnggota(req, res) {
  kirimJSON(res, 200, bacaData(FILE_ANGGOTA));
}

function detailAnggota(req, res, { id }) {
  const item = bacaData(FILE_ANGGOTA).find((m) => m.id === id);
  if (!item) return kirimError(res, 404, `Anggota dengan id ${id} tidak ditemukan`);
  kirimJSON(res, 200, item);
}

async function tambahAnggota(req, res, { versi }) {
  const input = await bacaBodyObjek(req);
  const kurang = cekValidasiAnggota(input);
  if (kurang.length > 0) {
    return kirimError(res, 400, `Validasi gagal, periksa field berikut: ${kurang.join('; ')}`);
  }
  const anggota = bacaData(FILE_ANGGOTA);
  if (anggota.some((m) => stambukSama(m.stambuk, input.stambuk))) {
    return kirimError(res, 409, `Stambuk ${input.stambuk.trim()} sudah terdaftar`);
  }
  const pinjaman = bacaData(FILE_PINJAMAN);
  const idBaru = idBerikutnya(anggota.map((m) => m.id), pinjaman.map((p) => p.memberId));
  const item = { id: idBaru, name: input.name.trim(), stambuk: input.stambuk.trim() };
  anggota.push(item);
  simpanData(FILE_ANGGOTA, anggota);
  res.setHeader('Location', `/${versi}/members/${idBaru}`);
  kirimJSON(res, 201, item);
}

async function ubahAnggota(req, res, { id }) {
  const input = await bacaBodyObjek(req);
  const anggota = bacaData(FILE_ANGGOTA);
  const index = anggota.findIndex((m) => m.id === id);
  if (index === -1) return kirimError(res, 404, `Anggota dengan id ${id} tidak ditemukan`);

  const kurang = cekValidasiAnggota(input);
  if (kurang.length > 0) {
    return kirimError(res, 400, `Validasi gagal, periksa field berikut: ${kurang.join('; ')}`);
  }
  if (anggota.some((m) => m.id !== id && stambukSama(m.stambuk, input.stambuk))) {
    return kirimError(res, 409, `Stambuk ${input.stambuk.trim()} sudah dipakai anggota lain`);
  }
  anggota[index] = { id, name: input.name.trim(), stambuk: input.stambuk.trim() };
  simpanData(FILE_ANGGOTA, anggota);
  kirimJSON(res, 200, anggota[index]);
}

function hapusAnggota(req, res, { id }) {
  const anggota = bacaData(FILE_ANGGOTA);
  const index = anggota.findIndex((m) => m.id === id);
  if (index === -1) return kirimError(res, 404, `Anggota dengan id ${id} tidak ditemukan`);
  const masihMeminjam = bacaData(FILE_PINJAMAN).some((p) => p.memberId === id && p.status === 'active');
  if (masihMeminjam) {
    return kirimError(res, 409, 'Anggota masih memiliki pinjaman aktif sehingga tidak dapat dihapus');
  }
  anggota.splice(index, 1);
  simpanData(FILE_ANGGOTA, anggota);
  res.writeHead(204);
  res.end();
}

// ---------- handler: loans (termasuk perhitungan denda keterlambatan) ----------
function hitungKeterlambatan(pinjaman) {
  if (!pinjaman || !pinjaman.dueDate) return { overdueDays: 0, fineAmount: 0 };
  const batasMs = new Date(pinjaman.dueDate).getTime();
  const acuanMs = pinjaman.status === 'returned' && pinjaman.returnDate
    ? new Date(pinjaman.returnDate).getTime()
    : Date.now();
  if (Number.isNaN(batasMs) || acuanMs <= batasMs) {
    return { overdueDays: 0, fineAmount: 0 };
  }
  const overdueDays = Math.max(1, Math.floor((acuanMs - batasMs) / (1000 * 60 * 60 * 24)));
  return { overdueDays, fineAmount: overdueDays * DENDA_PER_HARI };
}

function formatPinjaman(pinjaman) {
  const { overdueDays, fineAmount } = hitungKeterlambatan(pinjaman);
  return { ...pinjaman, overdueDays, fineAmount };
}

function terlambat(pinjaman) {
  return pinjaman.status === 'active' && new Date(pinjaman.dueDate) < new Date();
}

function daftarPinjaman(req, res, { url }) {
  let data = bacaData(FILE_PINJAMAN);
  const memberId = url.searchParams.get('memberId');
  const status = url.searchParams.get('status');
  const overdue = url.searchParams.get('overdue');

  if (memberId) data = data.filter((p) => String(p.memberId) === memberId.trim());
  if (status) data = data.filter((p) => p.status === status);
  if (overdue === 'true') data = data.filter(terlambat);
  kirimJSON(res, 200, data.map(formatPinjaman));
}

async function pinjamBuku(req, res, { versi }) {
  const input = await bacaBodyObjek(req);
  const baru = await buatPinjamanBaru(input);
  res.setHeader('Location', `/${versi}/loans/${baru.id}`);
  kirimJSON(res, 201, formatPinjaman(baru));
}

function kembalikanBuku(req, res, { id }) {
  const item = kembalikanPinjamanById(id);
  kirimJSON(res, 200, formatPinjaman(item));
}

// ---------- handler: journals & library-info (Public API 3 & 4) ----------
async function cariJurnal(req, res, { url }) {
  const kataKunci = (url.searchParams.get('q') || '').trim();
  const jenis = (url.searchParams.get('type') || 'journal-article').trim();
  const rows = Number(url.searchParams.get('rows')) || 5;
  const offset = Number(url.searchParams.get('offset')) || 0;
  if (kataKunci === '') {
    return kirimError(res, 400, 'Parameter q wajib diisi');
  }
  const hasil = await cariJurnalCrossref(kataKunci, jenis, rows, offset);
  kirimJSON(res, 200, {
    query: kataKunci,
    source: 'Crossref REST API',
    sourceStatus: hasil.sourceStatus,
    offset,
    totalResults: hasil.totalResults,
    count: hasil.items.length,
    results: hasil.items
  });
}

async function infoRuangBaca(req, res) {
  const [cuaca, liburBerikutnya] = await Promise.all([
    ambilCuacaUntad(),
    ambilLiburBerikutnya()
  ]);
  kirimJSON(res, 200, {
    name: 'Ruang Baca Jurusan Teknologi Informasi Universitas Tadulako',
    location: 'Kampus Bumi Tadulako Tondo, Palu, Sulawesi Tengah',
    openHours: 'Senin - Jumat, 08:00 - 16:00 WITA',
    weather: cuaca,
    weatherStatus: cuaca ? 'ok' : 'unavailable',
    upcomingHolidays: liburBerikutnya
  });
}

// ---------- graphql: schema ----------
const schema = buildSchema(`
  type Biblio {
    isbn: String!
    author: String!
    year: Int
  }

  type Book {
    id: ID!
    title: String!
    category: String!
    available: Boolean!
    biblio: Biblio!
  }

  type Member {
    id: ID!
    name: String!
    stambuk: String!
    loans: [Loan]
  }

  type DueDateHoliday {
    isHoliday: Boolean
    holidayName: String
    sourceStatus: String
  }

  type Loan {
    id: ID!
    bookId: ID!
    memberId: ID!
    loanDate: String!
    dueDate: String!
    returnDate: String
    status: String!
    overdueDays: Int!
    fineAmount: Int!
    dueDateHoliday: DueDateHoliday
    book: Book
    member: Member
  }

  type JournalItem {
    doi: String
    url: String
    type: String
    title: String!
    authors: String!
    journal: String!
    year: Int
  }

  type WeatherInfo {
    location: String!
    temperature: Float
    humidity: Int
    windSpeed: Float
    time: String
  }

  type HolidayItem {
    date: String!
    name: String!
  }

  type LibraryInfo {
    name: String!
    location: String!
    openHours: String!
    weather: WeatherInfo
    weatherStatus: String!
    upcomingHolidays: [HolidayItem]
  }

  type Query {
    books(category: String, available: Boolean): [Book]
    book(id: ID!): Book
    members: [Member]
    loans(status: String): [Loan]
    searchJournals(query: String!): [JournalItem]
    libraryInfo: LibraryInfo
  }

  type Mutation {
    createBook(isbn: String!, category: String!): Book
    createLoan(bookId: ID!, memberId: ID!): Loan
    returnLoan(id: ID!): Loan
    deleteBook(id: ID!): Boolean
  }
`);

function lengkapiBukuGraphQL(b) {
  return formatBukuVersi('v2', b);
}

function lengkapiPinjamanGraphQL(p) {
  return {
    ...formatPinjaman(p),
    book: () => {
      const b = bacaData(FILE_BUKU).find((x) => x.id === p.bookId);
      return b ? lengkapiBukuGraphQL(b) : null;
    },
    member: () => {
      const m = bacaData(FILE_ANGGOTA).find((x) => x.id === p.memberId);
      return m ? lengkapiAnggotaGraphQL(m) : null;
    }
  };
}

function lengkapiAnggotaGraphQL(m) {
  return {
    ...m,
    loans: () =>
      bacaData(FILE_PINJAMAN)
        .filter((p) => p.memberId === m.id)
        .map(lengkapiPinjamanGraphQL)
  };
}

// ---------- graphql: resolver ----------
const resolver = {
  books: (args) => {
    let data = bacaData(FILE_BUKU);
    if (args.category) {
      const k = args.category.trim().toLowerCase();
      data = data.filter((b) => b.category.toLowerCase() === k);
    }
    if (typeof args.available === 'boolean') {
      data = data.filter((b) => (b.status === 'available') === args.available);
    }
    return data.map(lengkapiBukuGraphQL);
  },
  book: (args) => {
    const item = bacaData(FILE_BUKU).find((b) => b.id === Number(args.id));
    if (!item) throw new Error(`Buku dengan id ${args.id} tidak ditemukan`);
    return lengkapiBukuGraphQL(item);
  },
  members: () => bacaData(FILE_ANGGOTA).map(lengkapiAnggotaGraphQL),
  loans: (args) => {
    let data = bacaData(FILE_PINJAMAN);
    if (args.status) {
      data = data.filter((p) => p.status === args.status);
    }
    return data.map(lengkapiPinjamanGraphQL);
  },
  searchJournals: async (args) => {
    if (!teksValid(args.query)) throw new Error('Argumen query wajib diisi');
    const hasil = await cariJurnalCrossref(args.query.trim());
    return hasil.items;
  },
  libraryInfo: async () => {
    const [cuaca, liburBerikutnya] = await Promise.all([
      ambilCuacaUntad(),
      ambilLiburBerikutnya()
    ]);
    return {
      name: 'Ruang Baca Jurusan Teknologi Informasi Universitas Tadulako',
      location: 'Kampus Bumi Tadulako Tondo, Palu, Sulawesi Tengah',
      openHours: 'Senin - Jumat, 08:00 - 16:00 WITA',
      weather: cuaca,
      weatherStatus: cuaca ? 'ok' : 'unavailable',
      upcomingHolidays: liburBerikutnya
    };
  },
  createBook: async (args, context) => {
    wajibRole(context.pengguna, ['admin', 'petugas']);
    const item = await buatBukuBaru(args);
    return lengkapiBukuGraphQL(item);
  },
  createLoan: async (args, context) => {
    wajibRole(context.pengguna, ['admin', 'petugas']);
    const item = await buatPinjamanBaru(args);
    return lengkapiPinjamanGraphQL(item);
  },
  returnLoan: async (args, context) => {
    wajibRole(context.pengguna, ['admin', 'petugas']);
    const item = kembalikanPinjamanById(Number(args.id));
    return lengkapiPinjamanGraphQL(item);
  },
  deleteBook: async (args, context) => {
    wajibRole(context.pengguna, ['admin']);
    hapusBukuById(Number(args.id));
    return true;
  }
};

// ---------- graphql: handler ----------
async function tanganiGraphQL(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return kirimError(res, 405, 'Endpoint /graphql hanya menerima method POST');
  }
  const pengguna = bacaPengguna(req);
  const body = await bacaBody(req);
  if (body === null || typeof body.query !== 'string') {
    return kirimError(res, 400, 'Body harus berupa JSON yang memiliki field query');
  }
  const hasil = await graphql({
    schema,
    source: body.query,
    rootValue: resolver,
    contextValue: { pengguna }
  });
  kirimJSON(res, 200, hasil);
}

// ---------- router ----------
const RUTE_V1 = [
  { pola: /^\/books$/, metode: { GET: { fn: daftarBuku } } },
  { pola: /^\/books\/([^/]+)$/, metode: { GET: { fn: detailBuku } } }
];

const RUTE_V2 = [
  {
    pola: /^\/books$/,
    metode: {
      GET: { fn: daftarBuku },
      POST: { fn: tambahBuku, roles: ['admin', 'petugas'] }
    }
  },
  { pola: /^\/books\/search$/, metode: { GET: { fn: cariBukuOpenLibrary } } },
  {
    pola: /^\/books\/([^/]+)$/,
    metode: {
      GET: { fn: detailBuku },
      PUT: { fn: ubahBuku, roles: ['admin', 'petugas'] },
      DELETE: { fn: hapusBuku, roles: ['admin'] }
    }
  },
  {
    pola: /^\/members$/,
    metode: {
      GET: { fn: daftarAnggota },
      POST: { fn: tambahAnggota, roles: ['admin', 'petugas'] }
    }
  },
  {
    pola: /^\/members\/([^/]+)$/,
    metode: {
      GET: { fn: detailAnggota },
      PUT: { fn: ubahAnggota, roles: ['admin', 'petugas'] },
      DELETE: { fn: hapusAnggota, roles: ['admin'] }
    }
  },
  {
    pola: /^\/loans$/,
    metode: {
      GET: { fn: daftarPinjaman },
      POST: { fn: pinjamBuku, roles: ['admin', 'petugas'] }
    }
  },
  {
    pola: /^\/loans\/([^/]+)$/,
    metode: {
      PUT: { fn: kembalikanBuku, roles: ['admin', 'petugas'] }
    }
  },
  { pola: /^\/journals\/search$/, metode: { GET: { fn: cariJurnal } } },
  { pola: /^\/library-info$/, metode: { GET: { fn: infoRuangBaca } } }
];

async function router(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    return kirimError(res, 400, 'URL tidak valid');
  }
  const jalur = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'GET' && (jalur === '/' || jalur === '/index.html')) {
    const htmlPath = path.join(__dirname, 'public', 'index.html');
    if (fs.existsSync(htmlPath)) {
      const html = fs.readFileSync(htmlPath, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html)
      });
      return res.end(html);
    }
  }

  if (req.method === 'GET' && jalur === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }

  const aplikasi = periksaApiKey(req);
  console.log(`  aplikasi: ${aplikasi.client}`);

  if (jalur === '/login') return tanganiLogin(req, res);
  if (jalur === '/graphql') return tanganiGraphQL(req, res);

  const matchVersi = /^\/(v1|v2)(\/.*)$/.exec(jalur);
  if (!matchVersi) {
    return kirimError(res, 404, 'Alamat harus diawali /v1 atau /v2 (kecuali /login dan /graphql)');
  }

  const versi = matchVersi[1];
  const subJalur = matchVersi[2];

  if (versi === 'v1') {
    res.setHeader('Sunset', new Date(V1_BERAKHIR).toUTCString());
  }

  const daftarRute = versi === 'v1' ? RUTE_V1 : RUTE_V2;
  for (const rute of daftarRute) {
    const cocok = rute.pola.exec(subJalur);
    if (!cocok) continue;

    const aksi = rute.metode[req.method];
    if (!aksi) {
      res.setHeader('Allow', Object.keys(rute.metode).join(', '));
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    if (aksi.roles) {
      wajibRole(bacaPengguna(req), aksi.roles);
    }
    const id = cocok[1] === undefined ? null : ambilId(cocok[1]);
    return aksi.fn(req, res, { url, id, versi });
  }

  return kirimError(res, 404, 'Endpoint tidak ditemukan');
}

// ---------- server ----------
siapkanPenyimpanan();

const server = http.createServer(async (req, res) => {
  res.on('finish', () => {
    console.log(`${new Date().toISOString()} ${req.method} ${req.url} -> ${res.statusCode}`);
  });
  try {
    await router(req, res);
  } catch (err) {
    if (res.headersSent) return res.end();
    if (err.statusCode) return kirimError(res, err.statusCode, err.message);
    console.error(err);
    kirimError(res, 500, 'Terjadi kesalahan pada server');
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} sudah dipakai. Hentikan server lain lalu coba lagi.`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  console.log(`Server Ruang Baca TI Untad berjalan di http://localhost:${PORT}`);
});
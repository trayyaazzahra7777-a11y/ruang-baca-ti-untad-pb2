const readline = require('readline/promises');

const API_URL = process.env.API_URL || 'http://localhost:3000';
const API_KEY = process.env.API_KEY || 'untad-ti-console-7f3a9c21';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on('close', () => process.exit(0));

let tokenSaatIni = null;
let infoPengguna = null;

const NAMA_STATUS = {
  200: 'OK',
  201: 'Created',
  204: 'No Content',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Payload Too Large',
  500: 'Internal Server Error',
  502: 'Bad Gateway'
};

async function panggil(method, jalur, body) {
  const opsi = {
    method,
    headers: {
      Accept: 'application/json',
      'x-api-key': API_KEY
    },
    signal: AbortSignal.timeout(15000)
  };
  if (tokenSaatIni) {
    opsi.headers.Authorization = `Bearer ${tokenSaatIni}`;
  }
  if (body !== undefined) {
    opsi.headers['Content-Type'] = 'application/json';
    opsi.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(API_URL + jalur, opsi);
  } catch (err) {
    return { gagalJaringan: true };
  }

  const teks = await res.text();
  let data = null;
  if (teks !== '') {
    try {
      data = JSON.parse(teks);
    } catch (err) {
      data = teks;
    }
  }
  return { status: res.status, data };
}

function tampilkan(hasil, cetakData) {
  if (hasil.gagalJaringan) {
    console.log(`\n[GAGAL] Tidak dapat terhubung ke server di ${API_URL}.`);
    console.log('        Pastikan server berjalan (node --env-file=.env server.js).');
    return false;
  }
  const nama = NAMA_STATUS[hasil.status] || '';
  if (hasil.status >= 400) {
    const pesan = hasil.data && hasil.data.error ? hasil.data.error : 'Permintaan ditolak server';
    console.log(`\n[GAGAL ${hasil.status} ${nama}] ${pesan}`);
    return false;
  }
  console.log(`\n[BERHASIL ${hasil.status} ${nama}]`);
  if (cetakData) cetakData(hasil.data);
  return true;
}

const tanggal = (iso) => (iso ? iso.slice(0, 10) : '-');

function cetakObjek(obj) {
  for (const [kunci, nilai] of Object.entries(obj)) {
    const teks = nilai === null ? '-' : typeof nilai === 'object' ? JSON.stringify(nilai) : nilai;
    console.log(`  ${kunci.padEnd(16)}: ${teks}`);
  }
}

function cetakTabel(daftar, ubah) {
  if (!Array.isArray(daftar) || daftar.length === 0) {
    console.log('  (tidak ada data)');
    return;
  }
  console.table(ubah ? daftar.map(ubah) : daftar);
  console.log(`  Jumlah: ${daftar.length}`);
}

async function tanya(pertanyaan) {
  return (await rl.question(pertanyaan)).trim();
}

async function tanyaDenganDefault(label, nilaiLama) {
  const jawab = await tanya(`${label} [${nilaiLama === null ? '-' : nilaiLama}]: `);
  return jawab === '' ? nilaiLama : jawab;
}

async function tanyaId(label) {
  return encodeURIComponent(await tanya(`${label}: `));
}

function keAngka(teks) {
  const angka = Number(teks);
  return teks === '' || Number.isNaN(angka) ? teks : angka;
}

// ---------- menu autentikasi ----------
async function menuLogin() {
  const username = await tanya('Username: ');
  const password = await tanya('Password: ');
  const hasil = await panggil('POST', '/login', { username, password });
  if (tampilkan(hasil)) {
    tokenSaatIni = hasil.data.token;
    infoPengguna = username;
    console.log(`  Login berhasil sebagai "${username}". Token aktif selama ${hasil.data.expiresIn} detik.`);
  }
}

async function menuLogout() {
  tokenSaatIni = null;
  infoPengguna = null;
  console.log('\n[INFO] Token dihapus. Anda sekarang berstatus belum login.');
}

// ---------- menu books (/v2) ----------
async function menuDaftarBuku() {
  console.log('Filter (kosongkan jika tidak dipakai):');
  const params = new URLSearchParams();
  for (const [nama, label] of [
    ['category', 'category'],
    ['author', 'author'],
    ['q', 'kata kunci (q)'],
    ['status', 'status (available/borrowed)']
  ]) {
    const nilai = await tanya(`  ${label}: `);
    if (nilai !== '') params.set(nama, nilai);
  }
  const query = params.toString();
  tampilkan(await panggil('GET', '/v2/books' + (query ? `?${query}` : '')), (data) => {
    cetakTabel(data, (b) => ({
      id: b.id,
      title: b.title,
      author: b.biblio.author,
      year: b.biblio.year,
      isbn: b.biblio.isbn,
      category: b.category,
      available: b.available
    }));
  });
}

async function menuCariOpenLibrary() {
  const q = await tanya('Kata kunci pencarian di Open Library: ');
  tampilkan(await panggil('GET', `/v2/books/search?q=${encodeURIComponent(q)}`), (data) => {
    cetakTabel(data.results);
  });
}

async function menuDetailBuku() {
  const id = await tanyaId('id buku');
  tampilkan(await panggil('GET', `/v2/books/${id}`), cetakObjek);
}

async function menuTambahBuku() {
  const isbn = await tanya('ISBN (10 atau 13 digit): ');
  const category = await tanya('category: ');
  console.log('Menghubungi Open Library...');
  tampilkan(await panggil('POST', '/v2/books', { isbn, category }), cetakObjek);
}

async function menuUbahBuku() {
  const id = await tanyaId('id buku yang diubah');
  const sekarang = await panggil('GET', `/v2/books/${id}`);
  if (!tampilkan(sekarang)) return;
  const b = sekarang.data;
  const title = await tanyaDenganDefault('title', b.title);
  const author = await tanyaDenganDefault('author', b.biblio.author);
  const year = await tanyaDenganDefault('year (ketik null untuk kosong)', b.biblio.year);
  const category = await tanyaDenganDefault('category', b.category);
  const tahun = year === 'null' || year === null ? null : keAngka(String(year));
  tampilkan(await panggil('PUT', `/v2/books/${id}`, { title, author, year: tahun, category }), cetakObjek);
}

async function menuHapusBuku() {
  const id = await tanyaId('id buku yang dihapus (butuh role admin)');
  tampilkan(await panggil('DELETE', `/v2/books/${id}`), () => console.log('  Buku berhasil dihapus.'));
}

// ---------- menu members (/v2) ----------
async function menuDaftarAnggota() {
  tampilkan(await panggil('GET', '/v2/members'), (data) => cetakTabel(data));
}

async function menuTambahAnggota() {
  const name = await tanya('name: ');
  const stambuk = await tanya('stambuk: ');
  tampilkan(await panggil('POST', '/v2/members', { name, stambuk }), cetakObjek);
}

async function menuHapusAnggota() {
  const id = await tanyaId('id anggota yang dihapus (butuh role admin)');
  tampilkan(await panggil('DELETE', `/v2/members/${id}`), () => console.log('  Anggota berhasil dihapus.'));
}

// ---------- menu loans (/v2) ----------
async function menuDaftarPinjaman() {
  tampilkan(await panggil('GET', '/v2/loans'), (data) => {
    cetakTabel(data, (p) => ({
      id: p.id,
      bookId: p.bookId,
      memberId: p.memberId,
      loanDate: tanggal(p.loanDate),
      dueDate: tanggal(p.dueDate),
      libur: p.dueDateHoliday && p.dueDateHoliday.isHoliday ? p.dueDateHoliday.holidayName : '-',
      status: p.status
    }));
  });
}

async function menuPinjamBuku() {
  const bookId = keAngka(await tanya('bookId: '));
  const memberId = keAngka(await tanya('memberId: '));
  tampilkan(await panggil('POST', '/v2/loans', { bookId, memberId }), cetakObjek);
}

async function menuKembalikanBuku() {
  const id = await tanyaId('id peminjaman yang dikembalikan');
  tampilkan(await panggil('PUT', `/v2/loans/${id}`), cetakObjek);
}

// ---------- menu informasi akademik & kampus (/v2) ----------
async function menuCariJurnal() {
  const q = await tanya('Topik/kata kunci jurnal (Crossref): ');
  tampilkan(await panggil('GET', `/v2/journals/search?q=${encodeURIComponent(q)}`), (data) => {
    console.log(`  Status sumber (${data.source}): ${data.sourceStatus}`);
    cetakTabel(data.results);
  });
}

async function menuInfoRuangBaca() {
  tampilkan(await panggil('GET', '/v2/library-info'), cetakObjek);
}

const MENU = [
  { judul: 'AUTENTIKASI', garis: true },
  { no: '1', teks: 'Login (dapatkan token Bearer)', aksi: menuLogin },
  { no: '2', teks: 'Logout (hapus token lokal)', aksi: menuLogout },
  { judul: 'BUKU (/v2)', garis: true },
  { no: '3', teks: 'Lihat daftar buku', aksi: menuDaftarBuku },
  { no: '4', teks: 'Cari buku di Open Library', aksi: menuCariOpenLibrary },
  { no: '5', teks: 'Detail buku', aksi: menuDetailBuku },
  { no: '6', teks: 'Tambah buku via ISBN (Open Library)', aksi: menuTambahBuku },
  { no: '7', teks: 'Ubah buku', aksi: menuUbahBuku },
  { no: '8', teks: 'Hapus buku (khusus admin)', aksi: menuHapusBuku },
  { judul: 'ANGGOTA (/v2)', garis: true },
  { no: '9', teks: 'Lihat daftar anggota', aksi: menuDaftarAnggota },
  { no: '10', teks: 'Tambah anggota', aksi: menuTambahAnggota },
  { no: '11', teks: 'Hapus anggota (khusus admin)', aksi: menuHapusAnggota },
  { judul: 'PEMINJAMAN (/v2)', garis: true },
  { no: '12', teks: 'Lihat daftar peminjaman', aksi: menuDaftarPinjaman },
  { no: '13', teks: 'Pinjam buku (cek libur Nager.Date)', aksi: menuPinjamBuku },
  { no: '14', teks: 'Kembalikan buku', aksi: menuKembalikanBuku },
  { judul: 'LAYANAN KAMPUS & JURNAL (/v2)', garis: true },
  { no: '15', teks: 'Cari jurnal ilmiah (Crossref)', aksi: menuCariJurnal },
  { no: '16', teks: 'Info Ruang Baca & Cuaca Untad (Open-Meteo)', aksi: menuInfoRuangBaca }
];

function cetakMenu() {
  console.log('\n====== RUANG BACA TI UNTAD - KELOMPOK 7 ======');
  console.log(`Status Login: ${infoPengguna ? `Login sebagai ${infoPengguna}` : 'Belum login'}`);
  for (const m of MENU) {
    if (m.judul) console.log(`-- ${m.judul}`);
    else console.log(`  ${m.no.padStart(2)}. ${m.teks}`);
  }
  console.log('   0. Keluar');
}

async function main() {
  console.log(`Client terhubung ke: ${API_URL}`);
  while (true) {
    cetakMenu();
    const pilihan = await tanya('Pilih menu: ');
    if (pilihan === '0') break;
    const menu = MENU.find((m) => m.no === pilihan);
    if (!menu) {
      console.log('\n[GAGAL] Pilihan tidak dikenal.');
      continue;
    }
    try {
      await menu.aksi();
    } catch (err) {
      console.log('\n[GAGAL] Terjadi kesalahan pada client.');
    }
  }
  console.log('Sampai jumpa.');
  rl.close();
}

main();

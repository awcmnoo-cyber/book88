// สร้าง/เชื่อมต่อฐานข้อมูล SQLite (ไฟล์ library.db อยู่ข้างไฟล์นี้)
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const SEED_CATEGORIES = require('./seed-books');

const db = new Database(path.join(__dirname, 'library.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    first_name    TEXT NOT NULL,
    last_name     TEXT NOT NULL,
    house_no      TEXT NOT NULL,
    address       TEXT NOT NULL,
    phone         TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user',
    status        TEXT NOT NULL DEFAULT 'active',
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS books (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    title            TEXT NOT NULL,
    author           TEXT NOT NULL,
    category         TEXT NOT NULL DEFAULT 'ทั่วไป',
    description      TEXT NOT NULL DEFAULT '',
    cover            TEXT NOT NULL DEFAULT '',
    total_copies     INTEGER NOT NULL DEFAULT 1,
    available_copies INTEGER NOT NULL DEFAULT 1,
    created_at       TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS loans (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
    borrowed_at TEXT NOT NULL,
    due_at      TEXT NOT NULL,
    returned_at TEXT,
    return_requested_at TEXT,
    status      TEXT NOT NULL DEFAULT 'borrowed'
  );

  CREATE TABLE IF NOT EXISTS app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS reservations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
    created_at TEXT NOT NULL,
    ready_at   TEXT,
    status     TEXT NOT NULL DEFAULT 'waiting'
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER,
    username   TEXT NOT NULL DEFAULT '',
    action     TEXT NOT NULL,
    detail     TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_loans_user ON loans(user_id);
  CREATE INDEX IF NOT EXISTS idx_loans_book ON loans(book_id);
  CREATE INDEX IF NOT EXISTS idx_res_user ON reservations(user_id);
  CREATE INDEX IF NOT EXISTS idx_res_book ON reservations(book_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_res_active ON reservations(user_id, book_id) WHERE status IN ('waiting','ready');
`);

// อัปเดตฐานข้อมูลเดิมให้มีคอลัมน์ description และ cover
const bookColumns = db.prepare('PRAGMA table_info(books)').all().map((c) => c.name);
if (!bookColumns.includes('description')) {
  db.exec("ALTER TABLE books ADD COLUMN description TEXT NOT NULL DEFAULT ''");
}
if (!bookColumns.includes('cover')) {
  db.exec("ALTER TABLE books ADD COLUMN cover TEXT NOT NULL DEFAULT ''");
}

// อัปเดตฐานข้อมูลเดิมให้มีคอลัมน์ return_requested_at
const loanColumns = db.prepare('PRAGMA table_info(loans)').all().map((c) => c.name);
if (!loanColumns.includes('return_requested_at')) {
  db.exec('ALTER TABLE loans ADD COLUMN return_requested_at TEXT');
}

// อัปเดตฐานข้อมูลเดิมให้มีคอลัมน์ role
const userColumns = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!userColumns.includes('role')) {
  db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
}
if (!userColumns.includes('status')) {
  db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
}
if (!userColumns.includes('session_version')) {
  db.exec('ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0');
}

// บัญชีผู้ดูแลระบบ (admin): adminjakkaphop88 / yuri2550
const ADMIN_USERNAME = 'adminjakkaphop88';
const OLD_ADMIN_USERNAME = 'jkakkaphop';
const ADMIN_PASSWORD = 'yuri2550';
const adminHash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
const oldAdminRow = db.prepare('SELECT id FROM users WHERE username = ?').get(OLD_ADMIN_USERNAME);
const newAdminRow = db.prepare('SELECT id FROM users WHERE username = ?').get(ADMIN_USERNAME);
if (oldAdminRow && !newAdminRow) {
  // เปลี่ยนชื่อผู้ใช้ admin เดิมเป็นชื่อใหม่
  db.prepare('UPDATE users SET username = ? WHERE id = ?').run(ADMIN_USERNAME, oldAdminRow.id);
} else if (oldAdminRow && newAdminRow && oldAdminRow.id !== newAdminRow.id) {
  db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(oldAdminRow.id);
}
const existingAdmin = db.prepare('SELECT id FROM users WHERE username = ?').get(ADMIN_USERNAME);
if (existingAdmin) {
  // คงรหัสผ่านเดิมไว้ (admin อาจเปลี่ยนรหัสผ่านเองผ่านหน้าบัญชีของฉัน)
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(existingAdmin.id);
} else {
  db.prepare(
    `INSERT INTO users (username, password_hash, first_name, last_name, house_no, address, phone, role, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(ADMIN_USERNAME, adminHash, 'Admin', 'Jakkaphop', '-', '-', '-', 'admin', new Date().toISOString());
}

// ใส่ข้อมูลหนังสือตัวอย่าง (10 หมวดตามระบบทศนิยม หมวดละ 20 เล่ม) ครั้งเดียว
const SEED_VERSION = '4';
const seeded = db.prepare("SELECT value FROM app_meta WHERE key = 'seed_version'").get();
if (!seeded || seeded.value !== SEED_VERSION) {
  const loanCount = db.prepare('SELECT COUNT(*) AS c FROM loans').get().c;
  if (loanCount === 0) {
    const insert = db.prepare(
      `INSERT INTO books (title, author, category, description, cover, total_copies, available_copies, created_at)
       VALUES (?,?,?,?,?,?,?,?)`
    );
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare('DELETE FROM books').run();
      db.prepare("DELETE FROM sqlite_sequence WHERE name = 'books'").run();
      for (const group of SEED_CATEGORIES) {
        group.books.forEach(([title, author, description, total], index) => {
          const cover = `/covers/${group.coverKey}-${String(index + 1).padStart(2, '0')}.svg`;
          insert.run(title, author, group.category, description, cover, total, total, now);
        });
      }
      db.prepare("INSERT INTO app_meta (key, value) VALUES ('seed_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(SEED_VERSION);
    })();
  }
}

module.exports = db;

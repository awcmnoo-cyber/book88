// เซิร์ฟเวอร์ Express: API ผู้ใช้ (สมัคร/ล็อกอิน), หนังสือ และการยืม-คืน
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { backupNow } = require('./backup-db');

const app = express();
const PORT = Number(process.env.PORT) || 3888;
const LOAN_DAYS_DEFAULT = 7;
const MAX_LOAN_DAYS = 30;

app.disable('x-powered-by');

// ---------- ความปลอดภัยพื้นฐาน ----------
// 1) ส่ง header ป้องกันการโจมตีที่พบบ่อย
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});

// 2) จำกัดขนาดข้อมูลที่ส่งเข้ามา
app.use(express.json({ limit: '100kb' }));

// 3) กัน CSRF: คำขอที่เปลี่ยนข้อมูลต้องมาจากเว็บนี้เท่านั้น
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === req.headers.host;
    } catch (e) {
      sameHost = false;
    }
    if (!sameHost) return res.status(403).json({ error: 'คำขอไม่ได้รับอนุญาต' });
  }
  next();
});

// 4) จำกัดจำนวนครั้งที่ลองล็อกอิน/สมัคร (กันเดารหัสผ่าน)
const authAttempts = new Map();
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 20;
function authRateLimit(req, res, next) {
  const key = (req.ip || '') + ':' + req.path;
  const now = Date.now();
  let entry = authAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + AUTH_WINDOW_MS };
    authAttempts.set(key, entry);
  }
  entry.count++;
  if (entry.count > AUTH_MAX_ATTEMPTS) {
    res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).json({ error: 'ลองหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' });
  }
  next();
  if (authAttempts.size > 5000) authAttempts.clear();
}

// 5) session secret แบบสุ่มและเก็บถาวรในฐานข้อมูล (ไม่ hardcode ในโค้ด)
let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  const saved = db.prepare("SELECT value FROM app_meta WHERE key = 'session_secret'").get();
  if (saved && saved.value) {
    sessionSecret = saved.value;
  } else {
    sessionSecret = crypto.randomBytes(32).toString('hex');
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('session_secret', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
      sessionSecret
    );
  }
}

app.use(
  session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 24 }
  })
);
app.use(express.static(path.join(__dirname, 'public')));

// ---------- ตัวช่วย ----------
const wrap = (fn) => (req, res, next) => {
  try {
    fn(req, res, next);
  } catch (err) {
    next(err);
  }
};
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const httpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};
function audit(req, action, detail) {
  try {
    const u = db.prepare('SELECT username FROM users WHERE id = ?').get(req.session.userId);
    db.prepare('INSERT INTO audit_log (user_id, username, action, detail, created_at) VALUES (?,?,?,?,?)').run(
      req.session.userId || null,
      u ? u.username : '',
      action,
      detail || '',
      new Date().toISOString()
    );
  } catch (e) {
    /* บันทึกไม่สำเร็จไม่ทำให้คำขอหลักพัง */
  }
}
function sessionValid(user, session) {
  return !!user && (session.sv || 0) === (user.session_version || 0);
}
function requireLogin(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
  }
  const user = db.prepare('SELECT status, session_version FROM users WHERE id = ?').get(req.session.userId);
  if (!sessionValid(user, req.session)) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
  }
  if (user.status === 'suspended') {
    return res.status(403).json({ error: 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ' });
  }
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
  }
  const user = db.prepare('SELECT id, role, session_version FROM users WHERE id = ?').get(req.session.userId);
  if (!sessionValid(user, req.session)) {
    req.session.destroy(() => {});
    return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบก่อน' });
  }
  if (user.role !== 'admin') {
    return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบเท่านั้น' });
  }
  next();
}
function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    first_name: u.first_name,
    last_name: u.last_name,
    house_no: u.house_no,
    address: u.address,
    phone: u.phone,
    role: u.role || 'user',
    status: u.status || 'active'
  };
}

// ---------- ระบบล็อกอิน ----------
app.post(
  '/api/auth/register',
  authRateLimit,
  wrap((req, res) => {
    const username = str(req.body.username).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const first_name = str(req.body.first_name);
    const last_name = str(req.body.last_name);
    const house_no = str(req.body.house_no);
    const address = str(req.body.address);
    const phone = str(req.body.phone);

    if (!/^[a-zA-Z0-9_]{3,30}$/.test(username)) {
      return res.status(400).json({ error: 'ชื่อผู้ใช้ต้องเป็นอังกฤษหรือตัวเลข 3-30 ตัว ใช้ _ ได้' });
    }
    if (password.length < 8 || password.length > 72) {
      return res.status(400).json({ error: 'รหัสผ่านต้องมี 8-72 ตัวอักษร' });
    }
    if (!first_name || !last_name) {
      return res.status(400).json({ error: 'กรุณากรอกชื่อและนามสกุล' });
    }
    if (first_name.length > 80 || last_name.length > 80) {
      return res.status(400).json({ error: 'ชื่อและนามสกุลต้องไม่เกิน 80 ตัวอักษร' });
    }
    if (!house_no) {
      return res.status(400).json({ error: 'กรุณากรอกเลขที่บ้าน' });
    }
    if (house_no.length > 50) {
      return res.status(400).json({ error: 'เลขที่บ้านยาวเกินไป' });
    }
    if (!address) {
      return res.status(400).json({ error: 'กรุณากรอกที่อยู่' });
    }
    if (address.length > 255) {
      return res.status(400).json({ error: 'ที่อยู่ยาวเกินไป' });
    }
    if (!/^[0-9+\-\s]{9,15}$/.test(phone)) {
      return res.status(400).json({ error: 'กรุณากรอกเบอร์โทรให้ถูกต้อง (ตัวเลข 9-15 ตัว)' });
    }

    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (exists) {
      return res.status(409).json({ error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' });
    }

    const hash = bcrypt.hashSync(password, 10);
    const info = db
      .prepare(
        `INSERT INTO users (username, password_hash, first_name, last_name, house_no, address, phone, created_at)
         VALUES (?,?,?,?,?,?,?,?)`
      )
      .run(username, hash, first_name, last_name, house_no, address, phone, new Date().toISOString());

    // สร้าง session ใหม่หลังล็อกอิน (กัน session fixation)
    const newId = Number(info.lastInsertRowid);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' });
      req.session.userId = newId;
      req.session.sv = 0;
      req.session.save((saveErr) => {
        if (saveErr) return res.status(500).json({ error: 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' });
        res.status(201).json({ user: publicUser(user) });
      });
    });
  })
);

app.post(
  '/api/auth/login',
  authRateLimit,
  wrap((req, res) => {
    const username = str(req.body.username).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!username || !password) {
      return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
    }
    if (username.length > 50 || password.length > 200) {
      return res.status(400).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    }
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    }
    if (user.status === 'suspended') {
      return res.status(403).json({ error: 'บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ' });
    }
    // สร้าง session ใหม่หลังล็อกอิน (กัน session fixation)
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' });
              req.session.userId = user.id;
        req.session.sv = user.session_version || 0;
        req.session.save((saveErr) => {
        if (saveErr) return res.status(500).json({ error: 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' });
        res.json({ user: publicUser(user) });
      });
    });
  })
);

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

app.get('/api/auth/me', (req, res) => {
  if (!req.session.userId) {
    return res.json({ user: null });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
  if (!user || user.status === 'suspended' || !sessionValid(user, req.session)) {
    req.session.destroy(() => {});
    return res.json({ user: null });
  }
  res.json({ user: publicUser(user) });
});

// เปลี่ยนรหัสผ่าน (ต้องยืนยันรหัสผ่านเดิม)
app.post(
  '/api/auth/change-password',
  requireLogin,
  wrap((req, res) => {
    const current = typeof req.body.current_password === 'string' ? req.body.current_password : '';
    const next = typeof req.body.new_password === 'string' ? req.body.new_password : '';
    if (!current) {
      return res.status(400).json({ error: 'กรุณากรอกรหัสผ่านเดิม' });
    }
    if (next.length < 8 || next.length > 72) {
      return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมี 8-72 ตัวอักษร' });
    }
    if (next === current) {
      return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม' });
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId);
    if (!user || !bcrypt.compareSync(current, user.password_hash)) {
      return res.status(400).json({ error: 'รหัสผ่านเดิมไม่ถูกต้อง' });
    }
    const newVersion = (user.session_version || 0) + 1;
    db.prepare('UPDATE users SET password_hash = ?, session_version = ? WHERE id = ?').run(
      bcrypt.hashSync(next, 10),
      newVersion,
      user.id
    );
    // ให้เซสชันปัจจุบันใช้ต่อได้ ส่วนอุปกรณ์อื่นถูกตัดออก
    req.session.sv = newVersion;
    req.session.save(() => res.json({ ok: true }));
  })
);

// ออกจากระบบทุกอุปกรณ์ (รวมอุปกรณ์นี้)
app.post(
  '/api/auth/logout-all',
  requireLogin,
  wrap((req, res) => {
    db.prepare('UPDATE users SET session_version = session_version + 1 WHERE id = ?').run(req.session.userId);
    req.session.destroy(() => {
      res.clearCookie('connect.sid');
      res.json({ ok: true });
    });
  })
);

// ---------- หนังสือ ----------
const activeLoanCount = (bookId) =>
  db.prepare('SELECT COUNT(*) AS c FROM loans WHERE book_id = ? AND returned_at IS NULL').get(bookId).c;

app.get(
  '/api/books',
  wrap((req, res) => {
    const q = str(req.query.q).slice(0, 100);
    let books;
    if (q) {
      const like = `%${q}%`;
      books = db
        .prepare(
          `SELECT books.*, (SELECT COUNT(*) FROM loans l WHERE l.book_id = books.id AND l.returned_at IS NULL) AS active_loans
           FROM books WHERE title LIKE ? OR author LIKE ? OR category LIKE ? OR description LIKE ? ORDER BY category ASC, id ASC`
        )
        .all(like, like, like, like);
    } else {
      books = db
        .prepare(
          `SELECT books.*, (SELECT COUNT(*) FROM loans l WHERE l.book_id = books.id AND l.returned_at IS NULL) AS active_loans
           FROM books ORDER BY category ASC, id ASC`
        )
        .all();
    }
    res.json({ books });
  })
);

app.post(
  '/api/books',
  requireAdmin,
  wrap((req, res) => {
    const title = str(req.body.title);
    const author = str(req.body.author);
    const category = str(req.body.category) || 'ทั่วไป';
    const description = str(req.body.description);
    const cover = str(req.body.cover);
    const total = Number(req.body.total_copies);

    if (!title || !author) {
      return res.status(400).json({ error: 'กรุณากรอกชื่อหนังสือและผู้แต่ง' });
    }
    if (title.length > 200 || author.length > 150 || category.length > 120) {
      return res.status(400).json({ error: 'ชื่อหนังสือ ผู้แต่ง หรือหมวดหมู่ยาวเกินไป' });
    }
    if (description.length > 500) {
      return res.status(400).json({ error: 'คำอธิบายต้องไม่เกิน 500 ตัวอักษร' });
    }
    if (cover && !/^(\/[^\s"'<>]*|https?:\/\/[^\s"'<>]+)$/.test(cover)) {
      return res.status(400).json({ error: 'URL รูปปกไม่ถูกต้อง (ใช้ได้เฉพาะ /covers/... หรือ http/https)' });
    }
    if (!Number.isInteger(total) || total < 1 || total > 1000) {
      return res.status(400).json({ error: 'จำนวนเล่มต้องเป็นจำนวนเต็มตั้งแต่ 1-1000' });
    }

    const info = db
      .prepare(
        `INSERT INTO books (title, author, category, description, cover, total_copies, available_copies, created_at)
         VALUES (?,?,?,?,?,?,?,?)`
      )
      .run(title, author, category, description, cover, total, total, new Date().toISOString());
    const book = db.prepare('SELECT * FROM books WHERE id = ?').get(info.lastInsertRowid);
    audit(req, 'เพิ่มหนังสือ', `#${book.id} ${book.title}`);
    res.status(201).json({ book });
  })
);

app.put(
  '/api/books/:id',
  requireAdmin,
  wrap((req, res) => {
    const id = Number(req.params.id);
    const book = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
    if (!book) {
      return res.status(404).json({ error: 'ไม่พบหนังสือเล่มนี้' });
    }

    const title = req.body.title !== undefined ? str(req.body.title) : book.title;
    const author = req.body.author !== undefined ? str(req.body.author) : book.author;
    const category = req.body.category !== undefined ? str(req.body.category) || 'ทั่วไป' : book.category;
    const description = req.body.description !== undefined ? str(req.body.description) : book.description;
    const cover = req.body.cover !== undefined ? str(req.body.cover) : book.cover;
    const total = req.body.total_copies !== undefined ? Number(req.body.total_copies) : book.total_copies;

    if (!title || !author) {
      return res.status(400).json({ error: 'กรุณากรอกชื่อหนังสือและผู้แต่ง' });
    }
    if (title.length > 200 || author.length > 150 || category.length > 120) {
      return res.status(400).json({ error: 'ชื่อหนังสือ ผู้แต่ง หรือหมวดหมู่ยาวเกินไป' });
    }
    if (description.length > 500) {
      return res.status(400).json({ error: 'คำอธิบายต้องไม่เกิน 500 ตัวอักษร' });
    }
    if (cover && !/^(\/[^\s"'<>]*|https?:\/\/[^\s"'<>]+)$/.test(cover)) {
      return res.status(400).json({ error: 'URL รูปปกไม่ถูกต้อง (ใช้ได้เฉพาะ /covers/... หรือ http/https)' });
    }
    if (!Number.isInteger(total) || total < 1 || total > 1000) {
      return res.status(400).json({ error: 'จำนวนเล่มต้องเป็นจำนวนเต็มตั้งแต่ 1-1000' });
    }
    const borrowed = activeLoanCount(id);
    if (total < borrowed) {
      return res.status(400).json({ error: `ตั้งจำนวนน้อยกว่าที่กำลังถูกยืมอยู่ (${borrowed} เล่ม) ไม่ได้` });
    }

    db.prepare(
      'UPDATE books SET title = ?, author = ?, category = ?, description = ?, cover = ?, total_copies = ?, available_copies = ? WHERE id = ?'
    ).run(title, author, category, description, cover, total, total - borrowed, id);
    const updated = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
    audit(req, 'แก้ไขหนังสือ', `#${id} ${updated.title}`);
    res.json({ book: updated });
  })
);

app.delete(
  '/api/books/:id',
  requireAdmin,
  wrap((req, res) => {
    const id = Number(req.params.id);
    const book = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
    if (!book) {
      return res.status(404).json({ error: 'ไม่พบหนังสือเล่มนี้' });
    }
    if (activeLoanCount(id) > 0) {
      return res.status(400).json({ error: 'ลบไม่ได้ เพราะหนังสือเล่มนี้กำลังถูกยืมอยู่' });
    }
    const history = db.prepare('SELECT COUNT(*) AS c FROM loans WHERE book_id = ?').get(id).c;
    if (history > 0) {
      return res.status(400).json({ error: 'ลบไม่ได้ เพราะมีประวัติการยืมแล้ว (แก้ไขข้อมูลแทนได้)' });
    }
    db.prepare('DELETE FROM reservations WHERE book_id = ?').run(id);
    db.prepare('DELETE FROM books WHERE id = ?').run(id);
    audit(req, 'ลบหนังสือ', `#${id} ${book.title}`);
    res.json({ ok: true });
  })
);

// ---------- การยืม-คืน ----------
const LOAN_SELECT = `
  SELECT l.*, b.title, b.author, b.category,
         u.first_name, u.last_name, u.username
  FROM loans l
  JOIN books b ON b.id = l.book_id
  JOIN users u ON u.id = l.user_id
`;

function reservationPosition(id) {
  const r = db.prepare('SELECT * FROM reservations WHERE id = ?').get(id);
  if (!r) return 0;
  return db
    .prepare(
      `SELECT COUNT(*) AS c FROM reservations
       WHERE book_id = ? AND status IN ('waiting','ready')
         AND (created_at < ? OR (created_at = ? AND id <= ?))`
    )
    .get(r.book_id, r.created_at, r.created_at, r.id).c;
}
// เมื่อมีเล่มคืนกลับเข้าชั้น ให้คิวจองแรกที่รออยู่กลายเป็น "พร้อมให้ยืม"
function promoteReservation(bookId) {
  const next = db
    .prepare("SELECT id FROM reservations WHERE book_id = ? AND status = 'waiting' ORDER BY created_at ASC, id ASC LIMIT 1")
    .get(bookId);
  if (next) {
    db.prepare("UPDATE reservations SET status = 'ready', ready_at = ? WHERE id = ?").run(new Date().toISOString(), next.id);
  }
}

function decorateLoan(row) {
  return {
    ...row,
    status: row.returned_at
      ? 'returned'
      : row.status === 'pending'
        ? 'pending'
        : new Date(row.due_at) < new Date()
          ? 'overdue'
          : 'borrowed'
  };
}
function getLoan(id) {
  const row = db.prepare(`${LOAN_SELECT} WHERE l.id = ?`).get(id);
  return row ? decorateLoan(row) : null;
}
function getMyLoans(userId) {
  return db
    .prepare(`${LOAN_SELECT} WHERE l.user_id = ? ORDER BY (l.returned_at IS NULL) DESC, l.borrowed_at DESC`)
    .all(userId)
    .map(decorateLoan);
}

// ยืมหนังสือ (ต้องล็อกอิน)
app.post(
  '/api/loans',
  requireLogin,
  wrap((req, res) => {
    const bookId = Number(req.body.book_id);
    let days = Number(req.body.days);
    if (!Number.isInteger(bookId)) {
      return res.status(400).json({ error: 'กรุณาเลือกหนังสือ' });
    }
    if (!Number.isInteger(days)) days = LOAN_DAYS_DEFAULT;
    if (days < 1 || days > MAX_LOAN_DAYS) {
      return res.status(400).json({ error: `จำนวนวันยืมต้องอยู่ระหว่าง 1-${MAX_LOAN_DAYS} วัน` });
    }

    const borrow = db.transaction(() => {
      const book = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
      if (!book) throw httpError(400, 'ไม่พบหนังสือเล่มนี้');
      if (book.available_copies <= 0) throw httpError(400, 'หนังสือเล่มนี้ถูกยืมหมดแล้ว');

      const now = new Date();
      const due = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
      const info = db
        .prepare(
          `INSERT INTO loans (user_id, book_id, borrowed_at, due_at, returned_at, status)
           VALUES (?,?,?,?,NULL,'borrowed')`
        )
        .run(req.session.userId, bookId, now.toISOString(), due.toISOString());
      db.prepare('UPDATE books SET available_copies = available_copies - 1 WHERE id = ?').run(bookId);
      // ถ้าผู้ยืมมีคิวจองของเล่มนี้อยู่ ถือว่าจองสำเร็จ
      db.prepare(
        "UPDATE reservations SET status = 'fulfilled', ready_at = COALESCE(ready_at, ?) WHERE user_id = ? AND book_id = ? AND status IN ('waiting','ready')"
      ).run(now.toISOString(), req.session.userId, bookId);
      return Number(info.lastInsertRowid);
    });

    const loanId = borrow();
    res.status(201).json({ loan: getLoan(loanId) });
  })
);

// คืนหนังสือ (ต้องล็อกอิน และคืนได้เฉพาะเล่มที่ตัวเองยืม)
app.put(
  '/api/loans/:id/return',
  requireLogin,
  wrap((req, res) => {
    const id = Number(req.params.id);

    const giveBack = db.transaction(() => {
      const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
      if (!loan) throw httpError(404, 'ไม่พบรายการยืมนี้');
      if (loan.user_id !== req.session.userId) throw httpError(403, 'คืนได้เฉพาะหนังสือที่คุณยืมเอง');
      if (loan.returned_at) throw httpError(400, 'รายการนี้คืนแล้ว');
      if (loan.status === 'pending') throw httpError(400, 'ส่งคำขอคืนแล้ว รอผู้ดูแลตรวจสอบ');

      // ยังไม่ถือว่าคืนสำเร็จ: รอ admin ตรวจสอบและยืนยันก่อน
      db.prepare("UPDATE loans SET status = 'pending', return_requested_at = ? WHERE id = ?").run(
        new Date().toISOString(),
        id
      );
    });

    giveBack();
    res.json({ loan: getLoan(id) });
  })
);

// ผู้ดูแลยืนยันการคืน → ขึ้นสถานะคืนแล้วและคืนจำนวนหนังสือเข้าชั้น
app.put(
  '/api/loans/:id/confirm-return',
  requireAdmin,
  wrap((req, res) => {
    const id = Number(req.params.id);

    const confirm = db.transaction(() => {
      const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
      if (!loan) throw httpError(404, 'ไม่พบรายการยืมนี้');
      if (loan.returned_at) throw httpError(400, 'รายการนี้คืนแล้ว');
      if (loan.status !== 'pending') throw httpError(400, 'รายการนี้ยังไม่ได้ส่งคำขอคืน');

      db.prepare("UPDATE loans SET returned_at = ?, status = 'returned' WHERE id = ?").run(new Date().toISOString(), id);
      db.prepare('UPDATE books SET available_copies = MIN(total_copies, available_copies + 1) WHERE id = ?').run(loan.book_id);
      promoteReservation(loan.book_id);
    });

    confirm();
    const loan = getLoan(id);
    audit(req, 'ยืนยันการคืน', `รายการ #${id} · ${loan.title} · ${loan.first_name} ${loan.last_name}`);
    res.json({ loan });
  })
);

// ผู้ดูแลปฏิเสธคำขอคืน → กลับเป็นกำลังยืมเหมือนเดิม
app.put(
  '/api/loans/:id/reject-return',
  requireAdmin,
  wrap((req, res) => {
    const id = Number(req.params.id);
    const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(id);
    if (!loan) {
      return res.status(404).json({ error: 'ไม่พบรายการยืมนี้' });
    }
    if (loan.returned_at || loan.status !== 'pending') {
      return res.status(400).json({ error: 'รายการนี้ไม่ได้รอตรวจสอบการคืน' });
    }
    db.prepare("UPDATE loans SET status = 'borrowed', return_requested_at = NULL WHERE id = ?").run(id);
    const updatedLoan = getLoan(id);
    audit(req, 'ปฏิเสธการคืน', `รายการ #${id} · ${updatedLoan.title} · ${updatedLoan.first_name} ${updatedLoan.last_name}`);
    res.json({ loan: updatedLoan });
  })
);

// ประวัติการยืมของตัวเอง
app.get(
  '/api/loans/me',
  requireLogin,
  wrap((req, res) => {
    res.json({ loans: getMyLoans(req.session.userId) });
  })
);

// รายการยืมทั้งหมด (เฉพาะผู้ดูแลระบบ)
app.get(
  '/api/loans',
  requireAdmin,
  wrap((req, res) => {
    const rows = db.prepare(`${LOAN_SELECT} ORDER BY (l.returned_at IS NULL) DESC, l.borrowed_at DESC`).all();
    res.json({ loans: rows.map(decorateLoan) });
  })
);

// ---------- คิวจองหนังสือ ----------
app.post(
  '/api/reservations',
  requireLogin,
  wrap((req, res) => {
    const bookId = Number(req.body.book_id);
    if (!Number.isInteger(bookId)) {
      return res.status(400).json({ error: 'กรุณาเลือกหนังสือ' });
    }
    const book = db.prepare('SELECT * FROM books WHERE id = ?').get(bookId);
    if (!book) {
      return res.status(404).json({ error: 'ไม่พบหนังสือเล่มนี้' });
    }
    if (book.available_copies > 0) {
      return res.status(400).json({ error: 'หนังสือเล่มนี้ว่างให้ยืมอยู่ กดยืมได้เลย' });
    }
    const existing = db
      .prepare("SELECT id FROM reservations WHERE user_id = ? AND book_id = ? AND status IN ('waiting','ready')")
      .get(req.session.userId, bookId);
    if (existing) {
      return res.status(409).json({ error: 'คุณจองหนังสือเล่มนี้ไว้แล้ว' });
    }
    const now = new Date().toISOString();
    const info = db
      .prepare("INSERT INTO reservations (user_id, book_id, created_at, status) VALUES (?,?,?,'waiting')")
      .run(req.session.userId, bookId, now);
    const id = Number(info.lastInsertRowid);
    res.status(201).json({ reservation: { id, book_id: bookId, status: 'waiting', position: reservationPosition(id) } });
  })
);

app.get(
  '/api/reservations/me',
  requireLogin,
  wrap((req, res) => {
    const rows = db
      .prepare(
        `SELECT r.*, b.title, b.author, b.cover, b.available_copies, b.total_copies
         FROM reservations r JOIN books b ON b.id = r.book_id
         WHERE r.user_id = ? AND r.status IN ('waiting','ready')
         ORDER BY (r.status = 'ready') DESC, r.created_at ASC, r.id ASC`
      )
      .all(req.session.userId);
    res.json({
      reservations: rows.map((r) => ({ ...r, position: r.status === 'waiting' ? reservationPosition(r.id) : 1 }))
    });
  })
);

app.delete(
  '/api/reservations/:id',
  requireLogin,
  wrap((req, res) => {
    const id = Number(req.params.id);
    const r = db.prepare('SELECT * FROM reservations WHERE id = ?').get(id);
    if (!r) {
      return res.status(404).json({ error: 'ไม่พบรายการจองนี้' });
    }
    if (r.user_id !== req.session.userId) {
      return res.status(403).json({ error: 'ยกเลิกได้เฉพาะคิวจองของคุณเอง' });
    }
    if (!['waiting', 'ready'].includes(r.status)) {
      return res.status(400).json({ error: 'รายการจองนี้สิ้นสุดแล้ว' });
    }
    db.prepare("UPDATE reservations SET status = 'cancelled' WHERE id = ?").run(id);
    res.json({ ok: true });
  })
);

// ---------- การแจ้งเตือนในเว็บ ----------
function formatThaiDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
}
function formatThaiDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('th-TH', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

app.get(
  '/api/notifications',
  requireLogin,
  wrap((req, res) => {
    const now = Date.now();
    const soonMs = now + 3 * 24 * 60 * 60 * 1000;
    const rows = db
      .prepare(
        `SELECT l.*, b.title FROM loans l JOIN books b ON b.id = l.book_id
         WHERE l.user_id = ? AND l.returned_at IS NULL`
      )
      .all(req.session.userId);
    const items = [];
    for (const l of rows) {
      const due = new Date(l.due_at).getTime();
      if (l.status === 'pending') {
        items.push({ type: 'pending', text: `ส่งคำขอคืน "${l.title}" แล้ว รอผู้ดูแลตรวจสอบ`, href: 'loans.html' });
      } else if (due < now) {
        items.push({ type: 'overdue', text: `"${l.title}" เลยกำหนดคืนแล้ว (กำหนด ${formatThaiDate(l.due_at)})`, href: 'loans.html' });
      } else if (due <= soonMs) {
        items.push({ type: 'soon', text: `"${l.title}" ใกล้ครบกำหนดคืน (${formatThaiDate(l.due_at)})`, href: 'loans.html' });
      }
    }
    const ready = db
      .prepare(
        `SELECT r.id, b.title FROM reservations r JOIN books b ON b.id = r.book_id
         WHERE r.user_id = ? AND r.status = 'ready'`
      )
      .all(req.session.userId);
    for (const r of ready) {
      items.push({ type: 'ready', text: `หนังสือ "${r.title}" พร้อมให้ยืมแล้ว ตามคิวจองของคุณ`, href: 'loans.html#reservations' });
    }
    const user = db.prepare('SELECT role FROM users WHERE id = ?').get(req.session.userId);
    let adminCount = 0;
    if (user && user.role === 'admin') {
      adminCount = db.prepare("SELECT COUNT(*) AS c FROM loans WHERE returned_at IS NULL AND status = 'pending'").get().c;
      if (adminCount > 0) {
        items.push({ type: 'admin', target: 'admin', text: `มีคำขอคืนรอตรวจสอบ ${adminCount} รายการ`, href: 'admin.html' });
      }
    }
    const loanCount = items.filter((i) => i.target !== 'admin').length;
    res.json({ loanCount, adminCount, items });
  })
);

// ---------- ส่วนผู้ดูแลระบบ (admin) ----------
app.get(
  '/api/admin/stats',
  requireAdmin,
  wrap((req, res) => {
    const now = new Date().toISOString();
    const books = db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(total_copies),0) AS total, COALESCE(SUM(available_copies),0) AS available FROM books').get();
    const users = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'user'").get().c;
    const suspendedUsers = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'user' AND status = 'suspended'").get().c;
    const activeLoans = db.prepare('SELECT COUNT(*) AS c FROM loans WHERE returned_at IS NULL').get().c;
    const pendingReturns = db.prepare("SELECT COUNT(*) AS c FROM loans WHERE returned_at IS NULL AND status = 'pending'").get().c;
    const overdueLoans = db.prepare('SELECT COUNT(*) AS c FROM loans WHERE returned_at IS NULL AND due_at < ?').get(now).c;
    const returnedLoans = db.prepare('SELECT COUNT(*) AS c FROM loans WHERE returned_at IS NOT NULL').get().c;
    res.json({
      books: books.c,
      totalCopies: books.total,
      availableCopies: books.available,
      users,
      suspendedUsers,
      activeLoans,
      pendingReturns,
      overdueLoans,
      returnedLoans
    });
  })
);

app.get(
  '/api/admin/users',
  requireAdmin,
  wrap((req, res) => {
    const users = db
      .prepare(
        `SELECT u.id, u.username, u.first_name, u.last_name, u.house_no, u.address, u.phone, u.role, u.status, u.created_at,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id AND l.returned_at IS NULL) AS active_loans,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id AND l.returned_at IS NULL AND l.due_at < ?) AS overdue_loans,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id) AS total_loans,
                (SELECT MAX(l.borrowed_at) FROM loans l WHERE l.user_id = u.id) AS last_borrowed_at
         FROM users u
         ORDER BY u.id ASC`
      )
      .all(new Date().toISOString());
    res.json({ users });
  })
);

// ระงับ / เปิดใช้งานบัญชีผู้ใช้
app.patch(
  '/api/admin/users/:id/status',
  requireAdmin,
  wrap((req, res) => {
    const id = Number(req.params.id);
    const status = str(req.body.status);
    if (!['active', 'suspended'].includes(status)) {
      return res.status(400).json({ error: 'สถานะไม่ถูกต้อง' });
    }
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!user) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้นี้' });
    }
    if (user.role === 'admin') {
      return res.status(400).json({ error: 'ไม่สามารถเปลี่ยนสถานะบัญชีผู้ดูแลระบบได้' });
    }
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
    audit(req, status === 'suspended' ? 'ระงับผู้ใช้' : 'เปิดใช้งานผู้ใช้', `@${user.username} ${user.first_name} ${user.last_name}`);
    res.json({ id, status });
  })
);

// ลบผู้ใช้ (ลบได้เฉพาะคนที่ยังไม่มีประวัติการยืม)
app.delete(
  '/api/admin/users/:id',
  requireAdmin,
  wrap((req, res) => {
    const id = Number(req.params.id);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!user) {
      return res.status(404).json({ error: 'ไม่พบผู้ใช้นี้' });
    }
    if (user.role === 'admin') {
      return res.status(400).json({ error: 'ลบบัญชีผู้ดูแลระบบไม่ได้' });
    }
    const loans = db.prepare('SELECT COUNT(*) AS c FROM loans WHERE user_id = ?').get(id).c;
    if (loans > 0) {
      return res.status(400).json({ error: 'ลบไม่ได้ เพราะมีประวัติการยืมแล้ว (ใช้การระงับบัญชีแทนได้)' });
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    audit(req, 'ลบผู้ใช้', `@${user.username} ${user.first_name} ${user.last_name}`);
    res.json({ ok: true });
  })
);

// ---------- บันทึกการทำงานของผู้ดูแล (audit log) ----------
app.get(
  '/api/admin/audit',
  requireAdmin,
  wrap((req, res) => {
    const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100));
    const logs = db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(limit);
    res.json({ logs });
  })
);

// ---------- ส่งออกข้อมูล CSV ----------
const csvCell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
function sendCsv(res, filename, header, rows) {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(','));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('\uFEFF' + lines.join('\r\n'));
}
const LOAN_STATUS_TH = {
  borrowed: 'กำลังยืม',
  pending: 'รอตรวจสอบการคืน',
  overdue: 'เลยกำหนด',
  returned: 'คืนแล้ว'
};

app.get(
  '/api/admin/export/loans.csv',
  requireAdmin,
  wrap((req, res) => {
    const rows = db.prepare(`${LOAN_SELECT} ORDER BY l.borrowed_at DESC`).all().map(decorateLoan);
    sendCsv(
      res,
      'loans.csv',
      ['ลำดับ', 'ชื่อผู้ใช้', 'ชื่อ-นามสกุล', 'หนังสือ', 'ผู้แต่ง', 'เวลาเริ่มยืม', 'กำหนดคืน', 'เวลาที่คืน', 'สถานะ'],
      rows.map((l) => [
        l.id,
        l.username,
        `${l.first_name} ${l.last_name}`,
        l.title,
        l.author,
        formatThaiDateTime(l.borrowed_at),
        formatThaiDateTime(l.due_at),
        l.returned_at ? formatThaiDateTime(l.returned_at) : '',
        LOAN_STATUS_TH[l.status] || l.status
      ])
    );
  })
);

app.get(
  '/api/admin/export/users.csv',
  requireAdmin,
  wrap((req, res) => {
    const users = db
      .prepare(
        `SELECT u.*,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id AND l.returned_at IS NULL) AS active_loans,
                (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id) AS total_loans
         FROM users u ORDER BY u.id ASC`
      )
      .all();
    sendCsv(
      res,
      'users.csv',
      ['ลำดับ', 'ชื่อผู้ใช้', 'ชื่อ', 'นามสกุล', 'บ้านเลขที่', 'ที่อยู่', 'เบอร์โทร', 'บทบาท', 'สถานะ', 'วันที่สมัคร', 'ยืมอยู่', 'ยืมทั้งหมด'],
      users.map((u) => [
        u.id,
        u.username,
        u.first_name,
        u.last_name,
        u.house_no,
        u.address,
        u.phone,
        u.role === 'admin' ? 'ผู้ดูแลระบบ' : 'สมาชิก',
        u.status === 'suspended' ? 'ถูกระงับ' : 'ใช้งาน',
        formatThaiDateTime(u.created_at),
        u.active_loans,
        u.total_loans
      ])
    );
  })
);

// ---------- หน้า 404 ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'ไม่พบข้อมูลที่ร้องขอ' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));

// ---------- จัดการข้อผิดพลาด ----------
app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.status ? err.message : 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log('เปิดระบบแล้ว');
  // สำรองฐานข้อมูลอัตโนมัติตอนเปิดระบบ และทุก 24 ชั่วโมง (เก็บ 7 ชุดล่าสุด)
  backupNow({ quiet: true }).catch(() => {});
  setInterval(() => backupNow({ quiet: true }).catch(() => {}), 24 * 60 * 60 * 1000).unref();
});

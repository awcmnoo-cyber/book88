// สำรองฐานข้อมูล library.db ลงโฟลเดอร์ backups/ แล้วเก็บไว้ 7 ชุดล่าสุด
const fs = require('fs');
const path = require('path');

async function backupNow(opts = {}) {
  const db = require('./db');
  const dir = path.join(__dirname, 'backups');
  fs.mkdirSync(dir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(dir, `library-${stamp}.db`);
  await db.backup(dest);

  // เก็บไว้เฉพาะ 7 ไฟล์ล่าสุด
  const MAX_BACKUPS = 7;
  const files = fs.readdirSync(dir).filter((f) => /^library-.*\.db$/.test(f)).sort();
  while (files.length > MAX_BACKUPS) {
    fs.unlinkSync(path.join(dir, files.shift()));
  }

  if (!opts.quiet) console.log('สำรองฐานข้อมูลแล้ว: backups/' + path.basename(dest));
  return dest;
}

module.exports = { backupNow };

if (require.main === module) {
  backupNow()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('สำรองฐานข้อมูลไม่สำเร็จ:', err.message);
      process.exit(1);
    });
}

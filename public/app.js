// ตัวช่วยที่ทุกหน้าใช้ร่วมกัน: เรียก API, แสดงเมนูด้านบน, แจ้งเตือน, แปลงวันที่

async function api(url, options = {}) {
  const opts = {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  };
  const res = await fetch(url, opts);
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    /* ไม่มี body */
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || 'เกิดข้อผิดพลาด');
    err.status = res.status;
    throw err;
  }
  return data;
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

async function getMe() {
  try {
    const data = await api('/api/auth/me');
    return data.user || null;
  } catch (e) {
    return null;
  }
}

async function logout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch (e) {
    /* ออกจากระบบอยู่ดี */
  }
  location.href = 'index.html';
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' });
}

// วันที่ + เวลา (ชั่วโมง:นาที) เช่น 18 ธ.ค. 2569 14:30
function formatDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return (
    d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' }) +
    ' ' +
    d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
  );
}

let toastTimer;
function showToast(message, type = 'ok') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.className = 'toast' + (type === 'error' ? ' error' : '');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2800);
}

function showAlert(el, message) {
  el.textContent = message;
  el.hidden = !message;
}

// ค่า next ต้องเป็นหน้าในเว็บนี้เท่านั้น (กัน redirect ไปเว็บอื่น)
function safeNext(fallback = 'index.html') {
  const next = new URLSearchParams(location.search).get('next');
  if (next && /^[a-z0-9_\-]+\.html(\?[^#]*)?$/i.test(next)) return next;
  return fallback;
}

// แสดงตัวเลขแจ้งเตือนบนลิงก์เมนูที่ระบุ data-nav
function addNavBadge(scope, target, count) {
  if (!scope || !count) return;
  const link = scope.querySelector(`[data-nav="${target}"]`);
  if (!link) return;
  const badge = document.createElement('span');
  badge.className = 'nav-badge';
  badge.textContent = count > 99 ? '99+' : String(count);
  link.appendChild(badge);
}

async function loadNavBadges(scope) {
  try {
    const n = await api('/api/notifications');
    addNavBadge(scope, 'loans', n.loanCount);
    addNavBadge(scope, 'admin', n.adminCount);
    return n;
  } catch (e) {
    return null;
  }
}

// สร้างเมนูด้านบนใน <div id="header">
async function renderHeader(active, knownMe, opts = {}) {
  const me = knownMe !== undefined ? knownMe : await getMe();
  const host = document.getElementById('header');
  if (!host) return me;

  const userHtml = me
    ? `<span class="user-name">สวัสดี ${escapeHtml(me.first_name)} ${escapeHtml(me.last_name)}</span>
       <a class="btn btn-ghost btn-sm" href="account.html">บัญชีของฉัน</a>
       <button class="btn btn-ghost btn-sm" id="logoutBtn" type="button">ออกจากระบบ</button>`
    : `<a class="btn btn-ghost btn-sm" href="login.html">เข้าสู่ระบบ</a>
       <a class="btn btn-primary btn-sm" href="register.html">สมัครสมาชิก</a>`;

  const isAdmin = me && me.role === 'admin';

  // โหมด compact: ชื่อเว็บซ้าย ปุ่มเข้าสู่ระบบ/สมัครสมาชิกขวา (เมนูหลักอยู่ในแถบด้านซ้ายของหน้า)
  if (opts.compact) {
    const adminLink = isAdmin
      ? `<nav class="nav-links"><a href="admin.html" data-nav="admin" class="${active === 'admin' ? 'active' : ''}">จัดการหนังสือ</a></nav>`
      : '';
    host.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href="index.html">📚 jakkaphop book</a>
          ${adminLink}
          <div class="nav-user">${userHtml}</div>
        </div>
      </header>`;
    const compactBtn = document.getElementById('logoutBtn');
    if (compactBtn) compactBtn.addEventListener('click', logout);
    if (isAdmin) loadNavBadges(host);
    return me;
  }
  const links = [
    ['index.html', 'หน้าแรก', 'home'],
    ['loans.html', 'ยืม-คืนหนังสือ', 'loans']
  ];
  if (isAdmin) links.push(['admin.html', 'จัดการหนังสือ', 'admin']);
  if (me) links.push(['account.html', 'บัญชีของฉัน', 'account']);
  const linkHtml = links
    .map(
      ([href, label, key]) =>
        `<a href="${href}" data-nav="${key}" class="${key === active ? 'active' : ''}">${label}</a>`
    )
    .join('');

  host.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand" href="index.html">📚 jakkaphop book</a>
        <nav class="nav-links">${linkHtml}</nav>
        <div class="nav-user">${userHtml}</div>
      </div>
    </header>`;

  const btn = document.getElementById('logoutBtn');
  if (btn) btn.addEventListener('click', logout);
  if (me) {
    loadNavBadges(host);
    // อัปเดตตัวเลขความสนใจเป็นระยะ (เช่น มีคนยืนยันการคืน)
    setInterval(() => loadNavBadges(host), 60000);
  }
  return me;
}

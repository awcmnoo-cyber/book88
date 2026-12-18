// สร้างรูปปก SVG แบบไม่ซ้ำกัน 1 รูปต่อ 1 เล่ม (200 เล่ม)
// รูปแบบ: พื้นหลังไล่สี ธีมสี และลวดลายต่างกันทุกเล่ม + ไอคอนประจำหมวด + ชื่อหนังสือ/ผู้แต่ง
const fs = require('fs');
const path = require('path');
const SEED = require('./seed-books');

const OUT = path.join(__dirname, 'public', 'covers');
fs.mkdirSync(OUT, { recursive: true });

const STYLE = {
  '000': { h1: 192, h2: 160, sat: 52, light: 26, icon: 'computer', en: 'COMPUTERS & GENERAL KNOWLEDGE' },
  '100': { h1: 268, h2: 330, sat: 44, light: 30, icon: 'philosophy', en: 'PHILOSOPHY & PSYCHOLOGY' },
  '200': { h1: 36, h2: 8, sat: 62, light: 32, icon: 'religion', en: 'RELIGION' },
  '300': { h1: 218, h2: 8, sat: 48, light: 28, icon: 'society', en: 'SOCIAL SCIENCES & LAW' },
  '400': { h1: 288, h2: 196, sat: 42, light: 30, icon: 'language', en: 'LANGUAGES' },
  '500': { h1: 165, h2: 206, sat: 52, light: 24, icon: 'science', en: 'SCIENCE' },
  '600': { h1: 24, h2: 196, sat: 56, light: 28, icon: 'tech', en: 'TECHNOLOGY & APPLIED SCIENCE' },
  '700': { h1: 340, h2: 28, sat: 56, light: 32, icon: 'art', en: 'ARTS & ENTERTAINMENT' },
  '800': { h1: 12, h2: 280, sat: 50, light: 28, icon: 'book', en: 'LITERATURE' },
  '900': { h1: 144, h2: 40, sat: 44, light: 24, icon: 'globe', en: 'GEOGRAPHY & HISTORY' }
};

const FONT = "'Noto Sans Thai', 'Leelawadee UI', 'Tahoma', 'Sarabun', sans-serif";

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ประมาณความกว้างของข้อความเทียบกับขนาดฟอนต์ (หน่วยเป็น em)
function charWidth(ch) {
  if (/[\u0E00-\u0E7F]/.test(ch)) return 0.58;
  if (/[A-Z]/.test(ch)) return 0.68;
  if (/[0-9]/.test(ch)) return 0.6;
  if (/[a-z]/.test(ch)) return 0.54;
  if (ch === ' ') return 0.3;
  return 0.5;
}
function textWidth(text, fontSize) {
  let w = 0;
  for (const ch of String(text)) w += charWidth(ch) * fontSize;
  return w;
}

// ขึ้นบรรทัดใหม่เฉพาะเมื่อจบวลี (ตามช่องว่าง) แล้วย่อ/ขยายฟอนต์ให้พอดีความกว้าง
function layoutTitle(text, maxWidth, maxFont) {
  const lines = String(text).trim().split(/\s+/).filter(Boolean);
  const widest = Math.max(...lines.map((ln) => textWidth(ln, 1)));
  const fontSize = Math.max(22, Math.min(maxFont, Math.floor(maxWidth / widest)));
  return { lines: lines.slice(0, 4), fontSize };
}

function iconSvg(name, cx, cy, size) {
  // ไอคอนเส้นสีขาวแบบเรียบ อยู่ในกรอบ 100x100 แล้วย่อ/ขยายตาม size
  const s = size / 100;
  const t = `translate(${cx - size / 2},${cy - size / 2}) scale(${s})`;
  const icons = {
    computer: `<rect x="16" y="18" width="68" height="46" rx="6"/><rect x="38" y="70" width="24" height="6" rx="3"/><rect x="28" y="80" width="44" height="6" rx="3"/><path d="M28 34h44M28 46h28" stroke-width="5" stroke-linecap="round" fill="none"/>`,
    philosophy: `<circle cx="50" cy="44" r="28" fill="none" stroke-width="6"/><path d="M50 26v36M38 44h24" stroke-width="6" stroke-linecap="round" fill="none"/><path d="M24 84c8-10 44-10 52 0" stroke-width="6" stroke-linecap="round" fill="none"/>`,
    religion: `<path d="M50 78c-10-14-10-32 0-48 10 16 10 34 0 48z"/><path d="M50 80c-18-2-30-14-32-30 16 2 28 12 32 30z"/><path d="M50 80c18-2 30-14 32-30-16 2-28 12-32 30z"/><rect x="20" y="80" width="60" height="7" rx="3.5"/>`,
    society: `<path d="M50 12 20 34h60z"/><rect x="24" y="40" width="9" height="38"/><rect x="45.5" y="40" width="9" height="38"/><rect x="67" y="40" width="9" height="38"/><rect x="16" y="80" width="68" height="8" rx="3"/>`,
    language: `<path d="M16 20h68v44H48L30 82V64H16z" fill="none" stroke-width="7" stroke-linejoin="round"/><path d="M30 36h40M30 50h26" stroke-width="6" stroke-linecap="round" fill="none"/>`,
    science: `<g fill="none" stroke-width="6"><ellipse cx="50" cy="50" rx="40" ry="16"/><ellipse cx="50" cy="50" rx="40" ry="16" transform="rotate(60 50 50)"/><ellipse cx="50" cy="50" rx="40" ry="16" transform="rotate(120 50 50)"/></g><circle cx="50" cy="50" r="8"/>`,
    tech: `<path d="M50 14l7 12 13-4 2 14 14 2-4 13 12 7-12 7 4 13-14 2-2 14-13-4-7 12-7-12-13 4-2-14-14-2 4-13-12-7 12-7-4-13 14-2 2-14 13 4z"/><circle cx="50" cy="50" r="13" fill="#000" fill-opacity=".28"/>`,
    art: `<path d="M50 12c-22 0-38 16-38 36 0 18 14 28 28 28 8 0 10 6 8 12-2 8 4 12 10 12 20 0 32-18 32-40 0-28-18-48-40-48z" fill="none" stroke-width="6"/><circle cx="34" cy="40" r="6"/><circle cx="52" cy="30" r="6"/><circle cx="68" cy="44" r="6"/><circle cx="60" cy="64" r="6"/>`,
    book: `<path d="M50 22c-10-6-24-8-36-6v56c12-2 26 0 36 6 10-6 24-8 36-6V16c-12-2-26 0-36 6z" fill="none" stroke-width="6" stroke-linejoin="round"/><path d="M50 22v56" stroke-width="6"/><path d="M24 34c6-1 12 0 16 1M24 48c6-1 12 0 16 1M60 35c4-1 10-2 16-1M60 49c4-1 10-2 16-1" stroke-width="4" fill="none" stroke-linecap="round"/>`,
    globe: `<circle cx="50" cy="50" r="36" fill="none" stroke-width="6"/><ellipse cx="50" cy="50" rx="16" ry="36" fill="none" stroke-width="5"/><path d="M16 38h68M16 62h68M50 14v72" stroke-width="5" fill="none"/>`
  };
  const body = icons[name] || icons.book;
  return `<g transform="${t}" fill="#fff" fill-opacity="0.92" stroke="#fff" stroke-opacity="0.92">${body}</g>`;
}

// ลวดลายพื้นหลัง 6 แบบ เลือกตามลำดับเล่ม + หมุน/ขยับตามเล่ม
function patternSvg(kind, i) {
  const rot = (i * 37) % 360;
  const op = 0.10;
  if (kind === 0) {
    const r = 90 + (i % 5) * 22;
    return `<g fill="none" stroke="#fff" stroke-opacity="${op}" stroke-width="26">
      <circle cx="${120 + (i % 3) * 180}" cy="${140 + (i % 4) * 120}" r="${r}"/>
      <circle cx="${520 - (i % 4) * 90}" cy="${680 - (i % 3) * 150}" r="${r * 0.8}"/>
      <circle cx="${300 + (i % 5) * 40}" cy="${430}" r="${r * 0.45}"/>
    </g>`;
  }
  if (kind === 1) {
    const gap = 36 + (i % 4) * 8;
    let lines = '';
    for (let x = -400; x < 1000; x += gap) {
      lines += `<rect x="${x}" y="-500" width="${gap / 2}" height="1800"/>`;
    }
    return `<g fill="#fff" fill-opacity="${op}" transform="rotate(${rot % 60} 300 400)">${lines}</g>`;
  }
  if (kind === 2) {
    const gap = 48 + (i % 3) * 8;
    let dots = '';
    for (let y = 30; y < 820; y += gap) {
      for (let x = 30 + ((y / gap) % 2) * (gap / 2); x < 620; x += gap) {
        dots += `<circle cx="${x}" cy="${y}" r="${6 + (i % 3)}"/>`;
      }
    }
    return `<g fill="#fff" fill-opacity="${op}">${dots}</g>`;
  }
  if (kind === 3) {
    const cx = i % 2 ? 520 : 80;
    const cy = i % 3 === 0 ? 120 : 720;
    let rings = '';
    for (let r = 70; r <= 520; r += 62 + (i % 3) * 6) {
      rings += `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
    }
    return `<g fill="none" stroke="#fff" stroke-opacity="${op}" stroke-width="20">${rings}</g>`;
  }
  if (kind === 4) {
    const step = 100 + (i % 3) * 20;
    let poly = '';
    for (let y = 60; y < 900; y += step) {
      poly += `<path d="M-20 ${y} L150 ${y - 70} L320 ${y} L490 ${y - 70} L660 ${y} V860 H-20 Z"/>`;
    }
    return `<g fill="#fff" fill-opacity="${op * 0.9}">${poly}</g>`;
  }
  // kind 5: วงกลมใหญ่ซ้อนเหลื่อม
  return `<g fill="#fff" fill-opacity="${op}">
      <circle cx="${430 - (i % 4) * 60}" cy="${180 + (i % 5) * 60}" r="${150 + (i % 3) * 30}"/>
      <circle cx="${140 + (i % 4) * 50}" cy="${620 - (i % 3) * 40}" r="${170 + (i % 4) * 20}" fill-opacity="${op * 0.6}"/>
      <rect x="-100" y="${360 + (i % 4) * 30}" width="800" height="${40 + (i % 3) * 14}" transform="rotate(${i % 2 ? -24 : 24} 300 400)" fill-opacity="${op * 0.7}"/>
    </g>`;
}

function makeCover(group, index, book) {
  const [title, author] = book;
  const st = STYLE[group.coverKey] || STYLE['000'];
  const i = index;
  const hueA = (st.h1 + i * 9) % 360;
  const hueB = (hueA + 26 + (i % 4) * 9) % 360;
  const lightA = st.light + (i % 5) * 3;
  const lightB = st.light + 12 + (i % 4) * 4;
  const angle = (i * 47) % 360;
  const id = `${group.coverKey}-${String(index + 1).padStart(2, '0')}`;
  const gid = 'g' + id.replace(/[^a-z0-9]/gi, '');

  // ชื่อเรื่องขึ้นบรรทัดใหม่หลังจบวลี และย่อฟอนต์ให้พอดีกับความกว้างปก
  const { lines, fontSize } = layoutTitle(title, 508, 64);
  const lineH = Math.round(fontSize * 1.34);
  const titleBlockH = lines.length * lineH;
  const authorSize = Math.max(16, Math.min(25, Math.floor(500 / textWidth(author, 1))));

  const iconAtBottom = i % 2 === 1;
  const iconCx = [110, 490, 300, 150, 450][i % 5];
  const iconCy = iconAtBottom ? 636 : 128;
  const iconSize = 150 + (i % 3) * 18;
  const areaTop = iconAtBottom ? 150 : 268;
  const areaBottom = iconAtBottom ? 548 : 698;
  const blockH = titleBlockH + 44;
  const titleTop = Math.round(areaTop + Math.max(0, (areaBottom - areaTop - blockH) / 2) + fontSize * 0.8);
  const authorY = Math.min(748, titleTop + (lines.length - 1) * lineH + 42);

  const titleSvg = lines
    .map((ln, k) => `<text x="300" y="${titleTop + k * lineH}" text-anchor="middle" font-family="${FONT}" font-size="${fontSize}" font-weight="800" fill="#ffffff">${esc(ln)}</text>`)
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800" role="img" aria-label="ปกหนังสือ ${esc(title)}">
  <defs>
    <linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1" gradientTransform="rotate(${angle % 90} .5 .5)">
      <stop offset="0%" stop-color="hsl(${hueA}, ${st.sat}%, ${lightA}%)"/>
      <stop offset="100%" stop-color="hsl(${hueB}, ${st.sat + 8}%, ${lightB}%)"/>
    </linearGradient>
    <linearGradient id="${gid}s" x1="0" y1="0" x2="0" y2="1">
      <stop offset="55%" stop-color="#000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000" stop-opacity=".45"/>
    </linearGradient>
    <clipPath id="${gid}c"><rect width="600" height="800" rx="0"/></clipPath>
  </defs>
  <g clip-path="url(#${gid}c)">
    <rect width="600" height="800" fill="url(#${gid})"/>
    ${patternSvg(i % 6, i)}
    <rect width="600" height="800" fill="url(#${gid}s)"/>
    <rect x="22" y="22" width="556" height="756" rx="18" fill="none" stroke="#fff" stroke-opacity=".45" stroke-width="3"/>

    <text x="50" y="68" font-family="${FONT}" font-size="19" font-weight="700" letter-spacing="2.4" fill="#fff" fill-opacity=".9">${esc(st.en)}</text>

    ${iconSvg(st.icon, iconCx, iconCy, iconSize)}

    ${titleSvg}
    <text x="300" y="${authorY}" text-anchor="middle" font-family="${FONT}" font-size="${authorSize}" font-weight="500" fill="#fff" fill-opacity=".9">${esc(author)}</text>

    <text x="300" y="764" text-anchor="middle" font-family="${FONT}" font-size="16" font-weight="600" letter-spacing="1.6" fill="#fff" fill-opacity=".75">JAKKAPHOP BOOK · ${String(index + 1).padStart(2, '0')}</text>
  </g>
</svg>
`;
}

let count = 0;
for (const group of SEED) {
  group.books.forEach((book, index) => {
    const file = `${group.coverKey}-${String(index + 1).padStart(2, '0')}.svg`;
    fs.writeFileSync(path.join(OUT, file), makeCover(group, index, book), 'utf8');
    count++;
  });
}
console.log('สร้างรูปปกแล้ว', count, 'รูป');

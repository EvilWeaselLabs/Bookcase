'use strict';
window.BC = window.BC || {};

BC.VERSION = '2.12';

// Small DOM builder: h('div', {class: 'x', onclick: fn}, child, 'text').
BC.h = function (tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const k in props) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c);
  return el;
};

BC.ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  dots: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  bookmark: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/>',
  type: '<path d="M3.5 19l5-14 5 14M5.4 14h6.2M14.5 19l3.5-9 3.5 9M15.7 16h4.6"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M20 3.5v4h-4"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>',
  undo: '<path d="M9 5L4 10l5 5"/><path d="M4 10h10a5.5 5.5 0 0 1 0 11h-3"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  view: '<rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1"/>'
};

BC.icon = function (name) {
  return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + BC.ICONS[name] + '</svg>';
};

BC.toast = (function () {
  let timer = 0;
  return function (msg, ms, isError) {
    const el = document.getElementById('toast');
    el.classList.toggle('error', !!isError);
    el.textContent = msg;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(timer);
    timer = setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { el.hidden = true; }, 250);
    }, ms || 2600);
  };
})();

BC.toastError = function (msg, ms) { BC.toast(msg, ms || 5000, true); };

// FNV-1a 32-bit, as hex.
BC.hash = function (str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
};

BC.mime = function (path) {
  const ext = path.split('.').pop().toLowerCase();
  return {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    svg: 'image/svg+xml', webp: 'image/webp', avif: 'image/avif',
    css: 'text/css', xhtml: 'application/xhtml+xml', html: 'text/html'
  }[ext] || 'application/octet-stream';
};

BC.ext = function (name) { const m = /\.([^./]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; };
BC.isBook = function (name) { return BC.ext(name) === 'epub' || BC.ext(name) === 'cbz'; };
BC.isImage = function (name) { return ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(BC.ext(name)); };

// A small JPEG copy of a cover image for the shelves.
BC.shrinkImage = async function (blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 480 / bmp.width);
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    if (out) return { buf: await out.arrayBuffer(), type: 'image/jpeg' };
  } catch (e) { /* SVG or undecodable: keep the original */ }
  return { buf: await blob.arrayBuffer(), type: blob.type };
};

BC.settings = (function () {
  const KEY = 'bookcase.settings';
  const defaults = { scale: 1, font: 'theme', align: 'left', spread: true, flow: 'pages', bg: 'theme', libView: 'grid', libSize: 'm', libText: false, comicSpread: true };
  let s;
  try { s = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch (e) { s = Object.assign({}, defaults); }
  s.defaults = defaults;
  s.save = function () {
    const out = {};
    for (const k in defaults) out[k] = s[k];
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* storage full or blocked */ }
  };
  return s;
})();

// Popup menu anchored to a button or opened at a point; one open at a time.
BC.menu = (function () {
  let el = null;

  function close() {
    if (el) { el.remove(); el = null; }
  }

  function open(content, at) {
    const anchor = at instanceof Element ? at : null;
    if (el && anchor && el.bcAnchor === anchor) { close(); return null; }
    close();
    el = BC.h('div', { class: 'popover', role: 'menu' }, content);
    el.bcAnchor = anchor;
    document.body.append(el);
    const w = el.offsetWidth, ht = el.offsetHeight, m = 10;
    let x, y;
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      x = r.right - w;
      y = r.bottom + 6;
    } else {
      x = at.x;
      y = at.y + 12;
      if (y + ht > window.innerHeight - m) y = at.y - ht - 12;
    }
    el.style.left = Math.max(m, Math.min(window.innerWidth - w - m, x)) + 'px';
    el.style.top = Math.max(m, Math.min(window.innerHeight - ht - m, y)) + 'px';
    return el;
  }

  function fill(content) {
    if (el) el.replaceChildren(...content.flat(Infinity).filter(c => c != null && c !== false));
  }

  document.addEventListener('pointerdown', e => {
    if (el && !el.contains(e.target) && !(el.bcAnchor && el.bcAnchor.contains(e.target))) close();
  }, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && el) { close(); e.stopPropagation(); }
  }, true);
  window.addEventListener('resize', close);

  return { open, close, fill, isOpen: () => !!el };
})();

BC.menuItem = function (label, fn, cls) {
  return BC.h('button', { class: cls || '', text: label, onclick: () => { BC.menu.close(); fn(); } });
};

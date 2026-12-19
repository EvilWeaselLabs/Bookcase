'use strict';
window.BC = window.BC || {};

BC.VERSION = '1.1';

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
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c);
  return el;
};

BC.ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  dots: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  bookmark: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/>',
  type: '<path d="M3.5 19l5-14 5 14M5.4 14h6.2M14.5 19l3.5-9 3.5 9M15.7 16h4.6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>'
};

BC.icon = function (name) {
  return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + BC.ICONS[name] + '</svg>';
};

BC.toast = (function () {
  let timer = 0;
  return function (msg, ms) {
    const el = document.getElementById('toast');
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

BC.settings = (function () {
  const KEY = 'bookcase.settings';
  const defaults = { scale: 1, font: 'theme', align: 'left', motion: true, spread: true };
  let s;
  try { s = Object.assign({}, defaults, JSON.parse(localStorage.getItem(KEY) || '{}')); }
  catch (e) { s = Object.assign({}, defaults); }
  s.save = function () {
    const out = {};
    for (const k in defaults) out[k] = s[k];
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* storage full or blocked */ }
  };
  return s;
})();

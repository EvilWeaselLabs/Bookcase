'use strict';

// Home screen: books in several layouts; tap to open, drag to move, long-press or right-click for a book menu; several can be selected and handled together.
BC.Library = (function () {
  const h = BC.h;
  const S = BC.settings;
  const MODES = [
    ['grid', 'Large covers'],
    ['shelves', 'Covers on shelves'],
    ['spines', 'Spines on shelves'],
    ['stacks', 'Stacked on their sides'],
    ['carousel', 'One at a time, sideways'],
    ['feed', 'One at a time, up and down']
  ];
  const SIZES = [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']];
  const LONG_PRESS_MS = 380;
  const ROW_VIEWS = { grid: 1, shelves: 1, spines: 1, stacks: 1 };

  let libEl, shelvesEl, emptyEl, backdropEl;
  let books = [];
  let states = new Map();
  const nodes = new Map();
  const coverUrls = new Map();
  const coverChecked = new Set();
  const customIds = new Set();
  let layoutKey = '';
  let press = null;
  let ghost = null;
  let suppressClickUntil = 0;
  let scrollRaf = 0;
  let slideRaf = 0;
  let lastSwapAt = 0;
  let wheelAt = 0;
  let lastArrange = null;
  let selecting = false;
  const selected = new Set();

  function init() {
    libEl = document.getElementById('library');
    shelvesEl = document.getElementById('shelves');
    emptyEl = document.getElementById('empty');
    backdropEl = document.getElementById('lib-backdrop');

    shelvesEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('touchmove', e => { if (press && (press.armed || press.started)) e.preventDefault(); }, { passive: false });
    shelvesEl.addEventListener('click', onClick);
    shelvesEl.addEventListener('contextmenu', onContextMenu);
    shelvesEl.addEventListener('keydown', e => {
      const node = e.target.closest && e.target.closest('.book');
      if (!node) return;
      if (e.key === 'Enter') activate(node.dataset.id);
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        const r = node.getBoundingClientRect();
        openMenu(node.dataset.id, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }
    });
    shelvesEl.addEventListener('scroll', () => {
      cancelAnimationFrame(slideRaf);
      slideRaf = requestAnimationFrame(updateCurrentSlide);
    }, { passive: true });
    shelvesEl.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('keydown', onKey);

    let t = 0;
    window.addEventListener('resize', () => {
      clearTimeout(t);
      t = setTimeout(() => { if (!libEl.hidden && currentKey() !== layoutKey) render(); }, 120);
    });
  }

  async function reload() {
    books = (await BC.DB.all('books')).filter(b => !b.missing || b.saved).sort((a, b) => a.order - b.order);
    states = new Map((await BC.DB.all('state')).map(s => [s.id, s]));
    for (const [id, url] of coverUrls) {
      if (!books.some(b => b.id === id)) { URL.revokeObjectURL(url); coverUrls.delete(id); }
    }
    if (books.some(b => !coverChecked.has(b.id))) {
      for (const c of await BC.DB.all('covers')) {
        if (!coverUrls.has(c.id)) coverUrls.set(c.id, URL.createObjectURL(new Blob([c.buf], { type: c.type })));
        if (c.custom) customIds.add(c.id); else customIds.delete(c.id);
      }
      books.forEach(b => coverChecked.add(b.id));
    }
    for (const id of selected) if (!books.some(b => b.id === id)) selected.delete(id);
    showCount();
    render();
  }

  // Drops the cached cover and book elements so the next reload shows the new cover.
  function forget(id) {
    if (coverUrls.has(id)) { URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); }
    coverChecked.delete(id);
    customIds.delete(id);
    for (const k of Array.from(nodes.keys())) if (k.endsWith('|' + id)) nodes.delete(k);
  }

  function setEditing(on) {
    libEl.classList.toggle('editing', on);
    requestAnimationFrame(measureHead);
    return on;
  }

  // Selecting several books.

  function setSelecting(on) {
    selecting = on;
    selected.clear();
    libEl.classList.toggle('selecting', on);
    selectionChanged();
    requestAnimationFrame(measureHead);
    return on;
  }

  // Selects every book, or none when all are selected already.
  function toggleAll() {
    const all = selected.size === books.length;
    selected.clear();
    if (!all) books.forEach(b => selected.add(b.id));
    selectionChanged();
  }

  function toggleSelected(id) {
    if (!selected.delete(id)) selected.add(id);
    selectionChanged();
  }

  function selectionChanged() {
    showCount();
    for (const n of shelvesEl.querySelectorAll('.book')) markSelected(n);
  }

  function markSelected(n) {
    n.classList.toggle('selected', selected.has(n.dataset.id));
    if (selecting) n.setAttribute('aria-pressed', selected.has(n.dataset.id));
    else n.removeAttribute('aria-pressed');
  }

  function showCount() {
    document.getElementById('select-count').textContent = selected.size + ' selected';
    document.getElementById('btn-select-all').textContent = books.length && selected.size === books.length ? 'Select none' : 'Select all';
  }

  function activate(id) {
    if (selecting) toggleSelected(id); else BC.App.openBook(id);
  }

  // Layout.

  function mode() { return MODES.some(m => m[0] === S.libView) ? S.libView : 'grid'; }
  function hasText() { const m = mode(); return m === 'grid' || m === 'carousel' || m === 'feed'; }
  function isSlides() { const m = mode(); return m === 'carousel' || m === 'feed'; }
  function phone() { return window.innerWidth < 600; }
  function size() { return S.libSize in { s: 1, m: 1, l: 1 } ? S.libSize : 'm'; }
  function width() { return shelvesEl.clientWidth || window.innerWidth; }
  function currentKey() { return mode() + '|' + size() + '|' + width(); }
  function hue(b) { return parseInt(BC.hash(b.title), 16) % 360; }
  function jitter(b, n) { return parseInt(BC.hash(b.id + n), 16) % 1000 / 1000; }
  function shelf(kids) { return h('div', { class: 'shelf' }, kids); }

  function measureHead() {
    libEl.style.setProperty('--head-h', shelvesEl.offsetTop + 'px');
  }

  function render() {
    const m = mode();
    libEl.dataset.view = m;
    libEl.classList.toggle('unreachable', BC.Server.on() && !BC.Server.isReachable());
    shelvesEl.className = 'view-' + m + ' size-' + size() + (S.libText ? ' show-text' : '');
    measureHead();
    layoutKey = currentKey();
    const kids = isRows() ? renderRows() : books.map(node);
    shelvesEl.replaceChildren(...kids);
    emptyEl.hidden = books.length > 0;
    const live = new Set(books.map(b => b.id));
    for (const k of Array.from(nodes.keys())) if (!live.has(k.split('|')[1])) nodes.delete(k);
    if (isSlides()) requestAnimationFrame(updateCurrentSlide);
  }

  function coversPerShelf(w) {
    const gap = phone() ? 10 : 22;
    const table = phone()
      ? { s: [44, 6, 14], m: [58, 5, 10], l: [96, 3, 5] }
      : { s: [84, 8, 14], m: [112, 5, 10], l: [170, 3, 7] };
    const [min, lo, hi] = table[size()];
    return Math.max(lo, Math.min(hi, Math.floor((w + gap) / (min + gap))));
  }

  // Spine thickness follows the file size, so long books look thicker.
  function spineDims(b) {
    const base = (phone() ? { s: 120, m: 160, l: 220 } : { s: 160, m: 220, l: 300 })[size()];
    const kb = Math.max(1, (b.size || 300000) / 1024);
    const t = Math.min(1, Math.max(0, (Math.log2(kb) - 7) / 5));
    return {
      width: Math.round(base * (0.11 + 0.08 * t) + jitter(b, 'w') * 5),
      height: Math.round(base * (0.86 + jitter(b, 'h') * 0.14))
    };
  }

  function stackBarWidth(w) {
    return Math.min((phone() ? { s: 120, m: 150, l: 220 } : { s: 150, m: 200, l: 270 })[size()], w - 24);
  }

  function lyingDims(b) {
    const s = spineDims(b);
    const bar = stackBarWidth(width());
    return {
      width: Math.round(bar * (0.86 + jitter(b, 'h') * 0.14)),
      height: Math.max(14, Math.round(s.width * 0.9)),
      shift: Math.round((jitter(b, 'x') - 0.5) * 12)
    };
  }

  // Row views: each book keeps its own row and spot, stored per view in book.place.

  function isRows() { return mode() in ROW_VIEWS; }

  // Spots per shelf, spots a book takes up, books per spot, and the shelf's column template.
  function grid() {
    const w = width();
    const m = mode();
    const inner = w - 12;
    if (m === 'grid') {
      const tile = (phone() ? { s: 92, m: 130, l: 170 } : { s: 140, m: 190, l: 260 })[size()];
      const gap = phone() ? 10 : 22;
      const cols = Math.max(1, Math.floor((inner + gap) / (tile + gap)));
      const cell = (inner - gap * (cols - 1)) / cols;
      return { cols, cap: 1, span: () => 1, pitch: cell + gap, template: 'repeat(' + cols + ', minmax(0, 1fr))', rowH: Math.round(cell * 1.5) + (S.libText ? 46 : 0) };
    }
    if (m === 'shelves') {
      const per = coversPerShelf(w);
      const gap = phone() ? 10 : 22;
      const cell = (inner - gap * (per - 1)) / per;
      return { cols: per, cap: 1, span: () => 1, pitch: cell + gap, template: 'repeat(' + per + ', minmax(0, 1fr))', rowH: Math.round(cell * 1.5) };
    }
    if (m === 'spines') {
      const unit = 6;
      const cols = Math.floor(inner / unit);
      const base = (phone() ? { s: 120, m: 160, l: 220 } : { s: 160, m: 220, l: 300 })[size()];
      return { cols, cap: 1, unit, span: b => Math.min(cols, Math.ceil((spineDims(b).width + 3) / unit)), pitch: unit, template: 'repeat(' + cols + ', ' + unit + 'px)', rowH: base };
    }
    const cap = { s: 8, m: 6, l: 4 }[size()];
    const gap = phone() ? 18 : 34;
    const bar = stackBarWidth(w);
    const cols = Math.max(1, Math.floor((inner + gap) / (bar + 16 + gap)));
    return { cols, cap, span: () => 1, pitch: (inner + gap) / cols, template: 'repeat(' + cols + ', minmax(0, 1fr))', rowH: Math.round(bar * 0.3) };
  }

  // Works out where every book sits; books being dragged go first, side by side from the target spot.
  function arrange(g, drag) {
    const m = mode();
    const key = (r, c) => r * 100000 + c;
    const used = new Map();
    const fits = (r, c, n) => {
      if (c < 0 || c + n > g.cols) return false;
      for (let k = 0; k < n; k++) if ((used.get(key(r, c + k)) || 0) >= g.cap) return false;
      return true;
    };
    const take = (r, c, n) => { for (let k = 0; k < n; k++) used.set(key(r, c + k), (used.get(key(r, c + k)) || 0) + 1); };
    const out = new Map();
    const place = (b, r, c, l) => {
      const n = g.span(b);
      c = Math.max(0, Math.min(c, g.cols - n));
      while (!fits(r, c, n)) { if (++c + n > g.cols) { r++; c = 0; } }
      take(r, c, n);
      out.set(b.id, { r, c, n, l });
    };
    const saved = [], unsaved = [];
    const dragged = drag ? drag.ids.map(id => books.find(b => b.id === id)).filter(Boolean) : [];
    books.forEach((b, i) => {
      if (dragged.includes(b)) return;
      if (b.place && b.place[m]) saved.push({ b, p: b.place[m], i });
      else unsaved.push(b);
    });
    const byPlace = (x, y) => x.p[0] - y.p[0] || x.p[1] - y.p[1] || (x.p[2] || 0) - (y.p[2] || 0) || x.i - y.i;
    if (dragged.length) {
      let r = drag.r, c = drag.c;
      dragged.forEach((b, i) => {
        place(b, r, c, drag.l - 0.5 + i / 10000);
        const v = out.get(b.id);
        r = v.r;
        c = g.cap > 1 ? v.c : v.c + v.n;
      });
      // Single-book spots that were taken swap: their books go where the dragged books came from.
      const taken = (r, c, n) => dragged.some(b => { const t = out.get(b.id); return t.r === r && c < t.c + t.n && c + n > t.c; });
      const from = dragged.map(b => ({ p: b.place && b.place[m], n: g.span(b) })).filter(x => x.p);
      if (g.cap === 1 && from.length) {
        const free = from.filter(x => !taken(x.p[0], x.p[1], x.n));
        const spots = free.length ? free : from;
        saved.filter(x => taken(x.p[0], x.p[1], g.span(x.b))).sort(byPlace).forEach((x, i) => {
          const p = spots[Math.min(i, spots.length - 1)].p;
          x.p = [p[0], p[1], 0];
        });
      }
    }
    saved.sort(byPlace);
    for (const { b, p } of saved) place(b, p[0], p[1], p[2] || 0);
    let er = 0, ec = 0;
    for (const v of out.values()) {
      const end = g.cap > 1 ? v.c : v.c + v.n;
      if (v.r > er || (v.r === er && end > ec)) { er = v.r; ec = end; }
    }
    for (const b of unsaved) { place(b, er, ec, 99); const v = out.get(b.id); er = v.r; ec = g.cap > 1 ? v.c : v.c + v.n; }
    // Number the books in each pile from the top.
    const piles = new Map();
    for (const [id, v] of out) { const k = key(v.r, v.c); if (!piles.has(k)) piles.set(k, []); piles.get(k).push([id, v]); }
    for (const list of piles.values()) list.sort((x, y) => x[1].l - y[1].l).forEach(([, v], i) => { v.l = i; });
    return out;
  }

  function renderRows() {
    const g = grid();
    const drag = press && press.started ? press.target : null;
    const pos = arrange(g, drag);
    shelvesEl.style.setProperty('--cols', g.template);
    shelvesEl.style.setProperty('--row-h', g.rowH + 'px');
    if (mode() === 'shelves') shelvesEl.style.setProperty('--per', g.cols);
    // While dragging, one spare shelf sits below the last shelf that holds a book staying put.
    let rows = 0;
    for (const [id, v] of pos) if (!drag || !drag.ids.includes(id)) rows = Math.max(rows, v.r + 1);
    if (press && press.started) rows++;
    for (const v of pos.values()) rows = Math.max(rows, v.r + 1);
    const shelves = Array.from({ length: Math.max(1, rows) }, () => shelf([]));
    const piles = new Map();
    for (const b of books) {
      const v = pos.get(b.id);
      const n = node(b);
      if (mode() === 'stacks') {
        const k = v.r + ',' + v.c;
        if (!piles.has(k)) {
          const pile = h('div', { class: 'pile', style: 'grid-column:' + (v.c + 1) });
          piles.set(k, { pile, list: [] });
          shelves[v.r].append(pile);
        }
        piles.get(k).list.push([v.l, n]);
      } else {
        n.style.gridColumn = (v.c + 1) + ' / span ' + v.n;
        n.style.gridRow = '1';
        shelves[v.r].append(n);
      }
    }
    for (const { pile, list } of piles.values()) pile.append(...list.sort((x, y) => x[0] - y[0]).map(x => x[1]));
    lastArrange = { g, pos };
    return shelves;
  }

  // Book elements, cached per view mode.

  function node(b) {
    const m = mode();
    const key = m + '|' + b.id;
    let n = nodes.get(key);
    if (!n) { n = build(b, m); nodes.set(key, n); }
    if (m === 'spines') {
      const d = spineDims(b);
      n.style.setProperty('--w', d.width + 'px');
      n.style.setProperty('--h', d.height + 'px');
    } else if (m === 'stacks') {
      const d = lyingDims(b);
      n.style.setProperty('--w', d.width + 'px');
      n.style.setProperty('--h', d.height + 'px');
      n.style.marginLeft = d.shift + 'px';
    }
    n.classList.toggle('away', isAway(b));
    markSelected(n);
    const st = states.get(b.id);
    const pct = st && st.position ? st.position.percent || 0 : 0;
    const label = n.querySelector('.pct');
    if (label) label.textContent = pct ? Math.floor(pct * 100) + '% read' : 'Not started';
    return n;
  }

  function removeBtn(b) {
    if (b.path) return null;
    return h('button', { class: 'remove', 'aria-label': 'Remove ' + b.title, html: BC.icon('close') });
  }

  // Shown on a book that is on the media server and not on this device.
  function awayMark() { return h('span', { class: 'away-mark', html: BC.icon('download') }); }
  function selectMark() { return h('span', { class: 'select-mark', html: BC.icon('check') }); }
  function isAway(b) { return BC.Server.on() && !!b.path && !b.saved; }
  function isOutdated(b) { return BC.Server.on() && !!b.saved && !b.missing && (b.saved.size !== b.size || b.saved.modified !== b.modified); }

  function coverEl(b) {
    const url = coverUrls.get(b.id);
    return h('div', { class: 'cover' },
      url
        ? h('img', { src: url, alt: '', draggable: 'false' })
        : h('div', { class: 'gen-cover', style: '--hue:' + hue(b) },
          h('div', { class: 'gen-title', text: b.title }),
          h('div', { class: 'gen-author', text: b.author || '' })),
      awayMark(),
      selectMark(),
      removeBtn(b));
  }

  // Blurred cover used behind spine text.
  function artEl(b) {
    const url = coverUrls.get(b.id);
    return url
      ? h('img', { class: 'spine-art', src: url, alt: '', draggable: 'false' })
      : h('div', { class: 'spine-art gen-art', style: '--hue:' + hue(b) });
  }

  function surname(author) {
    return (author || '').split(/,|&| and /)[0].trim().split(/\s+/).pop() || '';
  }

  function build(b, m) {
    const attrs = cls => ({
      class: 'book ' + cls, 'data-id': b.id, role: 'button', tabindex: '0',
      'aria-label': b.title + (b.author ? ', ' + b.author : '')
    });
    if (m === 'spines' || m === 'stacks') {
      const kind = m === 'spines' ? 'spine' : 'lying';
      return h('div', attrs(kind),
        h('div', { class: kind + '-body' },
          artEl(b),
          h('span', { class: kind + '-title', text: b.title }),
          b.author && h('span', { class: kind + '-author', text: surname(b.author) }),
          awayMark(),
          selectMark(),
          removeBtn(b)));
    }
    if (m === 'grid') {
      return h('div', attrs('tile'), coverEl(b),
        h('div', { class: 'tile-meta' },
          h('div', { class: 'tile-title', text: b.title }),
          h('div', { class: 'tile-sub' }, h('span', { text: b.author || '' }), h('span', { class: 'pct' }))));
    }
    if (m === 'carousel' || m === 'feed') {
      return h('div', attrs('slide'), coverEl(b),
        h('div', { class: 'slide-meta' },
          h('div', { class: 'slide-title', text: b.title }),
          h('div', { class: 'slide-author', text: b.author || '' }),
          h('div', { class: 'pct' })));
    }
    return h('div', attrs('upright'), coverEl(b));
  }

  // One-at-a-time views.

  function updateCurrentSlide() {
    if (!isSlides()) return;
    const across = mode() === 'carousel';
    const r = shelvesEl.getBoundingClientRect();
    const centre = across ? r.left + r.width / 2 : r.top + r.height / 2;
    let best = null, bestDist = Infinity;
    for (const s of shelvesEl.children) {
      const q = s.getBoundingClientRect();
      const d = Math.abs((across ? q.left + q.width / 2 : q.top + q.height / 2) - centre);
      if (d < bestDist) { bestDist = d; best = s; }
    }
    for (const s of shelvesEl.children) s.classList.toggle('current', s === best);
    const b = best && books.find(x => x.id === best.dataset.id);
    const url = b && coverUrls.get(b.id);
    backdropEl.style.backgroundImage = url ? 'url("' + url + '")' : '';
    backdropEl.style.setProperty('--hue', b ? hue(b) : 0);
  }

  function stepSlides(dir) {
    const first = shelvesEl.firstElementChild;
    if (!first) return;
    if (mode() === 'carousel') shelvesEl.scrollBy({ left: dir * first.offsetWidth, behavior: 'smooth' });
    else shelvesEl.scrollBy({ top: dir * shelvesEl.clientHeight, behavior: 'smooth' });
  }

  function onWheel(e) {
    if (mode() !== 'carousel' || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault();
    if (Date.now() - wheelAt < 400 || Math.abs(e.deltaY) < 8) return;
    wheelAt = Date.now();
    stepSlides(e.deltaY > 0 ? 1 : -1);
  }

  function onKey(e) {
    if (libEl.hidden || !isSlides() || BC.menu.isOpen() || e.metaKey || e.ctrlKey || e.altKey) return;
    const across = mode() === 'carousel';
    const k = e.key;
    if (k === (across ? 'ArrowRight' : 'ArrowDown')) stepSlides(1);
    else if (k === (across ? 'ArrowLeft' : 'ArrowUp')) stepSlides(-1);
    else if (k === 'Enter' && !(e.target.closest && e.target.closest('.book'))) {
      const cur = shelvesEl.querySelector('.slide.current');
      if (cur) activate(cur.dataset.id);
    } else return;
    e.preventDefault();
  }

  // Menus.

  function openViewMenu(anchor) {
    const pick = fn => () => { fn(); S.save(); render(); BC.menu.fill(content()); };
    const content = () => [
      h('div', { class: 'popover-title', text: 'Home screen view' }),
      MODES.map(([id, label]) => h('button', { class: id === mode() ? 'on' : '', text: label, onclick: pick(() => { S.libView = id; }) })),
      !isSlides() && h('div', { class: 'popover-sep' }),
      !isSlides() && h('div', { class: 'seg popover-seg' },
        SIZES.map(([id, label]) => h('button', { class: id === size() ? 'on' : '', text: label, onclick: pick(() => { S.libSize = id; }) }))),
      hasText() && h('div', { class: 'popover-sep' }),
      hasText() && h('button', { class: S.libText ? 'on' : '', text: 'Show title and progress underneath', onclick: pick(() => { S.libText = !S.libText; }) })
    ];
    BC.menu.open(content(), anchor);
  }

  function hasData(id) {
    const st = states.get(id);
    return !!(st && (st.position || (st.bookmarks && st.bookmarks.length)));
  }

  // Opens the menu for the whole selection on a selected book, and for one book otherwise.
  function openMenu(id, at) {
    if (selecting && selected.size > 1 && selected.has(id)) selectionMenu(at);
    else bookMenu(id, at);
  }

  function selectionMenu(at) {
    const list = books.filter(b => selected.has(b.id));
    const item = (label, some, fn, cls) => some.length > 0 &&
      BC.menuItem(label + (some.length < list.length ? ' (' + some.length + ')' : ''), () => fn(some.map(b => b.id)), cls);
    const own = list.filter(b => !b.path);
    BC.menu.open([
      h('div', { class: 'popover-title', text: list.length + ' books selected' }),
      item('Download', list.filter(isAway), BC.App.downloadMany),
      item('Download the newer versions', list.filter(isOutdated), BC.App.downloadMany),
      item('Remove downloads', list.filter(b => b.saved), BC.App.removeDownloads),
      item('Restore the original covers', list.filter(b => customIds.has(b.id)), BC.App.restoreCovers),
      list.some(b => isAway(b) || b.saved || customIds.has(b.id)) && h('div', { class: 'popover-sep' }),
      item('Export reading data', list, BC.App.exportData),
      item('Import reading data', list, BC.App.importDataFor),
      item('Clear reading data', list.filter(b => hasData(b.id)), BC.App.clearMany),
      own.length > 0 && h('div', { class: 'popover-sep' }),
      item('Remove from bookcase', own, BC.App.removeBooks, 'warn')
    ], at);
  }

  function bookMenu(id, at) {
    const b = books.find(x => x.id === id);
    if (!b) return;
    const item = BC.menuItem;
    BC.menu.open([
      h('div', { class: 'popover-title', text: b.title }),
      item(isAway(b) ? 'Download and open' : 'Open', () => BC.App.openBook(id)),
      isAway(b) && item('Download', () => BC.App.download(id)),
      isOutdated(b) && item('Download the newer version', () => BC.App.download(id)),
      b.saved && item('Remove download', () => BC.App.removeDownload(id)),
      item('Choose cover image', () => BC.App.pickCover(id)),
      customIds.has(id) && item('Restore the original cover', () => BC.App.restoreCover(id)),
      h('div', { class: 'popover-sep' }),
      item('Export reading data', () => BC.App.exportData(id)),
      item('Import reading data', () => BC.App.importDataFor(id)),
      hasData(id) && item('Clear reading data', () => BC.App.clearData(id)),
      !b.path && h('div', { class: 'popover-sep' }),
      !b.path && item('Remove from bookcase', () => BC.App.removeBook(id), 'warn')
    ], at);
  }

  function onClick(e) {
    if (Date.now() < suppressClickUntil) return;
    const node = e.target.closest('.book');
    if (!node) return;
    if (e.target.closest('.remove')) { BC.App.removeBook(node.dataset.id); return; }
    if (libEl.classList.contains('editing')) { BC.App.pickCover(node.dataset.id); return; }
    if (isSlides() && !node.classList.contains('current')) {
      node.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'center' });
      return;
    }
    activate(node.dataset.id);
  }

  function onContextMenu(e) {
    const node = e.target.closest('.book');
    if (!node) return;
    e.preventDefault();
    // Touch long-presses are handled by the press timer.
    if (press && press.type !== 'mouse') return;
    openMenu(node.dataset.id, { x: e.clientX, y: e.clientY });
  }

  // Press, long-press and drag to reorder.

  function onPointerDown(e) {
    if (e.button > 0) return;
    const node = e.target.closest('.book');
    if (!node || e.target.closest('.remove')) return;
    press = { node, id: node.dataset.id, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, type: e.pointerType, armed: false, started: false, moved: false };
    if (e.pointerType !== 'mouse') press.timer = setTimeout(arm, LONG_PRESS_MS);
  }

  function arm() {
    if (!press) return;
    press.armed = true;
    press.node.classList.add('pressing');
    if (navigator.vibrate) navigator.vibrate(8);
  }

  function onPointerMove(e) {
    if (!press) return;
    press.lx = e.clientX;
    press.ly = e.clientY;
    const dist = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (!press.started) {
      if (press.type === 'mouse') {
        if (dist > 6 && !isSlides()) startDrag();
      } else if (!press.armed) {
        if (dist > 10) cancelPress();
      } else if (dist > 8) {
        press.moved = true;
        if (!isSlides()) startDrag();
      }
      return;
    }
    e.preventDefault();
    moveDrag();
  }

  function onPointerUp() {
    if (!press) return;
    if (press.started) { finishDrag(); return; }
    const p = press;
    cancelPress();
    if (p.armed && !p.moved) {
      suppressClickUntil = Date.now() + 450;
      openMenu(p.id, { x: p.x, y: p.y });
    }
  }

  function onPointerCancel() {
    if (!press) return;
    if (press.started) finishDrag();
    else onPointerUp();
  }

  function cancelPress() {
    if (press) {
      clearTimeout(press.timer);
      press.node.classList.remove('pressing');
    }
    press = null;
  }

  function startDrag() {
    if (!press) return;
    press.started = true;
    clearTimeout(press.timer);
    press.node.classList.remove('pressing');
    const r = press.node.getBoundingClientRect();
    press.offX = press.lx - r.left;
    press.offY = press.ly - r.top;
    // The arrangement on screen is the starting point for the move.
    if (isRows() && lastArrange) {
      const m = mode();
      for (const b of books) {
        const v = lastArrange.pos.get(b.id);
        if (v) b.place = Object.assign({}, b.place, { [m]: [v.r, v.c, v.l] });
      }
    }
    press.ids = selecting && selected.has(press.id) ? inShelfOrder(selected) : [press.id];
    ghost = press.node.cloneNode(true);
    if (press.ids.length > 1) ghost.append(h('span', { class: 'drag-count', text: String(press.ids.length) }));
    ghost.classList.add('drag-ghost');
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    ghost.style.marginLeft = '0';
    document.body.append(ghost);
    dragNodes().forEach(n => n.classList.add('drag-src'));
    document.body.classList.add('dragging');
    positionGhost();
    scrollRaf = requestAnimationFrame(autoScroll);
  }

  function inShelfOrder(ids) {
    const list = books.filter(b => ids.has(b.id)).map(b => b.id);
    if (!isRows() || !lastArrange) return list;
    const pos = lastArrange.pos;
    return list.sort((x, y) => { const a = pos.get(x), b = pos.get(y); return a.r - b.r || a.c - b.c || a.l - b.l; });
  }

  function dragNodes() { return press.ids.map(id => nodes.get(mode() + '|' + id)).filter(Boolean); }

  function positionGhost() {
    ghost.style.transform = 'translate3d(' + (press.lx - press.offX) + 'px,' + (press.ly - press.offY) + 'px,0) scale(1.05) rotate(-2deg)';
  }

  function moveDrag() {
    positionGhost();
    if (isRows()) { moveDragRows(); return; }
    if (Date.now() - lastSwapAt < 120) return;
    const under = document.elementFromPoint(press.lx, press.ly);
    if (!under || !shelvesEl.contains(under)) return;
    let over = under.closest('.book');
    if (!over) {
      // Over a gap: use the nearest book in the hovered pile, shelf or view.
      const scope = under.closest('.pile') || under.closest('.shelf') || shelvesEl;
      let best = Infinity;
      for (const b of scope.querySelectorAll('.book')) {
        const r = b.getBoundingClientRect();
        const d = Math.hypot(press.lx - (r.left + r.width / 2), press.ly - (r.top + r.height / 2));
        if (d < best) { best = d; over = b; }
      }
    }
    if (!over || over === press.node) return;
    const r = over.getBoundingClientRect();
    const after = mode() === 'stacks' ? press.ly > r.top + r.height / 2 : press.lx > r.left + r.width / 2;
    const from = books.findIndex(b => b.id === press.id);
    const moving = books.splice(from, 1)[0];
    const to = books.findIndex(b => b.id === over.dataset.id) + (after ? 1 : 0);
    books.splice(to, 0, moving);
    if (to !== from) { lastSwapAt = Date.now(); render(); }
  }

  // Picks the shelf and spot under the pointer and redraws when it changes.
  function moveDragRows() {
    const g = lastArrange.g;
    const shelves = Array.from(shelvesEl.querySelectorAll('.shelf'));
    if (!shelves.length) return;
    let r = 0, best = Infinity;
    shelves.forEach((sh, i) => {
      const q = sh.getBoundingClientRect();
      const d = press.ly < q.top - 10 ? q.top - 10 - press.ly : press.ly > q.bottom + 30 ? press.ly - q.bottom - 30 : 0;
      if (d < best) { best = d; r = i; }
    });
    const q = shelves[r].getBoundingClientRect();
    const left = q.left + 6;
    const x = mode() === 'spines' ? press.lx - press.offX + g.unit / 2 : press.lx;
    const c = Math.max(0, Math.min(g.cols - 1, Math.floor((x - left) / g.pitch)));
    let l = 0;
    if (mode() === 'stacks') {
      const pile = Array.from(shelves[r].querySelectorAll('.pile')).find(p => parseInt(p.style.gridColumn, 10) - 1 === c);
      if (pile) for (const b of pile.querySelectorAll('.book')) {
        if (press.ids.includes(b.dataset.id)) continue;
        const br = b.getBoundingClientRect();
        if (br.top + br.height / 2 < press.ly) l++;
      }
    }
    const t = press.target;
    if (t && t.r === r && t.c === c && t.l === l) return;
    press.target = { ids: press.ids, r, c, l };
    render();
  }

  function autoScroll() {
    if (!press || !press.started) return;
    const edge = 80;
    let dy = 0;
    if (press.ly < edge) dy = -Math.ceil((edge - press.ly) / 6);
    else if (press.ly > window.innerHeight - edge) dy = Math.ceil((press.ly - (window.innerHeight - edge)) / 6);
    if (dy) { window.scrollBy(0, dy); moveDrag(); }
    scrollRaf = requestAnimationFrame(autoScroll);
  }

  function finishDrag() {
    cancelAnimationFrame(scrollRaf);
    if (ghost) ghost.remove();
    ghost = null;
    dragNodes().concat(press.node).forEach(n => n.classList.remove('drag-src'));
    document.body.classList.remove('dragging');
    if (isRows() && press.target) {
      const m = mode();
      const pos = arrange(lastArrange.g, press.target);
      for (const b of books) {
        const v = pos.get(b.id);
        b.place = Object.assign({}, b.place, { [m]: [v.r, v.c, v.l] });
      }
      books.sort((x, y) => { const a = pos.get(x.id), b = pos.get(y.id); return a.r - b.r || a.c - b.c || a.l - b.l; });
    }
    const wasRows = isRows();
    press = null;
    suppressClickUntil = Date.now() + 350;
    if (wasRows) render();
    books.forEach((b, i) => { b.order = i; });
    BC.DB.putMany('books', books).catch(err => BC.toastError('Could not save order: ' + err.message));
  }

  return { init, reload, setEditing, setSelecting, toggleAll, forget, openViewMenu };
})();

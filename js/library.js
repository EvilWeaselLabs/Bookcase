'use strict';

// Home screen: books in several layouts; tap to open, drag to reorder, long-press or right-click for a book menu.
BC.Library = (function () {
  const h = BC.h;
  const S = BC.settings;
  const MODES = [
    ['shelves', 'Covers on shelves'],
    ['spines', 'Spines on shelves'],
    ['stacks', 'Stacked on their sides'],
    ['grid', 'Large covers'],
    ['carousel', 'One at a time, sideways'],
    ['feed', 'One at a time, up and down']
  ];
  const SIZES = [['s', 'Small'], ['m', 'Medium'], ['l', 'Large']];
  const LONG_PRESS_MS = 380;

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
      if (e.key === 'Enter') BC.App.openBook(node.dataset.id);
      else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault();
        const r = node.getBoundingClientRect();
        bookMenu(node.dataset.id, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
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
    books = (await BC.DB.all('books')).sort((a, b) => a.order - b.order);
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

  // Layout.

  function mode() { return MODES.some(m => m[0] === S.libView) ? S.libView : 'shelves'; }
  function isSlides() { const m = mode(); return m === 'carousel' || m === 'feed'; }
  function phone() { return window.innerWidth < 600; }
  function size() { return S.libSize in { s: 1, m: 1, l: 1 } ? S.libSize : 'm'; }
  function width() { return shelvesEl.clientWidth || window.innerWidth; }
  function currentKey() { return mode() + '|' + size() + '|' + width(); }
  function hue(b) { return parseInt(BC.hash(b.title), 16) % 360; }
  function jitter(b, n) { return parseInt(BC.hash(b.id + n), 16) % 1000 / 1000; }
  function chunk(list, n) { const out = []; for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n)); return out; }
  function shelf(kids) { return h('div', { class: 'shelf' }, kids); }

  function measureHead() {
    libEl.style.setProperty('--head-h', shelvesEl.offsetTop + 'px');
  }

  function render() {
    const m = mode();
    libEl.dataset.view = m;
    shelvesEl.className = 'view-' + m + ' size-' + size();
    measureHead();
    layoutKey = currentKey();
    const w = width();
    let kids;
    if (m === 'shelves') {
      const per = coversPerShelf(w);
      shelvesEl.style.setProperty('--per', per);
      kids = chunk(books, per).map(row => shelf(row.map(node)));
    }
    else if (m === 'spines') kids = packSpines(w);
    else if (m === 'stacks') kids = packStacks(w);
    else kids = books.map(node);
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

  function packSpines(w) {
    const inner = w - 12;
    const rows = [];
    let row = [], used = 0;
    for (const b of books) {
      const d = spineDims(b);
      if (row.length && used + d.width > inner) { rows.push(row); row = []; used = 0; }
      row.push(node(b));
      used += d.width + 3;
    }
    if (row.length) rows.push(row);
    return rows.map(shelf);
  }

  function packStacks(w) {
    const perPile = { s: 8, m: 6, l: 4 }[size()];
    const gap = phone() ? 18 : 34;
    const bar = stackBarWidth(w);
    const pilesPerShelf = Math.max(1, Math.floor((w - 12 + gap) / (bar + 16 + gap)));
    const piles = chunk(books, perPile).map(group => h('div', { class: 'pile' }, group.map(node)));
    return chunk(piles, pilesPerShelf).map(shelf);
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
    const st = states.get(b.id);
    const pct = st && st.position ? st.position.percent || 0 : 0;
    const bar = n.querySelector('.progress');
    if (bar) bar.style.width = (pct * 100).toFixed(1) + '%';
    const label = n.querySelector('.pct');
    if (label) label.textContent = pct ? Math.floor(pct * 100) + '% read' : 'Not started';
    return n;
  }

  function removeBtn(b) {
    return h('button', { class: 'remove', 'aria-label': 'Remove ' + b.title, html: BC.icon('close') });
  }

  function coverEl(b) {
    const url = coverUrls.get(b.id);
    return h('div', { class: 'cover' },
      url
        ? h('img', { src: url, alt: '', draggable: 'false' })
        : h('div', { class: 'gen-cover', style: '--hue:' + hue(b) },
          h('div', { class: 'gen-title', text: b.title }),
          h('div', { class: 'gen-author', text: b.author || '' })),
      h('div', { class: 'progress' }),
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
          h('div', { class: 'progress' }),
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
      if (cur) BC.App.openBook(cur.dataset.id);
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
        SIZES.map(([id, label]) => h('button', { class: id === size() ? 'on' : '', text: label, onclick: pick(() => { S.libSize = id; }) })))
    ];
    BC.menu.open(content(), anchor);
  }

  function bookMenu(id, at) {
    const b = books.find(x => x.id === id);
    if (!b) return;
    const st = states.get(id);
    const hasData = !!(st && (st.position || (st.bookmarks && st.bookmarks.length)));
    const item = BC.menuItem;
    BC.menu.open([
      h('div', { class: 'popover-title', text: b.title }),
      item('Open', () => BC.App.openBook(id)),
      item('Choose cover image', () => BC.App.pickCover(id)),
      customIds.has(id) && item("Use the book's own cover", () => BC.App.restoreCover(id)),
      h('div', { class: 'popover-sep' }),
      item('Export reading data', () => BC.App.exportData(id)),
      item('Import reading data', () => BC.App.importDataFor(id)),
      hasData && item('Clear reading data', () => BC.App.clearData(id)),
      h('div', { class: 'popover-sep' }),
      item('Remove from bookcase', () => BC.App.removeBook(id), 'warn')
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
    BC.App.openBook(node.dataset.id);
  }

  function onContextMenu(e) {
    const node = e.target.closest('.book');
    if (!node) return;
    e.preventDefault();
    // Touch long-presses are handled by the press timer.
    if (press && press.type !== 'mouse') return;
    bookMenu(node.dataset.id, { x: e.clientX, y: e.clientY });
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
      bookMenu(p.id, { x: p.x, y: p.y });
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
    ghost = press.node.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    ghost.style.marginLeft = '0';
    document.body.append(ghost);
    press.node.classList.add('drag-src');
    document.body.classList.add('dragging');
    positionGhost();
    scrollRaf = requestAnimationFrame(autoScroll);
  }

  function positionGhost() {
    ghost.style.transform = 'translate3d(' + (press.lx - press.offX) + 'px,' + (press.ly - press.offY) + 'px,0) scale(1.05) rotate(-2deg)';
  }

  function moveDrag() {
    positionGhost();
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
    press.node.classList.remove('drag-src');
    document.body.classList.remove('dragging');
    press = null;
    suppressClickUntil = Date.now() + 350;
    books.forEach((b, i) => { b.order = i; });
    BC.DB.putMany('books', books).catch(err => BC.toast('Could not save order: ' + err.message));
  }

  return { init, reload, setEditing, forget, openViewMenu };
})();

'use strict';

// Home screen: books on shelves, tap to open, drag (or long-press on touch) to reorder.
BC.Library = (function () {
  const h = BC.h;
  let libEl, shelvesEl, emptyEl;
  let books = [];
  let states = new Map();
  const nodes = new Map();
  const coverUrls = new Map();
  let perShelf = 0;
  let press = null;
  let ghost = null;
  let suppressClickUntil = 0;
  let scrollRaf = 0;

  function init() {
    libEl = document.getElementById('library');
    shelvesEl = document.getElementById('shelves');
    emptyEl = document.getElementById('empty');

    shelvesEl.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('touchmove', e => { if (press && press.started) e.preventDefault(); }, { passive: false });
    shelvesEl.addEventListener('click', onClick);
    shelvesEl.addEventListener('contextmenu', e => { if (e.target.closest('.book')) e.preventDefault(); });
    shelvesEl.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.classList.contains('book')) BC.App.openBook(e.target.dataset.id);
    });

    let t = 0;
    window.addEventListener('resize', () => {
      clearTimeout(t);
      t = setTimeout(() => { if (!libEl.hidden && computePerShelf() !== perShelf) render(); }, 120);
    });
  }

  async function reload() {
    books = (await BC.DB.all('books')).sort((a, b) => a.order - b.order);
    states = new Map((await BC.DB.all('state')).map(s => [s.id, s]));
    for (const [id, url] of coverUrls) {
      if (!books.some(b => b.id === id)) { URL.revokeObjectURL(url); coverUrls.delete(id); }
    }
    if (books.some(b => !coverUrls.has(b.id))) {
      for (const c of await BC.DB.all('covers')) {
        if (!coverUrls.has(c.id)) coverUrls.set(c.id, URL.createObjectURL(new Blob([c.buf], { type: c.type })));
      }
    }
    render();
  }

  function computePerShelf() {
    const w = shelvesEl.clientWidth || window.innerWidth;
    const gap = w < 600 ? 10 : 22;
    const min = w < 600 ? 58 : 112;
    return Math.max(5, Math.min(10, Math.floor((w + gap) / (min + gap))));
  }

  function bookNode(b) {
    let n = nodes.get(b.id);
    if (!n) {
      n = h('div', { class: 'book', 'data-id': b.id, role: 'button', tabindex: '0', 'aria-label': b.title + (b.author ? ', ' + b.author : '') });
      const url = coverUrls.get(b.id);
      if (url) {
        n.append(h('img', { src: url, alt: '', draggable: 'false' }));
      } else {
        const hue = parseInt(BC.hash(b.title), 16) % 360;
        n.append(h('div', { class: 'gen-cover', style: '--hue:' + hue },
          h('div', { class: 'gen-title', text: b.title }),
          h('div', { class: 'gen-author', text: b.author || '' })));
      }
      n.append(h('div', { class: 'progress' }));
      n.append(h('button', { class: 'remove', 'aria-label': 'Remove ' + b.title, html: BC.icon('close') }));
      nodes.set(b.id, n);
    }
    const st = states.get(b.id);
    const pct = st && st.position ? st.position.percent || 0 : 0;
    n.querySelector('.progress').style.width = (pct * 100).toFixed(1) + '%';
    return n;
  }

  function render() {
    perShelf = computePerShelf();
    shelvesEl.style.setProperty('--per', perShelf);
    const shelves = [];
    for (let i = 0; i < books.length; i += perShelf) {
      shelves.push(h('div', { class: 'shelf' }, books.slice(i, i + perShelf).map(bookNode)));
    }
    shelvesEl.replaceChildren(...shelves);
    emptyEl.hidden = books.length > 0;
    for (const id of nodes.keys()) if (!books.some(b => b.id === id)) nodes.delete(id);
  }

  // Drops the cached cover and shelf node so the next reload shows the new cover.
  function forget(id) {
    if (coverUrls.has(id)) { URL.revokeObjectURL(coverUrls.get(id)); coverUrls.delete(id); }
    nodes.delete(id);
  }

  function setEditing(on) {
    libEl.classList.toggle('editing', on);
    return on;
  }

  function onClick(e) {
    if (Date.now() < suppressClickUntil) return;
    const node = e.target.closest('.book');
    if (!node) return;
    if (e.target.closest('.remove')) { BC.App.removeBook(node.dataset.id); return; }
    if (libEl.classList.contains('editing')) { BC.App.pickCover(node.dataset.id); return; }
    BC.App.openBook(node.dataset.id);
  }

  // Drag to reorder.

  function onPointerDown(e) {
    if (e.button > 0) return;
    const node = e.target.closest('.book');
    if (!node || e.target.closest('.remove')) return;
    press = { node, id: node.dataset.id, x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, type: e.pointerType, started: false };
    if (e.pointerType !== 'mouse') press.timer = setTimeout(startDrag, 380);
  }

  function onPointerMove(e) {
    if (!press) return;
    press.lx = e.clientX;
    press.ly = e.clientY;
    if (!press.started) {
      const dist = Math.hypot(e.clientX - press.x, e.clientY - press.y);
      if (press.type === 'mouse') { if (dist > 6) startDrag(); }
      else if (dist > 10) cancelPress();
      return;
    }
    e.preventDefault();
    moveDrag();
  }

  function onPointerUp() {
    if (!press) return;
    if (press.started) finishDrag();
    else cancelPress();
  }

  function onPointerCancel() {
    if (!press) return;
    if (press.started) finishDrag();
    else cancelPress();
  }

  function cancelPress() {
    if (press) clearTimeout(press.timer);
    press = null;
  }

  function startDrag() {
    if (!press) return;
    press.started = true;
    clearTimeout(press.timer);
    const r = press.node.getBoundingClientRect();
    press.offX = press.lx - r.left;
    press.offY = press.ly - r.top;
    ghost = press.node.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    document.body.append(ghost);
    press.node.classList.add('drag-src');
    document.body.classList.add('dragging');
    if (navigator.vibrate) navigator.vibrate(8);
    positionGhost();
    scrollRaf = requestAnimationFrame(autoScroll);
  }

  function positionGhost() {
    ghost.style.transform = 'translate3d(' + (press.lx - press.offX) + 'px,' + (press.ly - press.offY) + 'px,0) scale(1.06) rotate(-2deg)';
  }

  function moveDrag() {
    positionGhost();
    const under = document.elementFromPoint(press.lx, press.ly);
    if (!under) return;
    let over = under.closest('.book');
    let after = false;
    if (over && over !== press.node && shelvesEl.contains(over)) {
      const r = over.getBoundingClientRect();
      after = press.lx > r.left + r.width / 2;
    } else if (!over && under.closest('.shelf')) {
      // Over a shelf gap: use the nearest book on that shelf.
      let best = null, bestDist = Infinity;
      for (const b of under.closest('.shelf').querySelectorAll('.book')) {
        const r = b.getBoundingClientRect();
        const d = Math.abs(press.lx - (r.left + r.width / 2));
        if (d < bestDist) { bestDist = d; best = b; }
      }
      if (!best || best === press.node) return;
      over = best;
      const r = over.getBoundingClientRect();
      after = press.lx > r.left + r.width / 2;
    } else {
      return;
    }
    const from = books.findIndex(b => b.id === press.id);
    const moving = books.splice(from, 1)[0];
    let to = books.findIndex(b => b.id === over.dataset.id) + (after ? 1 : 0);
    books.splice(to, 0, moving);
    if (to !== from) render();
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

  return { init, reload, setEditing, forget };
})();

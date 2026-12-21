'use strict';

// Reader with two text modes, pages (one chapter in CSS columns) or continuous scroll, plus a picture mode for comics.
BC.Reader = (function () {
  const h = BC.h;
  const S = BC.settings;
  const XLINK = 'http://www.w3.org/1999/xlink';
  const KILL = 'script,style,link,meta,title,base,iframe,object,embed,form,input,button,textarea,select';
  const KEEP_CSS = ['font-style', 'font-weight', 'font-variant', 'text-transform', 'text-align', 'vertical-align'];

  let el = {};
  let cur = null;
  let loadToken = 0;
  let busy = false;
  let saveTimer = 0;
  let panelTab = null;
  let swipeUntil = 0;
  let touch = null;
  let wheelAt = 0;
  let uiByHover = false;
  let hoverHide = 0;
  let scrollRaf = 0;
  let flowLoading = false;
  let tapTimer = 0;
  let lastPointer = 'mouse';
  let downAt = null;
  let pan = null;
  let pinch = null;
  let lastTapAt = 0;

  function init() {
    for (const id of ['reader', 'page-frame', 'page-content', 'ribbon', 'comic-stage', 'comic-pages',
      'reader-ui', 'ui-title', 'scrub', 'scrub-label', 'scrub-pct', 'scrub-page', 'btn-undo', 'panel', 'panel-tabs', 'panel-body', 'book-css', 'btn-mark']) {
      el[id.replace(/-(\w)/g, (m, c) => c.toUpperCase())] = document.getElementById(id);
    }

    el.reader.addEventListener('click', onTap);
    for (const c of [el.panel, el.readerUi.querySelector('.ui-top'), el.readerUi.querySelector('.ui-bottom')]) {
      c.addEventListener('click', e => e.stopPropagation());
    }
    el.reader.addEventListener('touchstart', onTouchStart, { passive: true });
    el.reader.addEventListener('touchend', onTouchEnd, { passive: true });
    el.reader.addEventListener('touchmove', onTouchMove, { passive: true });
    el.reader.addEventListener('wheel', onWheel, { passive: true });
    el.reader.addEventListener('pointermove', onHover);
    el.reader.addEventListener('pointermove', onPanMove);
    window.addEventListener('pointerup', () => { pan = null; });
    el.reader.addEventListener('pointerdown', e => {
      lastPointer = e.pointerType;
      downAt = { x: e.clientX, y: e.clientY };
      if (isComic() && cur.zoom.s > 1 && e.pointerType === 'mouse' && el.comicStage.contains(e.target)) pan = { x: e.clientX, y: e.clientY, zx: cur.zoom.x, zy: cur.zoom.y };
    }, true);
    el.pageFrame.addEventListener('scroll', () => {
      // Selecting past the page edge must not scroll the hidden columns into view.
      if (!isFlow()) { if (el.pageFrame.scrollLeft || el.pageFrame.scrollTop) el.pageFrame.scrollLeft = el.pageFrame.scrollTop = 0; return; }
      if (scrollRaf) return;
      scrollRaf = setTimeout(() => { scrollRaf = 0; onFlowScroll(); }, 60);
    }, { passive: true });
    document.addEventListener('keydown', onKey);

    document.getElementById('btn-back').onclick = () => BC.App.closeBook();
    document.getElementById('btn-toc').onclick = () => openPanel('contents');
    document.getElementById('btn-settings').onclick = () => openPanel('settings');
    document.getElementById('panel-close').onclick = closePanel;
    el.btnMark.onclick = toggleBookmark;
    el.scrub.addEventListener('input', () => scrubPreview(el.scrub.value / 1000));
    el.scrub.addEventListener('change', () => {
      // Repeated slider moves while the bars are open keep the first starting point.
      if (!cur.undo || cur.undo.settled) cur.undo = spot();
      jumpToPercent(el.scrub.value / 1000);
    });
    el.btnUndo.onclick = () => {
      const back = cur.undo;
      cur.undo = null;
      if (back) goToBookmark(back);
      updateStatus();
    };

    let t = 0;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(relayout, 150); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
    window.addEventListener('pagehide', flushSave);
  }

  // Opening and closing.

  async function open(rec) {
    const zip = new BC.Zip(new Uint8Array(await BC.App.bookData(rec)));
    const state = (await BC.DB.get('state', rec.id)) || { id: rec.id, position: null, bookmarks: [] };
    state.bookmarks = state.bookmarks || [];
    const cover = await BC.DB.get('covers', rec.id);
    if (rec.kind === 'comic') { await openComic(rec, zip, state, !!(cover && cover.custom)); return; }
    const epub = await BC.Epub.parse(zip);

    const cum = [];
    let total = 0;
    for (const s of epub.spine) { cum.push(total); total += s.size; }

    cur = { rec, zip, epub, state, cum, total, ch: -1, page: 0, pages: 1, step: 1, urls: new Map(), sheets: new Map(), labels: chapterLabels(epub, rec.title), customCover: !!(cover && cover.custom) };

    el.reader.dataset.theme = rec.theme || 'plain';
    el.uiTitle.textContent = rec.title;
    el.pageContent.setAttribute('lang', epub.meta.language || 'en');
    applySettings();
    hideUI();
    closePanel();
    el.reader.hidden = false;
    document.body.classList.add('reading');
    setThemeColour();

    const pos = state.position;
    const ch = pos ? Math.min(Math.max(0, pos.chapter | 0), epub.spine.length - 1) : 0;
    try {
      await loadChapter(ch, { fraction: pos ? pos.fraction : 0 });
    } catch (err) {
      close();
      throw err;
    }
  }

  function close() {
    clearSelection();
    flushSave();
    loadToken++;
    if (cur) for (const u of cur.urls.values()) Promise.resolve(u).then(x => URL.revokeObjectURL(x));
    cur = null;
    el.pageContent.replaceChildren();
    el.comicPages.replaceChildren();
    el.comicStage.hidden = true;
    el.reader.classList.remove('comic');
    el.bookCss.textContent = '';
    el.reader.hidden = true;
    document.body.classList.remove('reading');
    document.querySelector('meta[name="theme-color"]').setAttribute('content', '#000000');
  }

  function isOpen() { return !!cur; }

  function chapterLabels(epub, title) {
    const labels = new Array(epub.spine.length).fill(null);
    for (const t of epub.toc) {
      const i = epub.spine.findIndex(s => s.path === t.path);
      if (i >= 0 && labels[i] == null) labels[i] = t.label;
    }
    let last = title;
    for (let i = 0; i < labels.length; i++) {
      if (labels[i] == null) labels[i] = last;
      else last = labels[i];
    }
    return labels;
  }

  // Chapter loading.

  async function loadChapter(i, target) {
    const token = ++loadToken;
    busy = true;
    try {
      const built = await buildChapter(cur.epub.spine[i].path);
      if (token !== loadToken || !cur) return;
      cur.ch = i;
      cur.css = new Map([[i, built.css]]);
      el.bookCss.textContent = built.css;
      if (isFlow()) {
        el.pageContent.replaceChildren(section(i, built.nodes));
      } else {
        built.nodes.append(h('span', { class: 'bc-end' }));
        el.pageContent.replaceChildren(built.nodes);
        el.pageFrame.scrollTop = 0;
      }
      await imagesReady(el.pageContent);
      if (token !== loadToken || !cur) return;
      layout();
      if (isFlow()) {
        const sec = sectionFor(i);
        let top = secTop(sec);
        if (target.page === 'last') top = secTop(sec) + sec.offsetHeight - el.pageFrame.clientHeight;
        else if (target.frag) top = offsetOfFragment(target.frag, sec);
        else if (target.fraction) top = secTop(sec) + target.fraction * sec.offsetHeight;
        el.pageFrame.scrollTop = Math.max(0, top);
        onFlowScroll();
        return;
      }
      let page = 0;
      if (target.page === 'last') page = cur.pages - 1;
      else if (target.frag) page = pageOfFragment(target.frag);
      else if (target.fraction) page = Math.round(target.fraction * cur.pages);
      show(page, false);
    } finally {
      if (token === loadToken) busy = false;
    }
  }

  async function buildChapter(path) {
    const text = await cur.zip.text(path);
    let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');

    let css = '';
    for (const link of doc.querySelectorAll('link')) {
      if (/stylesheet/i.test(link.getAttribute('rel') || '') && link.getAttribute('href')) {
        css += await sheetFor(BC.Epub.resolve(path, link.getAttribute('href')).path);
      }
    }
    for (const st of doc.querySelectorAll('style')) css += scopeCss(st.textContent);

    const body = doc.body || doc.getElementsByTagNameNS('*', 'body')[0] || doc.documentElement;
    await transform(body, path);
    const frag = document.createDocumentFragment();
    for (const n of Array.from(body.childNodes)) frag.append(document.importNode(n, true));
    return { nodes: frag, css };
  }

  async function transform(root, path) {
    root.querySelectorAll(KILL).forEach(n => n.remove());
    for (const n of Array.from(root.querySelectorAll('*'))) {
      for (const a of Array.from(n.attributes)) {
        const name = a.name.toLowerCase();
        if (name.startsWith('on')) n.removeAttribute(a.name);
        else if (name === 'style') {
          const s = cleanStyle(a.value);
          if (s) n.setAttribute('style', s); else n.removeAttribute('style');
        }
      }
      const tag = n.localName;
      if (tag === 'img') {
        n.removeAttribute('srcset');
        n.setAttribute('draggable', 'false');
        if (n.getAttribute('src')) n.setAttribute('src', await resourceUrl(path, n.getAttribute('src')));
      } else if (tag === 'image') {
        const href = n.getAttributeNS(XLINK, 'href') || n.getAttribute('href');
        if (href) {
          const u = await resourceUrl(path, href);
          n.setAttributeNS(XLINK, 'xlink:href', u);
          n.setAttribute('href', u);
        }
      } else if (tag === 'a' && n.getAttribute('href')) {
        const href = n.getAttribute('href');
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          if (/^javascript:/i.test(href)) n.removeAttribute('href');
          else { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener'); }
        } else {
          const r = BC.Epub.resolve(path, href);
          n.setAttribute('data-bc-path', r.path || path);
          n.setAttribute('data-bc-frag', r.frag);
          n.setAttribute('href', '#');
        }
      } else if (tag === 'video' || tag === 'audio') {
        n.removeAttribute('autoplay');
      }
    }
  }

  function cleanStyle(value) {
    return value.split(';').map(d => {
      const i = d.indexOf(':');
      if (i < 0) return null;
      const p = d.slice(0, i).trim().toLowerCase();
      const v = d.slice(i + 1).trim();
      if (!KEEP_CSS.includes(p)) return null;
      if (p === 'text-align' && !/center|right|end/i.test(v)) return null;
      return p + ':' + v;
    }).filter(Boolean).join(';');
  }

  async function sheetFor(path) {
    if (!cur.sheets.has(path)) {
      let out = '';
      if (cur.zip.has(path)) { try { out = scopeCss(await cur.zip.text(path)); } catch (e) { out = ''; } }
      cur.sheets.set(path, out);
    }
    return cur.sheets.get(path);
  }

  // Keeps only a few structural properties from the book's CSS, scoped to the chapter.
  function scopeCss(text) {
    if (typeof CSSStyleSheet === 'undefined' || !('replaceSync' in CSSStyleSheet.prototype)) return '';
    const sheet = new CSSStyleSheet();
    try { sheet.replaceSync(text.replace(/@import[^;]*;/g, '')); } catch (e) { return ''; }
    let out = '';
    for (const r of sheet.cssRules) {
      if (!r.selectorText || !r.style) continue;
      const decl = [];
      for (const p of KEEP_CSS) {
        const v = r.style.getPropertyValue(p);
        if (!v || (p === 'text-align' && !/center|right|end/i.test(v))) continue;
        decl.push(p + ':' + v);
      }
      if (!decl.length) continue;
      const sel = r.selectorText.split(',').map(s => {
        s = s.trim().replace(/^(html|body)\b\s*/i, '');
        return s ? '.bc-chapter ' + s : '.bc-chapter';
      }).join(',');
      out += sel + '{' + decl.join(';') + '}\n';
    }
    return out;
  }

  async function resourceUrl(base, href) {
    if (/^(data|blob):/i.test(href)) return href;
    const path = BC.Epub.resolve(base, href).path;
    if (!cur.urls.has(path)) {
      if (!cur.zip.has(path)) return '';
      cur.urls.set(path, URL.createObjectURL(await cur.zip.blob(path, BC.mime(path))));
    }
    return cur.urls.get(path);
  }

  function imagesReady(root) {
    const waits = Array.from(root.querySelectorAll('img'))
      .filter(i => !i.complete)
      .map(i => new Promise(r => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); }));
    return Promise.race([Promise.all(waits), new Promise(r => setTimeout(r, 1500))]);
  }

  // Layout and paging.

  function layout() {
    const vw = window.innerWidth;
    const margin = vw < 600 ? 22 : 48;
    const avail = vw - margin * 2;
    const c = el.pageContent;
    if (isFlow()) {
      const fw = Math.floor(Math.min(avail, 680));
      el.reader.style.setProperty('--frame-w', fw + 'px');
      c.style.width = fw + 'px';
      c.style.columnCount = 'auto';
      c.style.columnWidth = 'auto';
      c.style.columnGap = '';
      c.style.transform = '';
      c.classList.remove('spread');
      c.style.setProperty('--page-h', Math.floor(el.pageFrame.clientHeight * 0.9) + 'px');
      cur.page = 0;
      cur.pages = 1;
      return;
    }
    const cols = S.spread && avail >= 960 ? 2 : 1;
    const gap = cols === 2 ? 72 : 48;
    const colW = Math.floor(cols === 2 ? Math.min((avail - gap) / 2, 560) : Math.min(avail, 680));
    const w = cols * colW + (cols - 1) * gap;

    el.reader.style.setProperty('--frame-w', w + 'px');
    c.style.width = w + 'px';
    // Safari ignores a column count of 1 unless a column width is also given.
    c.style.columnWidth = colW + 'px';
    c.style.columnCount = cols;
    c.style.columnGap = gap + 'px';
    c.classList.toggle('spread', cols === 2);
    c.style.setProperty('--page-h', Math.floor(el.pageFrame.clientHeight * 0.94) + 'px');
    cur.step = w + gap;

    const end = c.querySelector('.bc-end');
    const offset = end ? end.getBoundingClientRect().left - c.getBoundingClientRect().left : 0;
    cur.pages = Math.max(1, Math.floor((offset + 1) / cur.step) + 1);
  }

  function relayout() {
    if (isComic()) { comicLayout(); return; }
    if (!cur || cur.ch < 0) return;
    if (isFlow()) {
      const ch = cur.ch, fr = cur.fraction || 0;
      layout();
      const sec = sectionFor(ch);
      if (sec) el.pageFrame.scrollTop = secTop(sec) + fr * sec.offsetHeight;
      return;
    }
    const fraction = cur.page / cur.pages;
    layout();
    show(Math.round(fraction * cur.pages), false);
  }

  function show(page, animate) {
    clearSelection();
    cur.page = Math.max(0, Math.min(cur.pages - 1, page));
    const c = el.pageContent;
    if (!animate) c.style.transition = 'none';
    c.style.transform = 'translate3d(' + (-cur.page * cur.step) + 'px,0,0)';
    if (!animate) { void c.offsetWidth; c.style.transition = ''; }
    updateStatus();
    savePosition();
  }

  function next() {
    if (!cur) return;
    if (isComic()) { showView(cur.v + 1); return; }
    if (isFlow()) { el.pageFrame.scrollBy({ top: el.pageFrame.clientHeight * 0.9, behavior: 'smooth' }); return; }
    if (busy) return;
    if (cur.page < cur.pages - 1) show(cur.page + 1, true);
    else if (cur.ch < cur.epub.spine.length - 1) loadChapter(cur.ch + 1, { page: 0 });
  }

  function prev() {
    if (!cur) return;
    if (isComic()) { showView(cur.v - 1); return; }
    if (isFlow()) { el.pageFrame.scrollBy({ top: -el.pageFrame.clientHeight * 0.9, behavior: 'smooth' }); return; }
    if (busy) return;
    if (cur.page > 0) show(cur.page - 1, true);
    else if (cur.ch > 0) loadChapter(cur.ch - 1, { page: 'last' });
  }

  function pageOfFragment(frag) {
    if (!frag) return 0;
    let target = null;
    try { target = el.pageContent.querySelector('#' + CSS.escape(frag)); } catch (e) { target = null; }
    if (!target) target = el.pageContent.querySelector('[name="' + frag.replace(/"/g, '') + '"]');
    if (!target) return 0;
    const off = target.getBoundingClientRect().left - el.pageContent.getBoundingClientRect().left;
    return Math.max(0, Math.floor((off + 1) / cur.step));
  }

  function goToPath(path, frag) {
    if (isFlow()) {
      const i = cur.epub.spine.findIndex(s => s.path === path);
      const sec = sectionFor(i);
      if (sec) el.pageFrame.scrollTop = frag ? offsetOfFragment(frag, sec) : secTop(sec);
      else if (i >= 0) loadChapter(i, { frag });
      return;
    }
    if (path === cur.epub.spine[cur.ch].path) { show(pageOfFragment(frag), false); return; }
    const i = cur.epub.spine.findIndex(s => s.path === path);
    if (i >= 0) loadChapter(i, { frag });
  }

  function percent() {
    if (isComic()) return (viewPages().slice(-1)[0] + 1) / cur.pages.length;
    if (!cur || cur.ch < 0) return 0;
    const size = cur.epub.spine[cur.ch].size;
    const end = isFlow() ? Math.min(1, (cur.fraction || 0) + (cur.viewFraction || 0)) : (cur.page + 1) / cur.pages;
    return Math.min(1, (cur.cum[cur.ch] + end * size) / cur.total);
  }

  function chapterAt(p) {
    const pos = p * cur.total;
    let i = cur.cum.length - 1;
    while (i > 0 && cur.cum[i] > pos) i--;
    return { ch: i, fraction: Math.max(0, Math.min(0.999, (pos - cur.cum[i]) / cur.epub.spine[i].size)) };
  }

  function jumpToPercent(p) {
    if (isComic()) { showPage(Math.min(cur.pages.length - 1, Math.floor(p * cur.pages.length))); return; }
    const at = chapterAt(p);
    if (isFlow()) loadChapter(at.ch, { fraction: at.fraction });
    else if (at.ch === cur.ch) show(Math.floor(at.fraction * cur.pages), false);
    else loadChapter(at.ch, { fraction: at.fraction });
  }

  // The current place in the book.
  function spot() {
    return isComic() ? { chapter: viewPages()[0], fraction: 0 } : { chapter: cur.ch, fraction: frac() };
  }

  function atSpot(s) {
    if (isComic()) return viewPages().includes(s.chapter);
    if (s.chapter !== cur.ch) return false;
    return isFlow() ? Math.abs(s.fraction - frac()) < 0.002 : Math.round(s.fraction * cur.pages) === cur.page;
  }

  function setScrubText(pct, page, label) {
    el.scrubPct.textContent = pct + '%';
    el.scrubPage.textContent = page;
    el.scrubPage.hidden = isFlow();
    el.scrubLabel.textContent = label;
  }

  // The text around the slider while it is being dragged.
  function scrubPreview(p) {
    if (!cur) return;
    if (isComic()) {
      setScrubText(Math.round(p * 100), (Math.min(cur.pages.length - 1, Math.floor(p * cur.pages.length)) + 1) + ' / ' + cur.pages.length, '');
      return;
    }
    const at = chapterAt(p);
    // Other chapters are not laid out yet, so their page count is estimated from their length.
    const spine = cur.epub.spine;
    const pages = at.ch === cur.ch ? cur.pages : Math.max(1, Math.round(cur.pages * spine[at.ch].size / Math.max(1, spine[cur.ch].size)));
    setScrubText(Math.round(p * 100), (at.ch === cur.ch ? '' : '~') + (Math.floor(at.fraction * pages) + 1) + ' / ' + pages, cur.labels[at.ch]);
  }

  function updateStatus() {
    const pct = Math.floor(percent() * 100);
    if (isComic()) {
      const vp = viewPages();
      el.scrub.value = Math.round(vp[0] / cur.pages.length * 1000);
      setScrubText(pct, vp.map(i => i + 1).join('-') + ' / ' + cur.pages.length, '');
    } else {
      const start = (cur.cum[cur.ch] + frac() * cur.epub.spine[cur.ch].size) / cur.total;
      el.scrub.value = Math.round(start * 1000);
      setScrubText(pct, (cur.page + 1) + ' / ' + cur.pages, cur.labels[cur.ch]);
    }
    el.btnUndo.hidden = !cur.undo || atSpot(cur.undo);
    const marked = !!currentMark();
    el.ribbon.hidden = !marked;
    el.btnMark.classList.toggle('on', marked);
  }

  // Reading state.

  function savePosition() {
    if (!cur) return;
    if (isComic()) cur.state.position = { chapter: viewPages()[0], fraction: 0, percent: percent(), updatedAt: Date.now() };
    else cur.state.position = { chapter: cur.ch, fraction: frac(), percent: percent(), updatedAt: Date.now() };
    cur.state.updatedAt = Date.now();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 400);
  }

  function flushSave() {
    clearTimeout(saveTimer);
    if (cur && cur.state.position) BC.DB.put('state', cur.state).catch(() => {});
  }

  function currentMark() {
    if (isComic()) { const vp = viewPages(); return cur.state.bookmarks.find(b => vp.includes(b.chapter)); }
    if (isFlow()) {
      const f = cur.fraction || 0, vf = cur.viewFraction || 0.1;
      return cur.state.bookmarks.find(b => b.chapter === cur.ch && b.fraction >= f - 0.001 && b.fraction < f + vf * 0.5);
    }
    return cur.state.bookmarks.find(b => b.chapter === cur.ch && Math.round(b.fraction * cur.pages) === cur.page);
  }

  function toggleBookmark() {
    if (!cur) return;
    const existing = currentMark();
    if (existing) {
      cur.state.bookmarks = cur.state.bookmarks.filter(b => b !== existing);
      BC.toast('Bookmark removed');
    } else {
      if (isComic()) {
        const first = viewPages()[0];
        cur.state.bookmarks.push({ id: Date.now(), chapter: first, fraction: 0, percent: percent(), label: 'Page ' + (first + 1), snippet: '' });
      } else cur.state.bookmarks.push({
        id: Date.now(),
        chapter: cur.ch,
        fraction: frac(),
        percent: percent(),
        label: cur.labels[cur.ch],
        snippet: snippetOnPage()
      });
      cur.state.bookmarks.sort((a, b) => a.chapter - b.chapter || a.fraction - b.fraction);
      BC.toast('Bookmarked');
    }
    updateStatus();
    savePosition();
    flushSave();
    if (panelTab === 'bookmarks') renderPanel();
  }

  // First words visible on the current page.
  function snippetOnPage() {
    const fr = el.pageFrame.getBoundingClientRect();
    const flow = isFlow();
    const visible = r => flow ? r.bottom > fr.top + 1 && r.top < fr.bottom - 1 : r.right > fr.left + 1 && r.left < fr.right - 1;
    const beforeView = r => flow ? r.bottom <= fr.top + 1 : r.right <= fr.left + 1;
    const walker = document.createTreeWalker(el.pageContent, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.nodeValue.trim()) continue;
      range.selectNodeContents(t);
      const rects = Array.from(range.getClientRects());
      if (!rects.some(visible)) continue;
      // Narrow down to the first visible character.
      let lo = 0, hi = t.nodeValue.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        range.setStart(t, mid);
        range.setEnd(t, mid + 1);
        const r = range.getBoundingClientRect();
        if (beforeView(r)) lo = mid + 1; else hi = mid;
      }
      const s = t.nodeValue.slice(lo).replace(/\s+/g, ' ').trim();
      return s.length > 90 ? s.slice(0, 90).replace(/\s\S*$/, '') + '...' : s;
    }
    return '';
  }

  async function clearReadingData() {
    if (!confirm('Clear bookmarks and reading position for "' + cur.rec.title + '"?')) return;
    cur.state = { id: cur.rec.id, position: null, bookmarks: [] };
    clearTimeout(saveTimer);
    await BC.DB.del('state', cur.rec.id);
    closePanel();
    hideUI();
    if (isComic()) showView(0); else await loadChapter(0, { page: 0 });
    clearTimeout(saveTimer);
    cur.state.position = null;
    BC.toast('Reading data cleared');
  }

  // Input.

  function onTap(e) {
    if (!cur) return;
    if (Date.now() < swipeUntil) return;
    const a = e.target.closest('a');
    if (a && el.pageContent.contains(a)) {
      if (a.dataset.bcPath !== undefined) { e.preventDefault(); goToPath(a.dataset.bcPath, a.dataset.bcFrag); }
      return;
    }
    // A double-click or a drag ends with a click; neither should turn the page or drop the new selection.
    if (lastPointer === 'mouse' && e.detail > 1 && !isComic()) { clearTimeout(tapTimer); return; }
    if (downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) return;
    if (hasSelection()) { clearSelection(); return; }
    if (!el.panel.hidden) { closePanel(); return; }
    if (!el.readerUi.hidden) { hideUI(); return; }
    if (isComic()) { comicTap(e); return; }
    // Mouse clicks wait briefly so a double-click can select a word instead of turning the page.
    if (lastPointer === 'mouse') {
      clearTimeout(tapTimer);
      const cx = e.clientX;
      tapTimer = setTimeout(() => { if (!hasSelection()) tapZone(cx); }, 250);
      return;
    }
    tapZone(e.clientX);
  }

  function tapZone(clientX) {
    const x = clientX / window.innerWidth;
    const back = isComic() && cur.rtl ? next : prev;
    const fwd = isComic() && cur.rtl ? prev : next;
    if (x < 0.3) back();
    else if (x > 0.7) fwd();
    else showUI();
  }

  function onTouchStart(e) {
    if (isComic() && e.touches.length === 2) {
      const [a, b] = e.touches;
      pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) };
      touch = null;
      return;
    }
    if (isComic() && cur.zoom.s > 1 && e.touches.length === 1) {
      pan = { x: e.touches[0].clientX, y: e.touches[0].clientY, zx: cur.zoom.x, zy: cur.zoom.y };
    }
    if (e.touches.length !== 1 || e.target.closest('#panel, #reader-ui .ui-top, #reader-ui .ui-bottom')) { touch = null; return; }
    touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
  }

  function onTouchEnd(e) {
    if (!touch) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    const quick = Date.now() - touch.t < 700;
    touch = null;
    if (hasSelection()) return;
    if (isComic() && (cur.zoom.s > 1 || pinch)) { if (!e.touches.length) pinch = null; pan = null; return; }
    if (quick && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      swipeUntil = Date.now() + 400;
      if (!el.panel.hidden || !el.readerUi.hidden) return;
      if ((dx < 0) !== (isComic() && cur.rtl)) next(); else prev();
    }
  }

  function onWheel(e) {
    if (isComic() && el.panel.hidden && (e.ctrlKey || cur.zoom.s > 1)) {
      if (e.ctrlKey) zoomAt(cur.zoom.s * Math.exp(-e.deltaY / 100), e.clientX, e.clientY);
      else setZoom(cur.zoom.s, cur.zoom.x - e.deltaX, cur.zoom.y - e.deltaY);
      return;
    }
    if (!cur || isFlow() || !el.panel.hidden || e.target.closest('#panel')) return;
    const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(d) < 20 || Date.now() - wheelAt < 350) return;
    wheelAt = Date.now();
    if (d > 0) next(); else prev();
  }

  function onKey(e) {
    if (!cur || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === 'Escape') {
      if (!el.panel.hidden) closePanel();
      else if (!el.readerUi.hidden) hideUI();
      else BC.App.closeBook();
    } else if (!el.panel.hidden) {
      return;
    } else if (isComic() && cur.rtl && (k === 'ArrowLeft' || k === 'ArrowRight')) {
      if (k === 'ArrowLeft') next(); else prev();
    } else if (k === 'ArrowRight' || k === 'PageDown' || (k === ' ' && !e.shiftKey) || k === 'j') {
      next();
    } else if (k === 'ArrowLeft' || k === 'PageUp' || (k === ' ' && e.shiftKey) || k === 'k') {
      prev();
    } else if (isComic() && (k === '+' || k === '=' || k === '-' || k === '0')) {
      const r = el.comicStage.getBoundingClientRect();
      zoomAt(k === '0' ? 1 : cur.zoom.s * (k === '-' ? 0.8 : 1.25), r.left + r.width / 2, r.top + r.height / 2);
    } else if (isFlow() && (k === 'ArrowDown' || k === 'ArrowUp')) {
      el.pageFrame.scrollBy({ top: k === 'ArrowDown' ? 80 : -80 });
    } else if (k === 'b') {
      toggleBookmark();
    } else if (k === 't') {
      openPanel('contents');
    } else if (k === '+' || k === '=') {
      setScale(S.scale + 0.1);
    } else if (k === '-') {
      setScale(S.scale - 0.1);
    } else {
      return;
    }
    e.preventDefault();
  }

  function showUI() { el.readerUi.hidden = false; uiByHover = false; updateStatus(); }
  function hideUI() { if (cur && cur.undo) cur.undo.settled = true; el.readerUi.hidden = true; uiByHover = false; clearTimeout(hoverHide); }

  // Mouse near the top or bottom edge shows the bars; moving away hides them again.
  function onHover(e) {
    if (e.pointerType !== 'mouse' || !cur || !el.panel.hidden || e.buttons) return;
    const edge = 70;
    const nearEdge = e.clientY < edge || e.clientY > window.innerHeight - edge;
    if (nearEdge || e.target.closest('.ui-top, .ui-bottom')) {
      clearTimeout(hoverHide);
      if (el.readerUi.hidden) { showUI(); uiByHover = true; }
    } else if (uiByHover && !el.readerUi.hidden) {
      clearTimeout(hoverHide);
      hoverHide = setTimeout(() => { if (uiByHover) hideUI(); }, 450);
    }
  }

  // Text selection, so the system's own Look Up can be used.

  function hasSelection() {
    const sel = window.getSelection();
    return !!(sel && !sel.isCollapsed && sel.toString().trim());
  }

  function clearSelection() {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) sel.removeAllRanges();
  }

  // Continuous scroll.

  function isFlow() { return S.flow === 'scroll' && !isComic(); }

  // Position within the current chapter, 0 to 1.
  function frac() { return isFlow() ? cur.fraction || 0 : cur.page / cur.pages; }

  function section(i, nodes) { return h('section', { class: 'bc-sec', 'data-ch': String(i) }, nodes); }
  // Section top in the scroll frame's coordinates.
  function secTop(sec) { return el.pageContent.offsetTop + sec.offsetTop; }
  function sectionFor(i) { return el.pageContent.querySelector('.bc-sec[data-ch="' + i + '"]'); }

  function offsetOfFragment(frag, sec) {
    let target = null;
    try { target = sec.querySelector('#' + CSS.escape(frag)); } catch (e) { target = null; }
    if (!target) return secTop(sec);
    return target.getBoundingClientRect().top - el.pageFrame.getBoundingClientRect().top + el.pageFrame.scrollTop - 12;
  }

  function onFlowScroll() {
    if (!cur || !isFlow()) return;
    const f = el.pageFrame;
    const secs = el.pageContent.querySelectorAll('.bc-sec');
    if (!secs.length) return;
    let sec = secs[0];
    for (const s of secs) if (secTop(s) <= f.scrollTop + 1) sec = s;
    cur.ch = +sec.dataset.ch;
    cur.fraction = Math.max(0, Math.min(0.999, (f.scrollTop - secTop(sec)) / Math.max(1, sec.offsetHeight)));
    cur.viewFraction = f.clientHeight / Math.max(1, sec.offsetHeight);
    updateStatus();
    savePosition();
    if (f.scrollHeight - f.scrollTop - f.clientHeight < f.clientHeight * 1.5) extendFlow(1);
    else if (f.scrollTop < f.clientHeight) extendFlow(-1);
  }

  // Adds the next (dir 1) or previous (dir -1) chapter to the scroll, keeping the view still.
  async function extendFlow(dir) {
    if (flowLoading) return;
    const secs = el.pageContent.querySelectorAll('.bc-sec');
    const edge = dir > 0 ? secs[secs.length - 1] : secs[0];
    const i = +edge.dataset.ch + dir;
    if (i < 0 || i >= cur.epub.spine.length) return;
    flowLoading = true;
    const token = loadToken;
    try {
      const built = await buildChapter(cur.epub.spine[i].path);
      if (token !== loadToken || !cur || !isFlow()) return;
      cur.css.set(i, built.css);
      el.bookCss.textContent = Array.from(cur.css.values()).join('\n');
      const sec = section(i, built.nodes);
      const f = el.pageFrame;
      if (dir > 0) {
        el.pageContent.append(sec);
      } else {
        const h0 = f.scrollHeight;
        el.pageContent.prepend(sec);
        f.scrollTop += f.scrollHeight - h0;
        const h1 = f.scrollHeight;
        await imagesReady(sec);
        f.scrollTop += f.scrollHeight - h1;
      }
      trimFlow(dir);
    } finally {
      flowLoading = false;
    }
  }

  // Keeps at most four chapters in the scroll.
  function trimFlow(dir) {
    const secs = el.pageContent.querySelectorAll('.bc-sec');
    if (secs.length <= 4) return;
    const f = el.pageFrame;
    if (dir > 0) {
      const shift = secs[1].offsetTop - secs[0].offsetTop;
      cur.css.delete(+secs[0].dataset.ch);
      secs[0].remove();
      f.scrollTop -= shift;
    } else {
      const last = secs[secs.length - 1];
      cur.css.delete(+last.dataset.ch);
      last.remove();
    }
  }

  function setFlow(v) {
    if (v === (isFlow() ? 'scroll' : 'pages')) return;
    const ch = cur.ch, fr = frac();
    S.flow = v;
    S.save();
    applySettings();
    loadChapter(ch, { fraction: fr });
    renderPanel();
  }

  // Settings.

  function applySettings() {
    el.reader.classList.toggle('comic', isComic());
    el.reader.style.setProperty('--font-scale', S.scale);
    el.reader.style.setProperty('--align', S.align === 'justify' ? 'justify' : 'left');
    el.reader.classList.toggle('font-serif', S.font === 'serif');
    el.reader.classList.toggle('font-sans', S.font === 'sans');
    el.reader.classList.toggle('flow-scroll', isFlow());
    el.reader.classList.toggle('bg-black', S.bg === 'black');
    setThemeColour();
  }

  function changeSetting(fn) {
    fn();
    S.save();
    applySettings();
    requestAnimationFrame(relayout);
    renderPanel();
  }

  function setScale(v) {
    changeSetting(() => { S.scale = Math.round(Math.max(0.7, Math.min(1.8, v)) * 10) / 10; });
  }

  function setTheme(id) {
    cur.rec.theme = id;
    el.reader.dataset.theme = id;
    setThemeColour();
    BC.DB.put('books', cur.rec).catch(() => {});
    requestAnimationFrame(relayout);
    renderPanel();
  }

  function setThemeColour() {
    const bg = getComputedStyle(el.reader).getPropertyValue('--bg').trim() || '#000000';
    document.querySelector('meta[name="theme-color"]').setAttribute('content', bg);
  }

  // Side panel.

  function openPanel(tab) {
    panelTab = tab === 'settings' ? 'settings' : (tab || 'contents');
    el.panel.hidden = false;
    renderPanel();
  }

  function closePanel() {
    el.panel.hidden = true;
    panelTab = null;
  }

  function renderPanel() {
    if (!cur || el.panel.hidden) return;
    if (isComic() && panelTab === 'contents') panelTab = 'bookmarks';
    const tabs = panelTab === 'settings' ? [['settings', isComic() ? 'Comic' : 'Text & theme']]
      : isComic() ? [['bookmarks', 'Bookmarks']] : [['contents', 'Contents'], ['bookmarks', 'Bookmarks']];
    el.panelTabs.replaceChildren(...tabs.map(([id, label]) =>
      h('button', { class: id === panelTab ? 'on' : '', text: label, onclick: () => { panelTab = id; renderPanel(); } })));
    const body = panelTab === 'contents' ? contentsPanel() : panelTab === 'bookmarks' ? bookmarksPanel() : settingsPanel();
    el.panelBody.replaceChildren(...body);
  }

  function contentsPanel() {
    const entries = cur.epub.toc.length
      ? cur.epub.toc
      : cur.epub.spine.map((s, i) => ({ label: 'Section ' + (i + 1), path: s.path, frag: '', depth: 0 }));
    let currentDone = false;
    const items = entries.map(t => {
      const i = cur.epub.spine.findIndex(s => s.path === t.path);
      return h('button', {
        class: 'list-item' + (i === cur.ch && !currentDone && (currentDone = true) ? ' current' : ''),
        style: '--depth:' + Math.min(t.depth, 4),
        text: t.label,
        onclick: () => { closePanel(); hideUI(); goToPath(t.path, t.frag); }
      });
    });
    setTimeout(() => { const c = el.panelBody.querySelector('.current'); if (c) c.scrollIntoView({ block: 'center' }); }, 0);
    return items;
  }

  function bookmarksPanel() {
    const marked = !!currentMark();
    const out = [h('div', { class: 'danger-row', style: 'padding-top:14px' },
      h('button', { text: marked ? 'Remove bookmark on this page' : 'Bookmark this page', onclick: toggleBookmark }))];
    if (!cur.state.bookmarks.length) {
      out.push(h('div', { class: 'panel-note', text: 'No bookmarks yet. Tap the ribbon icon, or press B on a keyboard, to mark a page.' }));
      return out;
    }
    out.push(h('div', { class: 'section-label', text: cur.state.bookmarks.length + ' bookmark' + (cur.state.bookmarks.length > 1 ? 's' : '') }));
    for (const b of cur.state.bookmarks) {
      out.push(h('div', { class: 'mark-row' },
        h('button', {
          class: 'list-item',
          onclick: () => { closePanel(); hideUI(); goToBookmark(b); }
        }, b.snippet ? '"' + b.snippet + '"' : b.label, h('small', { text: b.label + '  \u00b7  ' + Math.floor((b.percent || 0) * 100) + '%' })),
        h('button', {
          class: 'icon-btn', 'aria-label': 'Delete bookmark', html: BC.icon('close'),
          onclick: () => {
            cur.state.bookmarks = cur.state.bookmarks.filter(x => x !== b);
            updateStatus(); savePosition(); flushSave(); renderPanel();
          }
        })));
    }
    return out;
  }

  function goToBookmark(b) {
    if (isComic()) { showPage(b.chapter); return; }
    if (isFlow()) {
      const sec = sectionFor(b.chapter);
      if (sec) el.pageFrame.scrollTop = secTop(sec) + b.fraction * sec.offsetHeight;
      else loadChapter(b.chapter, { fraction: b.fraction });
      return;
    }
    if (b.chapter === cur.ch) show(Math.round(b.fraction * cur.pages), false);
    else loadChapter(b.chapter, { fraction: b.fraction });
  }

  function seg(options, value, onPick) {
    return h('div', { class: 'seg' }, options.map(([v, label]) =>
      h('button', { class: v === value ? 'on' : '', text: label, onclick: () => onPick(v) })));
  }

  function settingsPanel() {
    if (isComic()) return comicSettings();
    return [
      h('div', { class: 'section-label', text: 'Page turning' }),
      seg([['pages', 'Pages'], ['scroll', 'Scroll']], isFlow() ? 'scroll' : 'pages', setFlow),
      h('div', { class: 'section-label', text: 'Text size' }),
      h('div', { class: 'seg' },
        h('button', { text: 'A-', 'aria-label': 'Smaller text', onclick: () => setScale(S.scale - 0.1) }),
        h('div', { class: 'seg-value', text: Math.round(S.scale * 100) + '%' }),
        h('button', { text: 'A+', 'aria-label': 'Larger text', onclick: () => setScale(S.scale + 0.1) })),
      h('div', { class: 'section-label', text: 'Typeface' }),
      seg([['theme', 'Theme'], ['serif', 'Serif'], ['sans', 'Sans']], S.font, v => changeSetting(() => { S.font = v; })),
      h('div', { class: 'section-label', text: 'Background' }),
      seg([['theme', 'Theme'], ['black', 'Black']], S.bg === 'black' ? 'black' : 'theme', v => changeSetting(() => { S.bg = v; })),
      h('div', { class: 'section-label', text: 'Alignment' }),
      seg([['left', 'Left'], ['justify', 'Justified']], S.align, v => changeSetting(() => { S.align = v; })),
      !isFlow() && h('div', { class: 'section-label', text: 'Wide screens' }),
      !isFlow() && seg([[true, 'Two pages'], [false, 'One page']], S.spread, v => changeSetting(() => { S.spread = v; })),
      h('div', { class: 'section-label', text: 'Theme for this book' }),
      h('div', { class: 'theme-grid' }, BC.Themes.list.map(t =>
        h('button', { class: 'theme-tile' + (t.id === (cur.rec.theme || 'plain') ? ' on' : ''), 'data-theme': t.id, onclick: () => setTheme(t.id) },
          h('div', { class: 'theme-bg', 'aria-hidden': 'true' }, h('div', { class: 'fx fx-a' }), h('div', { class: 'fx fx-b' })),
          h('span', { class: 'tile-aa', text: 'Aa' }),
          h('span', { class: 'tile-name', text: t.name })))),
      h('div', { class: 'section-label', text: 'This book' }),
      h('div', { class: 'danger-row' },
        h('button', { text: 'Choose cover image', onclick: () => BC.App.pickCover(cur.rec.id) }),
        cur.customCover && h('button', { text: 'Restore the original cover', onclick: () => BC.App.restoreCover(cur.rec.id) }),
        h('button', { text: 'Clear reading data (position and bookmarks)', onclick: clearReadingData }),
        !cur.rec.path && h('button', { class: 'warn', text: 'Remove from bookcase', onclick: () => BC.App.removeBook(cur.rec.id) }))
    ];
  }

  // Comics: one or two page pictures at a time, with zoom.

  function isComic() { return !!(cur && cur.comic); }

  async function openComic(rec, zip, state, customCover) {
    const c = await BC.Comic.open(zip, rec);
    cur = {
      rec, zip, state, comic: true, pages: c.pages, rtl: rec.rtl !== undefined ? rec.rtl : c.rtl,
      views: [], v: 0, urls: new Map(), zoom: { s: 1, x: 0, y: 0 }, customCover
    };
    el.reader.dataset.theme = 'plain';
    el.uiTitle.textContent = rec.title;
    el.comicStage.hidden = false;
    applySettings();
    hideUI();
    closePanel();
    el.reader.hidden = false;
    document.body.classList.add('reading');
    setThemeColour();
    comicLayout(state.position ? state.position.chapter | 0 : 0);
  }

  // Splits the pages into views: two at a time on wide screens, with the cover on its own.
  function comicLayout(keepPage) {
    const page = keepPage !== undefined ? keepPage : (cur.views.length ? viewPages()[0] : 0);
    const spread = S.comicSpread && window.innerWidth >= 900 && window.innerWidth > window.innerHeight;
    const n = cur.pages.length;
    cur.views = [];
    if (spread) {
      cur.views.push([0]);
      for (let i = 1; i < n; i += 2) cur.views.push(i + 1 < n ? [i, i + 1] : [i]);
    } else {
      for (let i = 0; i < n; i++) cur.views.push([i]);
    }
    showPage(Math.max(0, Math.min(n - 1, page)));
  }

  function viewPages() { return cur.views[cur.v] || [0]; }

  function showPage(page) { showView(Math.max(0, cur.views.findIndex(v => v.includes(page)))); }

  async function pageUrl(i) {
    if (!cur.urls.has(i)) {
      const path = cur.pages[i];
      cur.urls.set(i, cur.zip.blob(path, BC.mime(path)).then(b => URL.createObjectURL(b)));
    }
    return cur.urls.get(i);
  }

  async function showView(v) {
    if (!cur || v < 0 || v >= cur.views.length) return;
    cur.v = v;
    setZoom(1, 0, 0);
    const pages = viewPages();
    const token = ++loadToken;
    const urls = await Promise.all(pages.map(pageUrl));
    if (token !== loadToken || !cur) return;
    const imgs = urls.map((u, k) => h('img', { src: u, alt: 'Page ' + (pages[k] + 1), draggable: 'false' }));
    if (cur.rtl) imgs.reverse();
    el.comicPages.classList.toggle('two', imgs.length === 2);
    el.comicPages.replaceChildren(...imgs);
    updateStatus();
    savePosition();
    // Load the neighbouring pages ahead and let go of distant ones.
    const near = new Set();
    for (let d = -2; d <= 2; d++) for (const i of cur.views[v + d] || []) near.add(i);
    for (const i of near) pageUrl(i);
    for (const [i, p] of cur.urls) {
      if (!near.has(i)) { cur.urls.delete(i); p.then(u => URL.revokeObjectURL(u)); }
    }
  }

  // Single taps turn pages; a double tap or double-click zooms in or back out.
  function comicTap(e) {
    const now = Date.now();
    const double = (lastPointer === 'mouse' && e.detail > 1) || (lastPointer !== 'mouse' && now - lastTapAt < 300);
    lastTapAt = double ? 0 : now;
    clearTimeout(tapTimer);
    if (double) { zoomAt(cur.zoom.s > 1 ? 1 : 2.5, e.clientX, e.clientY); return; }
    if (cur.zoom.s > 1) return;
    const cx = e.clientX;
    tapTimer = setTimeout(() => tapZone(cx), 260);
  }

  function zoomAt(s, px, py) {
    const r = el.comicStage.getBoundingClientRect();
    const z = cur.zoom;
    s = Math.max(1, Math.min(5, s));
    const lx = px - r.left, ly = py - r.top;
    setZoom(s, lx - (lx - z.x) * (s / z.s), ly - (ly - z.y) * (s / z.s));
  }

  // Keeps the zoomed pages covering the stage.
  function setZoom(s, x, y) {
    const w = el.comicStage.clientWidth, hgt = el.comicStage.clientHeight;
    if (s <= 1.001) { s = 1; x = 0; y = 0; }
    x = Math.min(0, Math.max(w - w * s, x));
    y = Math.min(0, Math.max(hgt - hgt * s, y));
    cur.zoom = { s, x, y };
    el.comicPages.style.transform = s === 1 ? '' : 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')';
    el.reader.classList.toggle('zoomed', s > 1);
  }

  function onPanMove(e) {
    if (!pan || !isComic() || e.pointerType !== 'mouse' || !e.buttons) return;
    setZoom(cur.zoom.s, pan.zx + e.clientX - pan.x, pan.zy + e.clientY - pan.y);
  }

  function onTouchMove(e) {
    if (!isComic()) return;
    if (pinch && e.touches.length === 2) {
      const [a, b] = e.touches;
      const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      zoomAt(cur.zoom.s * d / pinch.d, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      pinch.d = d;
    } else if (pan && e.touches.length === 1 && cur.zoom.s > 1) {
      const t = e.touches[0];
      setZoom(cur.zoom.s, pan.zx + t.clientX - pan.x, pan.zy + t.clientY - pan.y);
    }
  }

  function setRtl(v) {
    cur.rtl = v;
    cur.rec.rtl = v;
    BC.DB.put('books', cur.rec).catch(() => {});
    showView(cur.v);
    renderPanel();
  }

  function comicSettings() {
    return [
      h('div', { class: 'section-label', text: 'Reading direction' }),
      seg([[false, 'Left to right'], [true, 'Right to left (manga)']], cur.rtl, setRtl),
      h('div', { class: 'section-label', text: 'Wide screens' }),
      seg([[true, 'Two pages'], [false, 'One page']], S.comicSpread, v => { S.comicSpread = v; S.save(); comicLayout(); renderPanel(); }),
      h('div', { class: 'panel-note', text: 'Pinch, double-tap or double-click to zoom; drag to move around while zoomed.' }),
      h('div', { class: 'section-label', text: 'This comic' }),
      h('div', { class: 'danger-row' },
        h('button', { text: 'Choose cover image', onclick: () => BC.App.pickCover(cur.rec.id) }),
        cur.customCover && h('button', { text: 'Restore the original cover', onclick: () => BC.App.restoreCover(cur.rec.id) }),
        h('button', { text: 'Clear reading data (position and bookmarks)', onclick: clearReadingData }),
        !cur.rec.path && h('button', { class: 'warn', text: 'Remove from bookcase', onclick: () => BC.App.removeBook(cur.rec.id) }))
    ];
  }

  function coverChanged(id, custom) {
    if (cur && cur.rec.id === id) { cur.customCover = custom; renderPanel(); }
  }

  return { init, open, close, isOpen, coverChanged };
})();

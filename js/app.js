'use strict';

BC.App = (function () {
  const $ = id => document.getElementById(id);
  let readerOpen = false;
  let libScroll = 0;
  let editing = false;
  let coverFor = null;
  let importFor = null;

  async function start() {
    document.querySelectorAll('[data-icon]').forEach(b => b.insertAdjacentHTML('afterbegin', BC.icon(b.dataset.icon)));
    BC.Library.init();
    BC.Reader.init();

    $('btn-add').onclick = () => $('file-input').click();
    $('btn-empty-add').onclick = () => $('file-input').click();
    $('file-input').onchange = e => { importFiles(e.target.files); e.target.value = ''; };
    $('btn-edit').onclick = () => {
      editing = BC.Library.setEditing(!editing);
      $('btn-edit').textContent = editing ? 'Done' : 'Edit';
    };
    $('btn-view').onclick = () => BC.Library.openViewMenu($('btn-view'));
    $('btn-menu').onclick = () => openMainMenu();
    $('cover-input').onchange = e => { if (e.target.files[0]) setCover(coverFor, e.target.files[0]); e.target.value = ''; };
    $('data-input').onchange = e => { if (e.target.files[0]) importData(e.target.files[0], importFor); e.target.value = ''; };

    // Desktop: drop EPUB and CBZ files anywhere on the bookcase.
    window.addEventListener('dragover', e => {
      if (readerOpen || !e.dataTransfer || !Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      document.body.classList.add('drop-hover');
    });
    window.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop-hover'); });
    window.addEventListener('drop', e => {
      document.body.classList.remove('drop-hover');
      if (readerOpen || !e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      importFiles(e.dataTransfer.files);
    });

    window.addEventListener('popstate', () => { if (readerOpen) closeBook(true); });

    if (!('DecompressionStream' in window)) BC.toast('This browser is too old to open EPUB files (needs iOS 16.4 or later)', 8000);

    try { await BC.Library.reload(); }
    catch (err) { console.error(err); BC.toast('Could not open storage: ' + err.message, 8000); }

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache unavailable', err));
    }
  }

  async function openBook(id) {
    if (readerOpen) return;
    BC.menu.close();
    const rec = await BC.DB.get('books', id);
    if (!rec) return;
    libScroll = window.scrollY;
    readerOpen = true;
    try {
      await BC.Reader.open(rec);
    } catch (err) {
      console.error(err);
      readerOpen = false;
      BC.toast('Could not open this book: ' + err.message, 5000);
      return;
    }
    $('library').hidden = true;
    history.pushState({ reader: id }, '');
  }

  function closeBook(fromHistory) {
    if (!readerOpen) return;
    readerOpen = false;
    BC.Reader.close();
    $('library').hidden = false;
    window.scrollTo(0, libScroll);
    BC.Library.reload();
    if (!fromHistory) history.back();
  }

  async function removeBook(id) {
    const rec = await BC.DB.get('books', id);
    if (!rec || !confirm('Remove "' + rec.title + '" from your bookcase?\n\nThis deletes the stored copy and its reading data. Your original file is not touched.')) return;
    if (readerOpen) closeBook();
    await BC.DB.removeBook(id);
    await BC.Library.reload();
    BC.toast('Removed "' + rec.title + '"');
  }

  // Adding books.

  async function importFiles(list) {
    const files = Array.from(list).filter(f => /\.(epub|cbz)$/i.test(f.name) || f.type === 'application/epub+zip');
    if (!files.length) { BC.toast('No EPUB or CBZ files found in that selection'); return; }
    let added = 0, skipped = 0;
    const failed = [];
    for (let i = 0; i < files.length; i++) {
      BC.toast(files.length > 1 ? 'Adding ' + (i + 1) + ' of ' + files.length + '...' : 'Adding ' + files[i].name + '...', 60000);
      try {
        if (await importOne(files[i])) added++; else skipped++;
      } catch (err) {
        console.error(files[i].name, err);
        failed.push(files[i].name);
      }
      if (added && (i % 5 === 4)) await BC.Library.reload();
    }
    await BC.Library.reload();
    const parts = [];
    if (added) parts.push('Added ' + added + ' book' + (added > 1 ? 's' : ''));
    if (skipped) parts.push(skipped + ' already on your shelves');
    if (failed.length) parts.push('could not read ' + failed.join(', '));
    BC.toast(parts.join('; '), failed.length ? 7000 : 3000);
    if (added && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async function importOne(file) {
    const buf = await file.arrayBuffer();
    const zip = new BC.Zip(new Uint8Array(buf));
    const extra = {};
    let m, coverPath;
    if (!zip.has('META-INF/container.xml')) {
      const c = await BC.Comic.fromCbz(zip, file.name);
      m = c.meta;
      coverPath = c.coverPath;
      Object.assign(extra, { kind: 'comic', format: 'cbz', rtl: c.rtl, pageCount: c.pages.length });
    } else {
      const epub = await BC.Epub.parse(zip);
      m = epub.meta;
      coverPath = epub.coverPath;
      const c = await BC.Comic.fromEpub(zip, epub);
      if (c) {
        coverPath = coverPath || c.pages[0];
        Object.assign(extra, { kind: 'comic', format: 'epub', rtl: c.rtl, pageCount: c.pages.length });
      }
    }
    const id = 'b' + BC.hash([m.identifier, m.title, m.author].join('|')) + '-' + buf.byteLength.toString(36);
    if (await BC.DB.get('books', id)) return false;

    let cover = null;
    if (coverPath) {
      try { cover = await shrinkCover(await zip.blob(coverPath, BC.mime(coverPath))); } catch (e) { cover = null; }
    }
    const order = (await BC.DB.all('books')).reduce((mx, b) => Math.max(mx, b.order), -1) + 1;
    await BC.DB.put('files', { id, buf });
    if (cover) await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type });
    await BC.DB.put('books', {
      id, title: m.title, author: m.author, subjects: m.subjects, language: m.language,
      theme: extra.kind === 'comic' ? 'plain' : BC.Themes.guess(m), order, addedAt: Date.now(), size: buf.byteLength,
      ...extra
    });
    return true;
  }

  // Stores a small JPEG copy of the cover for the shelves.
  async function shrinkCover(blob) {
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
  }

  // Custom covers.

  function pickCover(id) {
    coverFor = id;
    $('cover-input').click();
  }

  async function setCover(id, file) {
    if (!id) return;
    try {
      const cover = await shrinkCover(file);
      await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type, custom: true });
    } catch (err) {
      BC.toast('Could not use that image: ' + err.message);
      return;
    }
    coverUpdated(id, true);
    BC.toast('Cover changed');
  }

  async function restoreCover(id) {
    const file = await BC.DB.get('files', id);
    const rec = await BC.DB.get('books', id);
    if (!file || !rec) return;
    const zip = new BC.Zip(new Uint8Array(file.buf));
    const coverPath = rec.kind === 'comic' ? (await BC.Comic.open(zip, rec)).coverPath : (await BC.Epub.parse(zip)).coverPath;
    if (coverPath) {
      const cover = await shrinkCover(await zip.blob(coverPath, BC.mime(coverPath)));
      await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type });
    } else {
      await BC.DB.del('covers', id);
    }
    coverUpdated(id, false);
    BC.toast('Original cover restored');
  }

  function coverUpdated(id, custom) {
    BC.Library.forget(id);
    BC.Reader.coverChanged(id, custom);
    if (!readerOpen) BC.Library.reload();
  }

  // Reading data export and import, for moving progress between devices by hand.

  async function exportData(onlyId) {
    let books = (await BC.DB.all('books')).sort((a, b) => a.order - b.order);
    if (onlyId) books = books.filter(b => b.id === onlyId);
    const states = new Map((await BC.DB.all('state')).map(s => [s.id, s]));
    const data = {
      app: 'bookcase', version: 1, exported: new Date().toISOString(),
      books: books.map(b => ({
        id: b.id, title: b.title, author: b.author, theme: b.theme, order: b.order, state: states.get(b.id) || null
      }))
    };
    const name = onlyId && books[0]
      ? books[0].title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'book'
      : 'all';
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'bookcase-' + name + '-' + data.exported.slice(0, 10) + '.json';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function importDataFor(id) {
    importFor = id || null;
    $('data-input').click();
  }

  // Merges a file of reading data; with onlyId, only that book is touched.
  async function importData(file, onlyId) {
    importFor = null;
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { BC.toast('That file is not Bookcase reading data'); return; }
    if (!data || data.app !== 'bookcase' || !Array.isArray(data.books)) { BC.toast('That file is not Bookcase reading data'); return; }
    const key = b => (b.title + '|' + b.author).toLowerCase();
    const findEntry = local => data.books.find(e => e.id === local.id) || data.books.find(e => key(e) === key(local));

    if (onlyId) {
      const local = await BC.DB.get('books', onlyId);
      if (!local) return;
      let entry = findEntry(local);
      if (!entry && data.books.length === 1 &&
          confirm('This file has reading data for "' + data.books[0].title + '".\n\nApply it to "' + local.title + '"?')) {
        entry = data.books[0];
      }
      if (!entry) { BC.toast('No reading data for "' + local.title + '" in that file'); return; }
      await mergeEntry(local, entry);
      await BC.Library.reload();
      BC.toast('Reading data merged for "' + local.title + '"');
      return;
    }

    let matched = 0;
    for (const local of await BC.DB.all('books')) {
      const entry = findEntry(local);
      if (!entry) continue;
      matched++;
      await mergeEntry(local, entry);
    }
    await BC.Library.reload();
    BC.toast('Reading data merged for ' + matched + ' of ' + data.books.length + ' books');
  }

  // Newest position wins; bookmarks from both sides are kept.
  async function mergeEntry(local, entry) {
    if (entry.theme && entry.theme !== local.theme) { local.theme = entry.theme; await BC.DB.put('books', local); }
    if (!entry.state) return;
    const mine = (await BC.DB.get('state', local.id)) || { id: local.id, position: null, bookmarks: [] };
    const theirs = entry.state;
    const pos = [mine.position, theirs.position].filter(Boolean).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
    const marks = new Map();
    for (const b of (mine.bookmarks || []).concat(theirs.bookmarks || [])) marks.set(b.chapter + ':' + b.fraction.toFixed(4), b);
    await BC.DB.put('state', {
      id: local.id, position: pos, updatedAt: Date.now(),
      bookmarks: Array.from(marks.values()).sort((a, b) => a.chapter - b.chapter || a.fraction - b.fraction)
    });
  }

  async function clearData(id) {
    const rec = await BC.DB.get('books', id);
    if (!rec || !confirm('Clear bookmarks and reading position for "' + rec.title + '"?')) return;
    await BC.DB.del('state', id);
    await BC.Library.reload();
    BC.toast('Reading data cleared for "' + rec.title + '"');
  }

  function openMainMenu() {
    const info = BC.h('div', { class: 'popover-info', text: 'Bookcase ' + BC.VERSION + '.' });
    const el = BC.menu.open([
      BC.menuItem('Export all reading data', () => exportData()),
      BC.menuItem('Import all reading data', () => importDataFor(null)),
      info
    ], $('btn-menu'));
    if (!el) return;
    const lines = [info.textContent];
    const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    if (/iPhone|iPad/.test(navigator.userAgent) && !standalone) lines.push('To install: tap Share, then Add to Home Screen.');
    info.textContent = lines.join(' ');
    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(est => {
        info.textContent = lines.concat('Using ' + (est.usage / 1048576).toFixed(1) + ' MB of storage on this device.').join(' ');
      }).catch(() => {});
    }
  }

  document.addEventListener('DOMContentLoaded', start);

  return { openBook, closeBook, removeBook, pickCover, restoreCover, exportData, importDataFor, clearData };
})();

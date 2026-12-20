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

    $('connect-version').textContent = $('lib-version').textContent = 'v' + BC.VERSION;
    $('btn-refresh').onclick = () => connect(BC.Files.canKeep ? 'ready' : 'choose', true);
    $('btn-connect').onclick = () => connect(connectMode, false);
    $('btn-connect-other').onclick = () => connect('choose', false);
    $('btn-edit').onclick = () => {
      editing = BC.Library.setEditing(!editing);
      $('btn-edit').textContent = editing ? 'Done' : 'Edit';
    };
    $('btn-view').onclick = () => BC.Library.openViewMenu($('btn-view'));
    $('btn-menu').onclick = () => openMainMenu();
    $('cover-input').onchange = e => { if (e.target.files[0]) setCover(coverFor, e.target.files[0]); e.target.value = ''; };
    $('data-input').onchange = e => { if (e.target.files[0]) importData(e.target.files[0], importFor); e.target.value = ''; };

    window.addEventListener('popstate', () => { if (readerOpen) closeBook(true); });

    if (!('DecompressionStream' in window)) BC.toast('This browser is too old to open EPUB files (needs iOS 16.4 or later)', 8000);

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache unavailable', err));
    }

    let st = { state: 'choose' };
    try { st = await BC.Files.status(); }
    catch (err) { console.error(err); BC.toast('Could not open storage: ' + err.message, 8000); }
    if (st.state === 'ready') await connect('ready', false);
    else showConnect(st);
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

  // Removes a book stored in the app before the collection folder; books in the folder come and go with their files.
  async function removeBook(id) {
    const rec = await BC.DB.get('books', id);
    if (!rec || rec.path || !confirm('Remove "' + rec.title + '" from your bookcase?\n\nThis deletes the copy stored in the app and its reading data. To keep them, put the book in your collection folder and tap Refresh first.')) return;
    if (readerOpen) closeBook();
    await BC.DB.removeBook(id);
    await BC.Library.reload();
    BC.toast('Removed "' + rec.title + '"');
  }

  // A book's bytes: from the collection folder, or from the copy stored by earlier versions.
  async function bookData(rec) {
    const f = BC.Files.file(rec);
    if (f) return f.arrayBuffer();
    const stored = await BC.DB.get('files', rec.id);
    if (stored) return stored.buf;
    throw new Error('It is not in your collection folder');
  }

  // Connecting the collection.

  let connectMode = 'choose';

  function showConnect(st) {
    connectMode = st.state;
    $('library').hidden = true;
    $('connect').hidden = false;
    $('connect-busy').hidden = true;
    $('btn-connect').hidden = false;
    const kept = st.state === 'allow';
    $('btn-connect').textContent = kept ? 'Connect "' + st.name + '"' : 'Choose your books folder';
    $('btn-connect-other').hidden = !kept;
    $('connect-text').textContent = !BC.Files.canFolder
      ? 'This browser cannot open a whole folder. On iPhone and iPad, update to iOS 18.4 or later.'
      : kept
        ? 'The browser asks again before the app can read your books folder.'
        : BC.Files.canKeep
          ? 'Choose the folder that holds your books. Every EPUB and CBZ inside it becomes a book, and the folder is remembered on this device. Nothing is copied.'
          : 'Choose the folder that holds your books. Every EPUB and CBZ inside it becomes a book. Nothing is copied; this browser forgets the folder when the app closes, so it is chosen again each time.';
    $('btn-connect').disabled = !BC.Files.canFolder;
  }

  // Reads the collection folder and brings the books up to date.
  async function connect(mode, refreshing) {
    if (readerOpen) return;
    let entries;
    const busy = msg => {
      $('connect-busy').hidden = false;
      $('connect-busy').textContent = msg;
      $('btn-connect').hidden = true;
      $('btn-connect-other').hidden = true;
    };
    try {
      entries = await BC.Files.connect(mode, () => { if (!refreshing) busy('Reading your collection...'); else BC.toast('Reading your collection...', 60000); });
    } catch (err) {
      console.error(err);
      BC.toast('Could not open that folder: ' + err.message, 6000);
      if (!refreshing) showConnect(await BC.Files.status());
      return;
    }
    if (!entries) { if (!refreshing) showConnect(await BC.Files.status()); return; }
    let changed = [];
    try {
      changed = await BC.Scan.sync(entries, (i, n) => {
        const msg = 'Reading book ' + i + ' of ' + n + '...';
        if (refreshing) BC.toast(msg, 60000); else busy(msg);
      });
    } catch (err) {
      console.error(err);
      BC.toast('Could not read the collection: ' + err.message, 8000);
    }
    changed.forEach(id => BC.Library.forget(id));
    $('connect').hidden = true;
    $('library').hidden = false;
    await BC.Library.reload();
    $('empty-folder').textContent = BC.Files.rootName() ? '"' + BC.Files.rootName() + '"' : 'this folder';
    if (refreshing) BC.toast(changed.length ? changed.length + (changed.length === 1 ? ' book' : ' books') + ' new or updated' : 'Collection is up to date', 2400);
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  // Custom covers.

  function pickCover(id) {
    coverFor = id;
    $('cover-input').click();
  }

  async function setCover(id, file) {
    if (!id) return;
    try {
      const cover = await BC.shrinkImage(file);
      await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type, custom: true });
    } catch (err) {
      BC.toast('Could not use that image: ' + err.message);
      return;
    }
    coverUpdated(id, true);
    BC.toast('Cover changed');
  }

  async function restoreCover(id) {
    const rec = await BC.DB.get('books', id);
    if (!rec) return;
    let cover;
    try { cover = await BC.Scan.restoreCover(rec, await bookData(rec)); }
    catch (err) { BC.toast('Could not read the cover: ' + err.message); return; }
    if (cover) await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type });
    else await BC.DB.del('covers', id);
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
      BC.Files.canKeep && [BC.h('div', { class: 'popover-sep' }), BC.menuItem('Choose a different books folder', () => connect('choose', true))],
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

  return { openBook, closeBook, removeBook, bookData, pickCover, restoreCover, exportData, importDataFor, clearData };
})();

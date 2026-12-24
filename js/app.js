'use strict';

BC.App = (function () {
  const $ = id => document.getElementById(id);
  let readerOpen = false;
  let libScroll = 0;
  let editing = false;
  let selecting = false;
  let coverFor = null;
  let importFor = null;
  let wanted = null;

  async function start() {
    document.querySelectorAll('[data-icon]').forEach(b => b.insertAdjacentHTML('afterbegin', BC.icon(b.dataset.icon)));
    BC.Library.init();
    BC.Reader.init();

    $('connect-version').textContent = $('lib-version').textContent = 'v' + BC.VERSION;
    $('btn-refresh').onclick = () => BC.Server.on() ? refreshServer() : connect(BC.Files.canKeep ? 'ready' : 'choose', true);
    $('btn-connect').onclick = () => connect(connectMode, false);
    $('btn-connect-other').onclick = () => connect('choose', false);
    $('btn-connect-server').onclick = () => showServerForm();
    $('btn-server-cancel').onclick = () => BC.Server.on() ? showLibrary() : useFolder();
    $('server-form').onsubmit = e => { e.preventDefault(); connectServer($('server-address').value); };
    $('btn-edit').onclick = () => {
      editing = BC.Library.setEditing(!editing);
      $('btn-edit').textContent = editing ? 'Done' : 'Edit';
    };
    $('btn-select').onclick = () => {
      selecting = BC.Library.setSelecting(!selecting);
      $('btn-select').textContent = selecting ? 'Done' : 'Select';
    };
    $('btn-select-all').onclick = () => BC.Library.toggleAll();
    $('btn-view').onclick = () => BC.Library.openViewMenu($('btn-view'));
    $('btn-menu').onclick = () => openMainMenu();
    $('cover-input').onchange = e => { if (e.target.files[0]) setCover(coverFor, e.target.files[0]); e.target.value = ''; };
    $('data-input').onchange = e => { if (e.target.files[0]) importData(e.target.files[0], importFor); e.target.value = ''; };

    window.addEventListener('popstate', () => { if (readerOpen) closeBook(true); });

    if (!('DecompressionStream' in window)) BC.toastError('This browser is too old to open EPUB files (needs iOS 16.4 or later)', 8000);

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('Offline cache unavailable', err));
    }

    try { if (await BC.Server.load()) { await openServer(); return; } }
    catch (err) { console.error(err); }
    let st = { state: 'choose' };
    try { st = await BC.Files.status(); }
    catch (err) { console.error(err); BC.toastError('Could not open storage: ' + err.message, 8000); }
    if (st.state === 'ready') await connect('ready', false);
    else showConnect(st);
  }

  async function openBook(id) {
    if (readerOpen) return;
    BC.menu.close();
    wanted = id;
    if (!await onDevice(id)) {
      if (!await download(id) || wanted !== id || readerOpen || $('library').hidden) return;
    }
    const rec = await BC.DB.get('books', id);
    if (!rec) return;
    libScroll = window.scrollY;
    readerOpen = true;
    try {
      await BC.Reader.open(rec);
    } catch (err) {
      console.error(err);
      readerOpen = false;
      BC.toastError('Could not open this book: ' + err.message, 5000);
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

  async function removeBooks(ids) {
    if (!confirm('Remove ' + count(ids.length) + ' from your bookcase?\n\nThis deletes the copies stored in the app and their reading data. To keep them, put the books in your collection folder and tap Refresh first.')) return;
    for (const id of ids) await BC.DB.removeBook(id);
    await BC.Library.reload();
    BC.toast('Removed ' + count(ids.length));
  }

  function count(n, kind) { return n + (kind ? ' ' + kind : '') + (n === 1 ? ' book' : ' books'); }

  // A book's bytes: from the collection folder, or from the copy stored on this device.
  async function bookData(rec) {
    const f = BC.Files.file(rec);
    if (f && !f.remote) return f.arrayBuffer();
    const stored = await BC.DB.get('files', rec.id);
    if (stored) return stored.buf;
    throw new Error(BC.Server.on() ? 'It has not been downloaded' : 'It is not in your collection folder');
  }

  // Downloads from the media server.

  const downloads = new Map();
  let outOfSpace = false;

  async function onDevice(id) { return !BC.Server.on() || BC.DB.has('files', id); }

  // Resolves to true once the book is on this device.
  function download(id) {
    if (!downloads.has(id)) {
      downloads.set(id, fetchBook(id).then(() => true, err => {
        console.error(err);
        outOfSpace = err.name === 'QuotaExceededError';
        BC.toastError((outOfSpace ? 'This device is out of space for books' : err.message) + '.', 5000);
        return false;
      }).finally(() => downloads.delete(id)));
    }
    return downloads.get(id);
  }

  // Downloads one book after another, stopping when the server is gone or the device is full.
  async function downloadMany(ids) {
    let done = 0;
    outOfSpace = false;
    for (const id of ids) {
      if (await download(id)) done++;
      else if (outOfSpace || !BC.Server.isReachable()) return;
    }
    if (done === ids.length) BC.toast('Downloaded ' + count(done));
    else BC.toastError('Downloaded ' + done + ' of ' + count(ids.length) + '.', 5000);
  }

  async function fetchBook(id) {
    if (!BC.Server.isReachable()) { BC.toast('Connecting to your media server...', 60000); await syncServer(); }
    const rec = await BC.DB.get('books', id);
    const f = rec && BC.Files.file(rec);
    if (!f || !f.remote) throw new Error('This book is not on your media server');
    let shown = -1;
    const buf = await f.arrayBuffer(part => {
      const pct = Math.floor(part * 100);
      if (pct !== shown) { shown = pct; BC.toast('Downloading "' + rec.title + '" ' + pct + '%', 60000); }
    });
    new BC.Zip(new Uint8Array(buf));
    await BC.DB.put('files', { id, buf });
    await setSaved(id, { size: f.size, modified: f.lastModified });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    BC.toast('Downloaded "' + rec.title + '"');
  }

  async function setSaved(id, saved) {
    const rec = await BC.DB.get('books', id);
    if (rec) await BC.DB.put('books', Object.assign(rec, { saved }));
    if (!readerOpen) await BC.Library.reload();
  }

  async function removeDownload(id) {
    const rec = await BC.DB.get('books', id);
    if (!rec) return;
    if (rec.missing && !confirm('"' + rec.title + '" is no longer on your media server.\n\nRemove the only copy on this device?')) return;
    await BC.DB.del('files', id);
    await setSaved(id, null);
    BC.toast('Removed the download of "' + rec.title + '"');
  }

  // Removes the downloads of the given books, or of every book, asking separately about books that are no longer on the media server.
  async function removeDownloads(ids) {
    const saved = (await BC.DB.all('books')).filter(b => b.saved && (!ids || ids.includes(b.id)));
    if (!saved.length) { BC.toast('No downloaded books on this device'); return; }
    const onServer = saved.filter(b => !b.missing);
    const onlyHere = saved.filter(b => b.missing);
    if (onServer.length && !confirm('Remove ' + count(onServer.length, 'downloaded') + ' from this device?\n\nThe shelf and your reading data stay, and you can download the books again.')) return;
    const remove = onServer.slice();
    if (onlyHere.length && confirm(count(onlyHere.length, 'downloaded') + (onlyHere.length === 1 ? ' is' : ' are') + ' no longer on your media server:\n\n' + onlyHere.map(b => b.title).join('\n') + '\n\nRemove the only copy on this device too?')) remove.push(...onlyHere);
    if (!remove.length) return;
    for (const { id } of remove) {
      await BC.DB.del('files', id);
      const rec = await BC.DB.get('books', id);
      if (rec) await BC.DB.put('books', Object.assign(rec, { saved: null }));
    }
    await BC.Library.reload();
    BC.toast('Removed ' + count(remove.length, 'downloaded'));
  }

  // Connecting the media server.

  let syncing = null;

  // Brings the shelf in line with the media server; resolves to the number of books new or changed.
  function syncServer(onProgress) {
    if (!syncing) {
      syncing = (async () => {
        const changed = await BC.Scan.sync(await BC.Files.connectServer(), onProgress);
        changed.forEach(id => BC.Library.forget(id));
        return changed.length;
      })().finally(async () => {
        syncing = null;
        $('empty-folder').textContent = 'your media server';
        if (!readerOpen) await BC.Library.reload();
      });
    }
    return syncing;
  }

  function showLibrary() {
    $('connect').hidden = true;
    $('library').hidden = false;
    return BC.Library.reload();
  }

  // Opens the shelf from what is on this device, then checks the media server.
  async function openServer() {
    if (!(await BC.DB.all('books')).some(b => !b.missing || b.saved)) { await connectServer(BC.Server.address()); return; }
    await showLibrary();
    syncServer().then(n => { if (n) BC.toast(updated(n), 2400); }, err => console.warn(err));
  }

  async function connectServer(address) {
    if ($('connect').hidden) showServerForm();
    const busy = (msg, isError) => {
      $('connect-busy').hidden = false;
      $('connect-busy').textContent = msg;
      $('connect-busy').classList.toggle('error', !!isError);
    };
    $('btn-connect-server').hidden = $('btn-connect').hidden = $('btn-connect-other').hidden = $('server-form').hidden = true;
    busy('Connecting...');
    const before = BC.Server.address();
    try {
      await BC.Server.use(address);
      await syncServer((i, n) => busy('Reading book ' + i + ' of ' + n + '...'));
    } catch (err) {
      console.error(err);
      if (before) await BC.Server.use(before); else await BC.Server.forget();
      showServerForm(address);
      busy(err.message + '.', true);
      return;
    }
    await showLibrary();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  async function refreshServer() {
    BC.toast('Checking your media server...', 60000);
    try {
      const n = await syncServer((i, all) => BC.toast('Reading book ' + i + ' of ' + all + '...', 60000));
      BC.toast(updated(n), 2400);
    } catch (err) {
      console.error(err);
      BC.toastError(err.message + '.', 5000);
    }
  }

  function updated(n) { return n ? n + (n === 1 ? ' book' : ' books') + ' new or updated' : 'Collection is up to date'; }

  function showServerForm(address) {
    showConnect({ state: 'choose' });
    $('btn-connect').hidden = $('btn-connect-other').hidden = $('btn-connect-server').hidden = true;
    $('connect-text').textContent = 'Type the address of your media server. This device remembers it. Books stay on the server until you download them.';
    $('server-form').hidden = false;
    $('server-address').value = address || BC.Server.address();
    $('btn-server-cancel').textContent = BC.Server.on() ? 'Back' : 'Use a books folder instead';
  }

  async function useFolder() {
    await BC.Server.forget();
    showConnect(await BC.Files.status());
  }

  // Connecting the collection.

  let connectMode = 'choose';

  function showConnect(st) {
    connectMode = st.state;
    $('library').hidden = true;
    $('connect').hidden = false;
    $('connect-busy').hidden = true;
    $('btn-connect').hidden = $('btn-connect-server').hidden = false;
    $('server-form').hidden = true;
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
      $('connect-busy').classList.remove('error');
      $('btn-connect').hidden = true;
      $('btn-connect-other').hidden = $('btn-connect-server').hidden = true;
    };
    try {
      entries = await BC.Files.connect(mode, () => { if (!refreshing) busy('Reading your collection...'); else BC.toast('Reading your collection...', 60000); });
    } catch (err) {
      console.error(err);
      BC.toastError('Could not open that folder: ' + err.message, 6000);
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
      BC.toastError('Could not read the collection: ' + err.message, 8000);
    }
    changed.forEach(id => BC.Library.forget(id));
    $('connect').hidden = true;
    $('library').hidden = false;
    await BC.Library.reload();
    $('empty-folder').textContent = BC.Files.rootName() ? '"' + BC.Files.rootName() + '"' : 'this folder';
    if (refreshing) BC.toast(updated(changed.length), 2400);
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
      BC.toastError('Could not use that image: ' + err.message);
      return;
    }
    coverUpdated(id, true);
    BC.toast('Cover changed');
  }

  async function restoreCover(id) {
    try { await originalCover(id); }
    catch (err) { BC.toastError('Could not read the cover: ' + err.message); return; }
    BC.toast('Original cover restored');
  }

  async function restoreCovers(ids) {
    let done = 0;
    for (const id of ids) {
      try { await originalCover(id); done++; }
      catch (err) { console.error(err); }
    }
    if (done === ids.length) BC.toast('Original covers restored for ' + count(done));
    else BC.toastError('Original covers restored for ' + done + ' of ' + count(ids.length) + '.', 5000);
  }

  async function originalCover(id) {
    const rec = await BC.DB.get('books', id);
    if (!rec) return;
    const f = BC.Files.file(rec);
    const zip = f && f.remote && !rec.saved ? await BC.Zip.openFile(f) : new BC.Zip(new Uint8Array(await bookData(rec)));
    const cover = await BC.Scan.restoreCover(rec, zip);
    if (cover) await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type });
    else await BC.DB.del('covers', id);
    coverUpdated(id, false);
  }

  function coverUpdated(id, custom) {
    BC.Library.forget(id);
    BC.Reader.coverChanged(id, custom);
    if (!readerOpen) BC.Library.reload();
  }

  // Reading data export and import, for moving progress between devices by hand.

  const S = BC.settings;
  // Settings that travel with the data of the whole collection.
  const SHARED = ['libView', 'libSize', 'libText', 'scale', 'font', 'align', 'spread', 'flow', 'bg', 'comicSpread'];

  // Exports the reading data of one book, a list of books, or everything.
  async function exportData(only) {
    let books = (await BC.DB.all('books')).sort((a, b) => a.order - b.order);
    if (only) books = books.filter(b => [].concat(only).includes(b.id));
    const states = new Map((await BC.DB.all('state')).map(s => [s.id, s]));
    const data = {
      app: 'bookcase', version: 1, exported: new Date().toISOString(),
      settings: only ? undefined : Object.fromEntries(SHARED.map(k => [k, S[k]])),
      books: books.map(b => ({
        id: b.id, title: b.title, author: b.author, theme: b.theme, rtl: b.rtl, order: b.order, place: b.place, state: states.get(b.id) || null
      }))
    };
    const name = Array.isArray(only) ? books.length + '-books' : only && books[0]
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

  function importDataFor(only) {
    importFor = only || null;
    $('data-input').click();
  }

  // Merges a file of reading data; with one id or a list of ids, only those books are touched.
  async function importData(file, only) {
    const onlyId = Array.isArray(only) ? null : only;
    importFor = null;
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { BC.toastError('That file is not Bookcase reading data'); return; }
    if (!data || data.app !== 'bookcase' || !Array.isArray(data.books)) { BC.toastError('That file is not Bookcase reading data'); return; }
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
      if (!entry) { BC.toastError('No reading data for "' + local.title + '" in that file'); return; }
      await mergeEntry(local, entry);
      await BC.Library.reload();
      BC.toast('Reading data merged for "' + local.title + '"');
      return;
    }

    let matched = 0;
    const entries = new Map();
    for (const local of await BC.DB.all('books')) {
      if (only && !only.includes(local.id)) continue;
      const entry = findEntry(local);
      if (!entry) continue;
      matched++;
      entries.set(local.id, entry);
      await mergeEntry(local, entry);
    }
    if (matched && !only) await applyLayout(entries, data);
    await BC.Library.reload();
    BC.toast('Reading data merged for ' + matched + ' of ' + (only || data.books).length + ' books');
  }

  // Takes the settings from the file and puts the books where it has them, in its order; books the file does not know follow after.
  async function applyLayout(entries, data) {
    const books = await BC.DB.all('books');
    const inFile = data.books.some(e => e.place);
    const theirs = data.settings || {};
    const news = SHARED.filter(k => typeof theirs[k] === typeof S.defaults[k] && theirs[k] !== S[k]);
    const own = books.some(x => x.place) || news.some(k => S[k] !== S.defaults[k]);
    if (own && !confirm('Use the shelf layout and settings from this file?\n\nThey replace the ones on this device.')) return;
    news.forEach(k => { S[k] = theirs[k]; });
    S.save();
    const rank = x => { const e = entries.get(x.id); return e && typeof e.order === 'number' ? e.order : Infinity; };
    books.sort((a, b) => { const x = rank(a), y = rank(b); return x === y ? a.order - b.order : x - y; });
    books.forEach((x, i) => {
      const e = entries.get(x.id);
      x.order = i;
      if (e && inFile) { if (e.place) x.place = e.place; else delete x.place; }
    });
    await BC.DB.putMany('books', books);
  }

  // Newest position wins; bookmarks from both sides are kept.
  async function mergeEntry(local, entry) {
    const theme = entry.theme || local.theme;
    const rtl = typeof entry.rtl === 'boolean' ? entry.rtl : local.rtl;
    if (theme !== local.theme || rtl !== local.rtl) {
      local.theme = theme;
      if (rtl !== undefined) local.rtl = rtl;
      await BC.DB.put('books', local);
    }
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

  async function clearMany(ids) {
    if (!confirm('Clear bookmarks and reading position for ' + count(ids.length) + '?')) return;
    for (const id of ids) await BC.DB.del('state', id);
    await BC.Library.reload();
    BC.toast('Reading data cleared for ' + count(ids.length));
  }

  function openMainMenu() {
    const info = BC.h('div', { class: 'popover-info', text: 'Bookcase ' + BC.VERSION + '.' });
    const el = BC.menu.open([
      BC.menuItem('Export all reading data', () => exportData()),
      BC.menuItem('Import all reading data', () => importDataFor(null)),
      BC.h('div', { class: 'popover-sep' }),
      BC.Server.on()
        ? [BC.menuItem('Remove all downloads', () => removeDownloads()), BC.menuItem('Change media server', () => showServerForm()), BC.menuItem('Use a books folder instead', () => useFolder())]
        : [BC.Files.canKeep && BC.menuItem('Choose a different books folder', () => connect('choose', true)), BC.menuItem('Use a media server', () => showServerForm())],
      info
    ], $('btn-menu'));
    if (!el) return;
    const lines = [info.textContent];
    if (BC.Server.on()) lines.push('Media server: ' + BC.Server.host() + (BC.Server.isReachable() ? '.' : ' (not reachable).'));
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

  return {
    openBook, closeBook, removeBook, removeBooks, bookData, download, downloadMany, removeDownload, removeDownloads,
    pickCover, restoreCover, restoreCovers, exportData, importDataFor, clearData, clearMany
  };
})();

'use strict';

// Turns the collection into books: every EPUB and CBZ file is one book. Unchanged files are not read again.
BC.Scan = (function () {
  function dirOf(path) { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i); }
  function stemOf(path) { return path.replace(/\.[^./]+$/, '').toLowerCase(); }

  // The image beside a book with the same name, such as "My Comic.jpg" next to "My Comic.cbz".
  function sideImages(entries) {
    const m = new Map();
    for (const e of entries) if (BC.isImage(e.path) && !m.has(stemOf(e.path))) m.set(stemOf(e.path), e);
    return m;
  }

  function signature(e, img) {
    const part = x => x.path + ':' + x.file.size + ':' + (x.file.lastModified || 0);
    return BC.hash(part(e) + '|' + (img ? part(img) : ''));
  }

  // Reads a book's details and cover location from its file.
  async function describe(file, name) {
    const zip = await BC.Zip.openFile(file);
    const extra = {};
    let m, coverPath;
    if (!zip.has('META-INF/container.xml')) {
      const c = await BC.Comic.fromCbz(zip, name);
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
    return { zip, m, coverPath, extra, id: 'b' + BC.hash([m.identifier, m.title, m.author].join('|')) + '-' + file.size.toString(36) };
  }

  // The cover for a book: the image beside it, else its own cover; null when it has neither.
  async function coverFor(img, zip, coverPath) {
    try {
      if (img) return await BC.shrinkImage(img.file.remote ? await img.file.blob() : img.file);
      if (coverPath) return await BC.shrinkImage(await zip.blob(coverPath, BC.mime(coverPath)));
    } catch (e) { if (e.offline) throw e; /* otherwise an unreadable image */ }
    return null;
  }

  // The size and date of the copy on this device, or null; a copy stays when the file on the media server changes.
  async function keptCopy(ex, id, file) {
    if (!file.remote || !ex || !await BC.DB.has('files', id)) return null;
    return ex.saved || { size: file.size, modified: file.lastModified };
  }

  // Brings the stored books in line with the collection; returns the IDs of books that are new or changed.
  async function sync(entries, onProgress) {
    const images = sideImages(entries);
    const books = entries.filter(e => BC.isBook(e.path)).sort((a, b) => a.path.localeCompare(b.path));
    const all = await BC.DB.all('books');
    const byId = new Map(all.map(r => [r.id, r]));
    const byPath = new Map(all.filter(r => r.path).map(r => [r.path.toLowerCase(), r]));
    let order = all.reduce((mx, r) => Math.max(mx, r.order || 0), -1) + 1;
    const seen = new Set();
    const todo = [];
    for (const e of books) {
      const img = images.get(stemOf(e.path)) || null;
      const ex = byPath.get(e.path.toLowerCase());
      if (ex && ex.sig === signature(e, img) && !seen.has(ex.id)) {
        seen.add(ex.id);
        if (ex.missing) await setMissing(ex.id, false);
      } else todo.push({ e, img });
    }
    const changed = [];
    for (let i = 0; i < todo.length; i++) {
      const { e, img } = todo[i];
      onProgress && onProgress(i + 1, todo.length);
      let d;
      const atPath = byPath.get(e.path.toLowerCase());
      try { d = await describe(e.file, e.path.split('/').pop()); }
      catch (err) { if (err.offline) throw err; console.error(e.path, err); continue; }
      // A changed file keeps the book it had at that path; a book added before keeps its reading data by its ID.
      let id = atPath && !seen.has(atPath.id) ? atPath.id : d.id;
      if (seen.has(id)) id = d.id + '-' + BC.hash(e.path.toLowerCase());
      seen.add(id);
      const old = await BC.DB.get('covers', id);
      const cover = old && old.custom ? null : await coverFor(img, d.zip, d.coverPath);
      const ex = byId.has(id) ? await BC.DB.get('books', id) : null;
      const saved = await keptCopy(ex, id, e.file);
      const rec = Object.assign({ theme: d.extra.kind === 'comic' ? 'plain' : BC.Themes.guess(d.m), order: order++, addedAt: Date.now() }, ex || {}, {
        id, title: d.m.title, author: d.m.author, subjects: d.m.subjects, language: d.m.language,
        size: e.file.size, path: e.path, image: img ? img.path : null, sig: signature(e, img), missing: false, saved, modified: e.file.lastModified
      }, d.extra);
      if (ex && ex.rtl !== undefined) rec.rtl = ex.rtl;
      if (!d.extra.kind) { delete rec.kind; delete rec.format; delete rec.pageCount; }
      await BC.DB.put('books', rec);
      if (!saved) await BC.DB.del('files', id);
      if (!(old && old.custom)) {
        if (cover) await BC.DB.put('covers', { id, buf: cover.buf, type: cover.type });
        else if (old) await BC.DB.del('covers', id);
      }
      changed.push(id);
    }
    for (const r of all) {
      if (r.path && !seen.has(r.id) && !r.missing) await setMissing(r.id, true);
    }
    return changed;
  }

  async function setMissing(id, missing) {
    const rec = await BC.DB.get('books', id);
    if (rec) await BC.DB.put('books', Object.assign(rec, { missing }));
  }

  // The book's default cover, read again from the collection.
  async function restoreCover(rec, zip) {
    const img = rec.image && BC.Files.get(rec.image);
    let coverPath = null;
    if (!img) coverPath = rec.kind === 'comic' ? (await BC.Comic.open(zip, rec)).coverPath : (await BC.Epub.parse(zip)).coverPath;
    return coverFor(img ? { file: img } : null, zip, coverPath);
  }

  return { sync, restoreCover };
})();

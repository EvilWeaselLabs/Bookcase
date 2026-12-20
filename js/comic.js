'use strict';

// Comics: CBZ archives of page images, and EPUBs whose pages are full-page pictures.
BC.Comic = (function () {
  const IMG = /\.(jpe?g|png|gif|webp|avif)$/i;
  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  function xmlText(doc, name) {
    const el = doc.getElementsByTagName(name)[0];
    return el ? el.textContent.trim() : '';
  }

  function titleFromFile(name) {
    return name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled';
  }

  // Page images in name order, skipping hidden files and macOS archive folders.
  function cbzPages(zip) {
    return Array.from(zip.entries.keys())
      .filter(p => IMG.test(p) && !/(^|\/)(__MACOSX|\.)/.test(p))
      .sort(byName);
  }

  async function fromCbz(zip, fileName) {
    const pages = cbzPages(zip);
    if (!pages.length) throw new Error('No page images found in this CBZ');
    const meta = { title: titleFromFile(fileName || ''), author: '', identifier: '', language: '', subjects: [] };
    let rtl = false;
    const infoPath = Array.from(zip.entries.keys()).find(p => /(^|\/)comicinfo\.xml$/i.test(p));
    if (infoPath) {
      try {
        const doc = new DOMParser().parseFromString(await zip.text(infoPath), 'application/xml');
        const series = xmlText(doc, 'Series');
        const num = xmlText(doc, 'Number');
        const title = xmlText(doc, 'Title');
        if (series) meta.title = series + (num ? ' ' + num : '') + (title && title !== series ? ': ' + title : '');
        else if (title) meta.title = title;
        meta.author = [xmlText(doc, 'Writer'), xmlText(doc, 'Penciller')].filter(Boolean)
          .filter((v, i, a) => a.indexOf(v) === i).join(', ');
        meta.language = xmlText(doc, 'LanguageISO');
        meta.subjects = xmlText(doc, 'Genre').split(',').map(s => s.trim()).filter(Boolean);
        rtl = /righttoleft/i.test(xmlText(doc, 'Manga'));
      } catch (e) { /* metadata is optional */ }
    }
    return { meta, pages, rtl, coverPath: pages[0] };
  }

  // The picture a page shows, if the page is a picture with little or no text.
  async function pageImage(zip, path) {
    const doc = new DOMParser().parseFromString(await zip.text(path), /\.html?$/i.test(path) ? 'text/html' : 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) return null;
    const body = doc.body || doc.documentElement;
    if ((body.textContent || '').replace(/\s+/g, '').length > 40) return null;
    const img = doc.querySelector('img[src]');
    let href = img && img.getAttribute('src');
    if (!href) {
      const svgImg = Array.from(doc.getElementsByTagNameNS('*', 'image'))[0];
      href = svgImg && (svgImg.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || svgImg.getAttribute('href'));
    }
    if (!href) return null;
    const p = BC.Epub.resolve(path, href).path;
    return zip.has(p) ? p : null;
  }

  // Returns the page pictures when an EPUB is a comic, or null for an ordinary book.
  async function fromEpub(zip, epub) {
    if (epub.spine.length < 3) return null;
    const pages = [];
    for (const s of epub.spine) {
      let img = null;
      try { img = await pageImage(zip, s.path); } catch (e) { img = null; }
      if (img) pages.push(img);
    }
    const share = pages.length / epub.spine.length;
    if (share < (epub.layout === 'pre-paginated' ? 0.7 : 0.9)) return null;
    return { pages, rtl: epub.rtl };
  }

  // Pages and default direction for a stored comic.
  async function open(zip, rec) {
    if (rec.format === 'cbz') return fromCbz(zip, '');
    const epub = await BC.Epub.parse(zip);
    const c = await fromEpub(zip, epub);
    if (!c) throw new Error('This comic has no picture pages');
    return Object.assign(c, { coverPath: epub.coverPath || c.pages[0] });
  }

  return { fromCbz, fromEpub, open };
})();

'use strict';

// Reads an EPUB's package: metadata, reading order (spine), contents and cover.
BC.Epub = (function () {
  function dirOf(path) {
    const i = path.lastIndexOf('/');
    return i < 0 ? '' : path.slice(0, i + 1);
  }

  // Resolves href against the file at base; returns {path, frag}. An empty path means "same file".
  function resolve(base, href) {
    let frag = '';
    const hashAt = href.indexOf('#');
    if (hashAt >= 0) { frag = href.slice(hashAt + 1); href = href.slice(0, hashAt); }
    if (!href) return { path: '', frag };
    try { href = decodeURIComponent(href); } catch (e) { /* keep raw */ }
    const parts = (href.startsWith('/') ? href.slice(1) : dirOf(base) + href).split('/');
    const out = [];
    for (const p of parts) {
      if (p === '..') out.pop();
      else if (p !== '.' && p !== '') out.push(p);
    }
    return { path: out.join('/'), frag };
  }

  function parseXml(text) {
    let doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
    return doc;
  }

  function all(root, name) { return Array.from(root.getElementsByTagNameNS('*', name)); }
  function firstText(root, name) { const el = all(root, name)[0]; return el ? el.textContent.trim() : ''; }
  function kids(el, name) { return Array.from(el.children).filter(c => c.localName === name); }

  function parseNav(doc, navPath) {
    const navs = all(doc, 'nav');
    const nav = navs.find(n => /\btoc\b/.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')) || navs[0];
    if (!nav) return [];
    const out = [];
    const walk = (ol, depth) => {
      for (const li of kids(ol, 'li')) {
        const a = kids(li, 'a')[0] || kids(li, 'span')[0];
        if (a && a.getAttribute('href')) {
          out.push(Object.assign({ label: a.textContent.replace(/\s+/g, ' ').trim(), depth }, resolve(navPath, a.getAttribute('href'))));
        }
        for (const sub of kids(li, 'ol')) walk(sub, depth + 1);
      }
    };
    for (const ol of kids(nav, 'ol')) walk(ol, 0);
    return out;
  }

  function parseNcx(doc, ncxPath) {
    const out = [];
    const walk = (parent, depth) => {
      for (const np of kids(parent, 'navPoint')) {
        const content = kids(np, 'content')[0];
        const label = kids(np, 'navLabel')[0];
        if (content) {
          out.push(Object.assign({ label: label ? label.textContent.replace(/\s+/g, ' ').trim() : '', depth }, resolve(ncxPath, content.getAttribute('src') || '')));
        }
        walk(np, depth + 1);
      }
    };
    const map = all(doc, 'navMap')[0];
    if (map) walk(map, 0);
    return out;
  }

  async function parse(zip) {
    const container = parseXml(await zip.text('META-INF/container.xml'));
    const rootfile = all(container, 'rootfile')[0];
    const opfPath = rootfile && rootfile.getAttribute('full-path');
    if (!opfPath || !zip.has(opfPath)) throw new Error('EPUB has no package file');
    const opf = parseXml(await zip.text(opfPath));

    const manifest = new Map();
    for (const item of all(opf, 'item')) {
      const href = item.getAttribute('href') || '';
      manifest.set(item.getAttribute('id'), {
        id: item.getAttribute('id'),
        path: resolve(opfPath, href).path,
        type: item.getAttribute('media-type') || '',
        props: (item.getAttribute('properties') || '').split(/\s+/)
      });
    }
    const items = Array.from(manifest.values());

    const md = all(opf, 'metadata')[0] || opf;
    const meta = {
      title: firstText(md, 'title') || 'Untitled',
      author: all(md, 'creator').map(e => e.textContent.trim()).filter(Boolean).join(', '),
      identifier: firstText(md, 'identifier'),
      language: firstText(md, 'language'),
      subjects: all(md, 'subject').map(e => e.textContent.trim()).filter(Boolean)
    };

    let coverItem = items.find(i => i.props.includes('cover-image'));
    if (!coverItem) {
      const m = all(md, 'meta').find(e => e.getAttribute('name') === 'cover');
      if (m) coverItem = manifest.get(m.getAttribute('content'));
    }
    if (!coverItem) coverItem = items.find(i => /^image\//.test(i.type) && /cover/i.test(i.id + ' ' + i.path));
    const coverPath = coverItem && /^image\//.test(coverItem.type || BC.mime(coverItem.path)) && zip.has(coverItem.path) ? coverItem.path : null;

    const spineEl = all(opf, 'spine')[0];
    const spine = (spineEl ? all(spineEl, 'itemref') : [])
      .map(ref => manifest.get(ref.getAttribute('idref')))
      .filter(i => i && !/^image\//.test(i.type) && zip.has(i.path))
      .map(i => ({ path: i.path, size: Math.max(1, zip.size(i.path)) }));
    if (!spine.length) throw new Error('EPUB has no readable chapters');

    let toc = [];
    const navItem = items.find(i => i.props.includes('nav'));
    if (navItem && zip.has(navItem.path)) {
      try { toc = parseNav(parseXml(await zip.text(navItem.path)), navItem.path); } catch (e) { toc = []; }
    }
    if (!toc.length) {
      const ncx = manifest.get(spineEl && spineEl.getAttribute('toc')) || items.find(i => i.type === 'application/x-dtbncx+xml');
      if (ncx && zip.has(ncx.path)) {
        try { toc = parseNcx(parseXml(await zip.text(ncx.path)), ncx.path); } catch (e) { toc = []; }
      }
    }
    toc = toc.filter(t => t.label);

    const layoutMeta = all(md, 'meta').find(e => e.getAttribute('property') === 'rendition:layout');
    const layout = layoutMeta ? layoutMeta.textContent.trim() : 'reflowable';
    const rtl = !!spineEl && spineEl.getAttribute('page-progression-direction') === 'rtl';

    return { meta, spine, toc, coverPath, opfPath, layout, rtl };
  }

  return { parse, resolve, dirOf };
})();

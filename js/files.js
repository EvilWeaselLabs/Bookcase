'use strict';

// The collection is one folder of books, read in place and never copied.
// Chrome and Edge keep the folder between launches; other browsers have it chosen again at each launch.
BC.Files = (function () {
  const iOS = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // iOS version from the user agent; null for iPads that report a Mac.
  const iosVersion = (m => m ? +m[1] + +m[2] / 100 : null)(/(?:iPhone|iPad|iPod).*? OS (\d+)_(\d+)/.exec(navigator.userAgent));
  const canKeep = 'showDirectoryPicker' in window;
  // iOS Safari picks folders from 18.4.
  const canFolder = canKeep || ('webkitdirectory' in document.createElement('input') && (!iOS || iosVersion == null || iosVersion >= 18.04));
  const ROOT = 'collection';

  let byPath = new Map();
  let byName = new Map();
  let rootName = '';
  let connected = false;

  function wanted(name) { return BC.isBook(name) || BC.isImage(name); }

  async function walk(dir, prefix, out, depth) {
    for await (const [name, h] of dir.entries()) {
      if (name.startsWith('.')) continue;
      if (h.kind === 'directory') { if (depth < 8) await walk(h, prefix + name + '/', out, depth + 1); }
      else if (wanted(name)) out.push({ path: prefix + name, file: await h.getFile() });
    }
    return out;
  }

  function inputPick() {
    return new Promise(resolve => {
      const input = BC.h('input', { type: 'file', multiple: true });
      input.webkitdirectory = true;
      input.style.display = 'none';
      document.body.append(input);
      let done = false;
      const finish = v => { if (!done) { done = true; input.remove(); resolve(v); } };
      input.addEventListener('change', () => finish(Array.from(input.files)));
      input.addEventListener('cancel', () => finish(null));
      input.click();
    });
  }

  async function storedRoot() {
    const l = await BC.DB.get('links', ROOT);
    return l && l.dir ? l.dir : null;
  }

  // 'ready': the kept folder opens without asking; 'allow': it needs a tap to allow; 'choose': a folder must be chosen.
  async function status() {
    const dir = canKeep ? await storedRoot() : null;
    if (!dir) return { state: 'choose' };
    const p = await dir.queryPermission({ mode: 'read' });
    return { state: p === 'granted' ? 'ready' : 'allow', name: dir.name };
  }

  // Reads the collection folder; mode is 'ready', 'allow' or 'choose'. Returns its entries, or null when cancelled.
  async function connect(mode, onRead) {
    let entries;
    if (canKeep) {
      let dir = mode === 'choose' ? null : await storedRoot();
      if (dir && mode === 'allow' && (await dir.requestPermission({ mode: 'read' })) !== 'granted') return null;
      if (!dir) {
        try { dir = await window.showDirectoryPicker({ id: 'collection', mode: 'read' }); }
        catch (e) { if (e.name === 'AbortError') return null; throw e; }
        await BC.DB.put('links', { id: ROOT, dir });
      }
      onRead && onRead();
      rootName = dir.name;
      entries = await walk(dir, '', [], 0);
    } else {
      const files = await inputPick();
      if (!files || !files.length) return null;
      onRead && onRead();
      rootName = (files[0].webkitRelativePath || '').split('/')[0];
      entries = files
        .map(f => ({ path: (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name, file: f }))
        .filter(e => !e.path.split('/').some(p => p.startsWith('.')) && wanted(e.path));
    }
    return index(entries);
  }

  // Reads the list of files from the media server instead of a folder.
  async function connectServer() {
    const entries = (await BC.Server.list()).filter(e => wanted(e.path));
    rootName = '';
    return index(entries);
  }

  function index(entries) {
    byPath = new Map();
    byName = new Map();
    for (const e of entries) {
      byPath.set(e.path.toLowerCase(), e);
      if (!BC.isBook(e.path)) continue;
      const k = e.path.split('/').pop().toLowerCase();
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(e);
    }
    connected = true;
    return entries;
  }

  // The File for a book, found by its path, then by name and size; null when it is not in the collection.
  function file(rec) {
    if (!rec.path) return null;
    const e = byPath.get(rec.path.toLowerCase());
    if (e) return e.file;
    const list = byName.get(rec.path.split('/').pop().toLowerCase()) || [];
    const m = list.find(x => x.file.size === rec.size);
    return m ? m.file : null;
  }

  // The File at a path in the collection, or null.
  function get(path) { const e = path && byPath.get(path.toLowerCase()); return e ? e.file : null; }

  return { iOS, canKeep, canFolder, status, connect, connectServer, file, get, isConnected: () => connected, rootName: () => rootName };
})();

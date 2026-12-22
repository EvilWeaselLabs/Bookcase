'use strict';

// Minimal read-only ZIP reader using the browser's built-in deflate decoder.
BC.Zip = (function () {
  const utf8 = new TextDecoder('utf-8');

  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Finds the end record of a zip in its last bytes.
  function endRecord(v, n) {
    for (let i = n - 22; i >= Math.max(0, n - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) return i;
    throw new Error('This file is not a valid EPUB (zip)');
  }

  async function expand(e, data) {
    if (e.method === 0) return data;
    if (e.method === 8) return inflateRaw(data);
    throw new Error('Unsupported compression in ' + e.name);
  }

  class Zip {
    // base is where these bytes start in the whole file.
    constructor(bytes, base) {
      this.bytes = bytes;
      this.base = base || 0;
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.entries = new Map();
      this.lower = new Map();
      this.readDirectory();
    }

    readDirectory() {
      const v = this.view;
      const eocd = endRecord(v, this.bytes.length);
      const count = v.getUint16(eocd + 10, true);
      let p = v.getUint32(eocd + 16, true) - this.base;
      for (let k = 0; k < count; k++) {
        if (v.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt EPUB (zip directory)');
        const nameLen = v.getUint16(p + 28, true);
        const extraLen = v.getUint16(p + 30, true);
        const commentLen = v.getUint16(p + 32, true);
        const name = utf8.decode(this.bytes.subarray(p + 46, p + 46 + nameLen));
        if (!name.endsWith('/')) {
          const e = {
            name,
            nameLen,
            method: v.getUint16(p + 10, true),
            compSize: v.getUint32(p + 20, true),
            size: v.getUint32(p + 24, true),
            local: v.getUint32(p + 42, true)
          };
          this.entries.set(name, e);
          this.lower.set(name.toLowerCase(), e);
        }
        p += 46 + nameLen + extraLen + commentLen;
      }
    }

    find(path) { return this.entries.get(path) || this.lower.get(path.toLowerCase()) || null; }
    has(path) { return !!this.find(path); }
    size(path) { const e = this.find(path); return e ? e.size : 0; }

    async bytesOf(path) {
      const e = this.find(path);
      if (!e) throw new Error('Missing file in EPUB: ' + path);
      const v = this.view;
      const start = e.local + 30 + v.getUint16(e.local + 26, true) + v.getUint16(e.local + 28, true);
      return expand(e, this.bytes.subarray(start, start + e.compSize));
    }

    async text(path) { return utf8.decode(await this.bytesOf(path)); }
    async blob(path, type) { return new Blob([await this.bytesOf(path)], { type: type || '' }); }
  }

  // A zip on the media server, read one piece at a time.
  class RemoteZip extends Zip {
    static async open(file) {
      let from = Math.max(0, file.size - 131072);
      let tail = await file.part(from, file.size);
      const v = new DataView(tail.buffer);
      const start = v.getUint32(endRecord(v, tail.length) + 16, true);
      if (start < from) { from = start; tail = await file.part(from, file.size); }
      const zip = new RemoteZip(tail, from);
      zip.file = file;
      return zip;
    }

    async bytesOf(path) {
      const e = this.find(path);
      if (!e) throw new Error('Missing file in EPUB: ' + path);
      const guess = e.local + 30 + e.nameLen + 256 + e.compSize;
      let b = await this.file.part(e.local, Math.min(this.file.size, guess));
      const v = new DataView(b.buffer);
      const start = 30 + v.getUint16(26, true) + v.getUint16(28, true);
      if (start + e.compSize > b.length) b = await this.file.part(e.local, e.local + start + e.compSize);
      return expand(e, b.subarray(start, start + e.compSize));
    }
  }

  // Opens a book file; a large one on the media server is read in pieces instead of downloaded.
  Zip.openFile = async function (file) {
    if (file.remote && file.size > 4 * 1048576) return RemoteZip.open(file);
    return new Zip(new Uint8Array(await file.arrayBuffer()));
  };

  return Zip;
})();

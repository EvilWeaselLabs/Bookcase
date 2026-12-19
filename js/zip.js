'use strict';

// Minimal read-only ZIP reader using the browser's built-in deflate decoder.
BC.Zip = (function () {
  const utf8 = new TextDecoder('utf-8');

  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  class Zip {
    constructor(bytes) {
      this.bytes = bytes;
      this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      this.entries = new Map();
      this.lower = new Map();
      this.readDirectory();
    }

    readDirectory() {
      const v = this.view;
      const n = this.bytes.length;
      let eocd = -1;
      for (let i = n - 22; i >= Math.max(0, n - 65557); i--) {
        if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
      }
      if (eocd < 0) throw new Error('This file is not a valid EPUB (zip)');
      const count = v.getUint16(eocd + 10, true);
      let p = v.getUint32(eocd + 16, true);
      for (let k = 0; k < count; k++) {
        if (v.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt EPUB (zip directory)');
        const nameLen = v.getUint16(p + 28, true);
        const extraLen = v.getUint16(p + 30, true);
        const commentLen = v.getUint16(p + 32, true);
        const name = utf8.decode(this.bytes.subarray(p + 46, p + 46 + nameLen));
        if (!name.endsWith('/')) {
          const e = {
            name,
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
      const data = this.bytes.subarray(start, start + e.compSize);
      if (e.method === 0) return data;
      if (e.method === 8) return inflateRaw(data);
      throw new Error('Unsupported compression in ' + path);
    }

    async text(path) { return utf8.decode(await this.bytesOf(path)); }
    async blob(path, type) { return new Blob([await this.bytesOf(path)], { type: type || '' }); }
  }

  return Zip;
})();

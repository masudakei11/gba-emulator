// memory.js - GBA memory map (v0.1, minimal)
// Regions:
//  0x02000000 EWRAM 256KB / 0x03000000 IWRAM 32KB / 0x04000000 IO (1KB window used)
//  0x05000000 Palette 1KB / 0x06000000 VRAM 96KB / 0x07000000 OAM 1KB
//  0x08000000 ROM (max 32MB) / 0x0E000000 SRAM dummy 64KB
export class Memory {
  constructor() {
    this.ewram = new Uint8Array(256 * 1024);
    this.iwram = new Uint8Array(32 * 1024);
    this.io = new Uint8Array(0x400);
    this.palette = new Uint8Array(1024);
    this.vram = new Uint8Array(96 * 1024);
    this.oam = new Uint8Array(1024);
    this.sram = new Uint8Array(64 * 1024);
    this.rom = new Uint8Array(0);
    // KEYINPUT (0x04000130): active-low, default = all released (all 1s)
    this.write16(0x04000130, 0x03ff);
  }

  loadROM(data) {
    if (data.length > 32 * 1024 * 1024) throw new Error('ROM too large (>32MB)');
    this.rom = data instanceof Uint8Array ? data : new Uint8Array(data);
  }

  reset() {
    for (const a of [this.ewram, this.iwram, this.io, this.palette, this.vram, this.oam, this.sram]) a.fill(0);
    this.write16(0x04000130, 0x03ff);
  }

  // Resolve address -> [array, offset] or null
  _region(addr) {
    switch (addr >>> 24) {
      case 0x02: return [this.ewram, addr & 0x3ffff];
      case 0x03: return [this.iwram, addr & 0x7fff];
      case 0x04: return [this.io, addr & 0x3ff];
      case 0x05: return [this.palette, addr & 0x3ff];
      case 0x06: {
        // VRAM: 96KB, mirror handling simplified (0x06000000-0x06017FFF)
        let off = addr & 0x1ffff;
        if (off >= 0x18000) off -= 0x8000;
        return [this.vram, off];
      }
      case 0x07: return [this.oam, addr & 0x3ff];
      case 0x08: case 0x09: case 0x0a: case 0x0b: case 0x0c: case 0x0d:
        return [this.rom, addr & 0x01ffffff];
      case 0x0e: case 0x0f: return [this.sram, addr & 0xffff];
      default: return null;
    }
  }

  read8(addr) {
    addr >>>= 0;
    const r = this._region(addr);
    if (!r) return 0;
    const [arr, off] = r;
    return off < arr.length ? arr[off] : 0;
  }
  read16(addr) {
    addr >>>= 0;
    // GBA rotates misaligned halfword reads; v0.1: simple aligned read
    return (this.read8(addr) | (this.read8(addr + 1) << 8)) >>> 0;
  }
  read32(addr) {
    addr >>>= 0;
    return (this.read8(addr) | (this.read8(addr + 1) << 8) |
            (this.read8(addr + 2) << 16) | (this.read8(addr + 3) << 24)) >>> 0;
  }
  write8(addr, v) {
    addr >>>= 0;
    if ((addr >>> 24) >= 0x08 && (addr >>> 24) <= 0x0d) return; // ROM: ignore
    const r = this._region(addr);
    if (!r) return;
    const [arr, off] = r;
    // VRAM/Palette/OAM ignore byte writes on real HW in some cases; v0.1 allows them
    if (off < arr.length) arr[off] = v & 0xff;
  }
  write16(addr, v) {
    this.write8(addr, v); this.write8(addr + 1, v >> 8);
  }
  write32(addr, v) {
    this.write16(addr, v); this.write16(addr + 2, v >> 16);
  }

  // ---- IO helpers ----
  get DISPCNT() { return this.read16(0x04000000); }
  get DISPSTAT() { return this.read16(0x04000004); }
  set DISPSTAT(v) { this.write16(0x04000004, v); }
  get VCOUNT() { return this.read16(0x04000006); }
  set VCOUNT(v) { this.write16(0x04000006, v); }
  setKeyInput(maskLow10) { this.write16(0x04000130, maskLow10 & 0x03ff); }
}

// gba.js - system glue: frame execution, VBlank/VCOUNT, keys, rendering
import { Memory } from './memory.js';
import { CPU } from './cpu.js';

export const CYCLES_PER_FRAME = 280896; // 16.78MHz / 59.73Hz approx.
export const CYCLES_PER_LINE = 1232;
export const LINES = 228, VISIBLE_LINES = 160;
export const WIDTH = 240, HEIGHT = 160;

// KEYINPUT bit order (active low when stored)
export const KEY = { A: 0, B: 1, SELECT: 2, START: 3, RIGHT: 4, LEFT: 5, UP: 6, DOWN: 7, R: 8, L: 9 };

export class GBA {
  constructor() {
    this.mem = new Memory();
    this.cpu = new CPU(this.mem);
    this.keys = 0x03ff; // all released
    this.frames = 0;
  }
  loadROM(data) { this.mem.loadROM(data); this.reset(); }
  reset() { this.mem.reset(); this.cpu.reset(); this.keys = 0x03ff; this.mem.setKeyInput(this.keys); this.frames = 0; }

  setKey(bit, pressed) {
    if (pressed) this.keys &= ~(1 << bit); else this.keys |= (1 << bit);
    this.mem.setKeyInput(this.keys);
  }

  // Run one frame, updating VCOUNT / DISPSTAT scanline by scanline.
  runFrame() {
    for (let line = 0; line < LINES; line++) {
      this.mem.VCOUNT = line;
      let stat = this.mem.DISPSTAT & ~0x0007;
      if (line >= VISIBLE_LINES) stat |= 0x0001; // VBlank flag
      if (line === VISIBLE_LINES) stat |= 0x0002; // (approx: HBlank at vblank line)
      this.mem.DISPSTAT = stat;
      // execute ~1 scanline worth of cycles
      const target = this.cpu.cycles + CYCLES_PER_LINE;
      while (this.cpu.cycles < target) {
        const before = this.cpu.cycles;
        this.cpu.step();
        if (this.cpu.cycles === before) this.cpu.cycles++; // safety
        if (this.cpu.halted) break;
      }
      if (this.cpu.halted) break;
    }
    this.mem.DISPSTAT = this.mem.DISPSTAT & ~0x0001;
    this.frames++;
  }

  // Render current VRAM into an ImageData-like {data,width,height} buffer.
  // Mode 3: 240x160 15-bit BGR direct. Mode 4: 8-bit palette, double buffer.
  // TODO(extension): Mode 0/1/2 tile+affine BG, Mode 5, sprites (OAM), windows, blending.
  render(imageData) {
    const mode = this.mem.DISPCNT & 0x7;
    const out = imageData.data;
    if (mode === 3) {
      for (let i = 0; i < WIDTH * HEIGHT; i++) {
        const c = this.mem.read16(0x06000000 + i * 2);
        out[i * 4 + 0] = (c & 0x1f) << 3;
        out[i * 4 + 1] = ((c >> 5) & 0x1f) << 3;
        out[i * 4 + 2] = ((c >> 10) & 0x1f) << 3;
        out[i * 4 + 3] = 255;
      }
    } else if (mode === 4) {
      const page = (this.mem.DISPCNT & 0x10) ? 0x0600a000 : 0x06000000;
      for (let i = 0; i < WIDTH * HEIGHT; i++) {
        const idx = this.mem.read8(page + i);
        const c = this.mem.read16(0x05000000 + idx * 2);
        out[i * 4 + 0] = (c & 0x1f) << 3;
        out[i * 4 + 1] = ((c >> 5) & 0x1f) << 3;
        out[i * 4 + 2] = ((c >> 10) & 0x1f) << 3;
        out[i * 4 + 3] = 255;
      }
    } else {
      // Unimplemented modes: clear to dark gray (extension point)
      for (let i = 0; i < WIDTH * HEIGHT; i++) {
        out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 0x20; out[i * 4 + 3] = 255;
      }
    }
    return mode;
  }
}

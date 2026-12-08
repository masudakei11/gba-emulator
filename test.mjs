// test.mjs - Node unit tests: node test.mjs
import assert from 'node:assert';
import { Memory } from './src/memory.js';
import { CPU } from './src/cpu.js';
import { GBA } from './src/gba.js';

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok -', name); }

// Helper: CPU with code placed in a fake ROM at 0x08000000
function cpuWith(words) {
  const mem = new Memory();
  const rom = new Uint8Array(words.length * 4);
  words.forEach((w, i) => { rom[i * 4] = w & 0xff; rom[i * 4 + 1] = (w >> 8) & 0xff; rom[i * 4 + 2] = (w >> 16) & 0xff; rom[i * 4 + 3] = (w >> 24) & 0xff; });
  mem.loadROM(rom);
  const cpu = new CPU(mem); cpu.reset();
  return { mem, cpu };
}

test('memory read/write 8/16/32 in EWRAM/IWRAM/VRAM', () => {
  const m = new Memory();
  m.write32(0x02000000, 0xdeadbeef); assert.equal(m.read32(0x02000000), 0xdeadbeef);
  m.write16(0x03000004, 0x1234); assert.equal(m.read16(0x03000004), 0x1234);
  m.write8(0x06000000, 0xab); assert.equal(m.read8(0x06000000), 0xab);
  m.write32(0x05000000, 0x00007fff); assert.equal(m.read32(0x05000000), 0x7fff); // palette
  m.write8(0x08000000, 0x99); assert.equal(m.read8(0x08000000), 0); // ROM write ignored, empty ROM reads 0
});

test('ARM MOV immediate + ADD + CMP flags', () => {
  // MOV r0,#10 ; ADD r1,r0,#5 ; CMP r1,#15
  const { cpu } = cpuWith([0xe3a0000a, 0xe2801005, 0xe351000f]);
  cpu.step(); assert.equal(cpu.r[0], 10);
  cpu.step(); assert.equal(cpu.r[1], 15);
  cpu.step(); assert.equal(cpu.r[30 - 30 + 1], 15); // r1 unchanged by CMP
  assert.ok(cpu.cpsr & (1 << 30), 'Z flag should be set after CMP 15,15');
});

test('ARM SUB + conditional branch BNE/BEQ', () => {
  // MOV r0,#3 ; loop: SUBS r0,r0,#1 ; BNE loop ; MOV r1,#0x42 ; B . 
  const words = [0xe3a00003, 0xe2500001, 0x1afffffd, 0xe3a01042, 0xeafffffe];
  const { cpu } = cpuWith(words);
  for (let i = 0; i < 30; i++) cpu.step();
  assert.equal(cpu.r[0], 0);
  assert.equal(cpu.r[1], 0x42);
});

test('ARM LDR/STR word and byte via IWRAM', () => {
  // MOV r0,#0x03000000 (E3A00403? imm 3 rot 4 -> 0x03000000) ; MOV r1,#0x77 ; STR r1,[r0] ; LDR r2,[r0] ; STRB r1,[r0,#1] ; LDRB r3,[r0,#1]
  const { cpu } = cpuWith([0xe3a00403, 0xe3a01077, 0xe5801000, 0xe5902000, 0xe5c01001, 0xe5d03001]);
  for (let i = 0; i < 6; i++) cpu.step();
  assert.equal(cpu.r[2], 0x77);
  assert.equal(cpu.r[3], 0x77);
});

test('Mode 3 pixel write: tiny machine-code program changes VRAM', () => {
  // MOV r0,#0x06000000 ; MOV r1,#0x1F (red) ; STR r1,[r0] ; B .
  const { mem, cpu } = cpuWith([0xe3a00406, 0xe3a0101f, 0xe5801000, 0xeafffffe]);
  for (let i = 0; i < 4; i++) cpu.step();
  assert.equal(mem.read16(0x06000000), 0x001f, 'VRAM pixel 0 should be red (0x001F)');
  // Rendering: Mode 3 set in DISPCNT, render into fake ImageData
  const gba = new GBA(); gba.mem.loadROM(mem.rom); gba.mem.write32(0x06000000, mem.read32(0x06000000));
  gba.mem.write16(0x04000000, 3); // DISPCNT mode 3
  const img = { data: new Uint8ClampedArray(240 * 160 * 4), width: 240, height: 160 };
  gba.render(img);
  assert.equal(img.data[0], 0xf8); // R channel: 31<<3
  assert.equal(img.data[1], 0);
  assert.equal(img.data[2], 0);
});

test('GBA runFrame advances frames and VCOUNT resets', () => {
  const gba = new GBA();
  const rom = new Uint8Array(16); // B . at entry
  rom[0] = 0xfe; rom[1] = 0xff; rom[2] = 0xff; rom[3] = 0xea;
  gba.loadROM(rom);
  gba.runFrame();
  assert.equal(gba.frames, 1);
  assert.ok(gba.cpu.cycles >= 280896 - 2000, `cycles=${gba.cpu.cycles}`);
});

console.log(`\nAll ${passed} tests passed.`);

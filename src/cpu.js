// cpu.js - ARM7TDMI interpreter core (v0.1 foundation)
// Not cycle-accurate and not complete. Focus: data processing, multiply,
// branch, single/block data transfer, SWI (HLE), and a Thumb subset.
// Unimplemented instructions are logged once and treated as NOP so the
// machine does not hard-stop (extension point: fill in the TODO branches).

const FLAG = { N: 1 << 31, Z: 1 << 30, C: 1 << 29, V: 1 << 28, T: 1 << 5 };

export class CPU {
  constructor(mem) {
    this.mem = mem;
    this.r = new Uint32Array(16); // r0-r15 (r13=SP, r14=LR, r15=PC)
    this.cpsr = 0x1f; // System mode
    this.thumb = false;
    this.cycles = 0;
    this.halted = false;
    this._logged = new Set();
    this.onUnimplemented = null; // optional callback(opcode, pc)
  }

  reset() {
    this.r.fill(0);
    this.r[13] = 0x03007f00;      // SP (no BIOS: set up directly)
    this.r[15] = 0x08000000;      // entry point = ROM start
    this.cpsr = 0x1f;
    this.thumb = false;
    this.cycles = 0;
    this.halted = false;
  }

  get pc() { return this.r[15]; }
  _flag(f) { return (this.cpsr & f) !== 0; }
  _setFlag(f, on) { this.cpsr = on ? (this.cpsr | f) : (this.cpsr & ~f); }
  _setNZ(v) { this._setFlag(FLAG.N, (v & 0x80000000) !== 0); this._setFlag(FLAG.Z, (v >>> 0) === 0); }

  _unimpl(kind, op, pc) {
    const key = kind + ':' + (op >>> 0).toString(16);
    if (!this._logged.has(key)) {
      this._logged.add(key);
      console.warn(`[cpu] unimplemented ${kind} op=0x${(op >>> 0).toString(16)} at pc=0x${pc.toString(16)}`);
      if (this.onUnimplemented) this.onUnimplemented(op, pc);
    }
  }

  _condOk(cond) {
    const n = this._flag(FLAG.N), z = this._flag(FLAG.Z), c = this._flag(FLAG.C), v = this._flag(FLAG.V);
    switch (cond & 0xf) {
      case 0x0: return z; case 0x1: return !z; case 0x2: return c; case 0x3: return !c;
      case 0x4: return n; case 0x5: return !n; case 0x6: return v; case 0x7: return !v;
      case 0x8: return c && !z; case 0x9: return !c || z;
      case 0xa: return n === v; case 0xb: return n !== v;
      case 0xc: return !z && (n === v); case 0xd: return z || (n !== v);
      case 0xe: return true; default: return false; // 0xF: NV (treat as never)
    }
  }

  step() {
    if (this.halted) return 1;
    return this.thumb ? this._stepThumb() : this._stepARM();
  }

  // ---------------- ARM ----------------
  _shift(val, type, amount, setFlags) {
    val >>>= 0; let carry = this._flag(FLAG.C) ? 1 : 0; let result;
    if (amount === 0 && type !== 3) { result = val; /* LSL#0: carry unchanged */ }
    else {
      switch (type) {
        case 0: // LSL
          if (amount >= 32) { result = 0; carry = amount === 32 ? (val & 1) : 0; }
          else { carry = amount ? (val >>> (32 - amount)) & 1 : carry; result = (val << amount) >>> 0; }
          break;
        case 1: // LSR (amount 0 means 32 in immediate form; caller handles)
          if (amount >= 32) { result = 0; carry = amount === 32 ? (val >>> 31) & 1 : 0; }
          else { carry = (val >>> (amount - 1)) & 1; result = val >>> amount; }
          break;
        case 2: // ASR
          if (amount >= 32) { carry = (val >>> 31) & 1; result = carry ? 0xffffffff : 0; }
          else { carry = (val >>> (amount - 1)) & 1; result = (val | 0) >> amount; result >>>= 0; }
          break;
        default: // ROR / RRX
          if (amount === 0) { result = ((carry << 31) | (val >>> 1)) >>> 0; carry = val & 1; } // RRX
          else { const a = amount & 31; result = a ? ((val >>> a) | (val << (32 - a))) >>> 0 : val; carry = (result >>> 31) & 1; }
      }
    }
    if (setFlags) this._setFlag(FLAG.C, !!carry);
    return result >>> 0;
  }

  _stepARM() {
    const pc = this.r[15];
    const op = this.mem.read32(pc);
    this.r[15] = (pc + 4) >>> 0; // default advance; branches override (pipeline: reads of r15 see pc+8)
    const cyclesBefore = this.cycles; this.cycles += 1;

    if (!this._condOk(op >>> 28)) return 1;
    const top = (op >>> 25) & 0x7;

    // BX: 0001 0010 1111 1111 1111 0000 0001 Rn
    if ((op & 0x0ffffff0) === 0x012fff10) {
      const target = this.r[op & 0xf];
      this.thumb = (target & 1) !== 0;
      this.r[15] = target & (this.thumb ? 0xfffffffe : 0xfffffffc);
      return 3;
    }
    // SWI: 1111 xxxxxxxx...
    if (((op >>> 24) & 0xf) === 0xf) { this._swi(op & 0xffffff); return 2; }
    // Branch B/BL: 101L
    if (top === 0x5) {
      let off = op & 0xffffff; if (off & 0x800000) off -= 0x1000000;
      if (op & (1 << 24)) this.r[14] = (pc + 4) >>> 0; // BL
      this.r[15] = (pc + 8 + (off << 2)) >>> 0;
      return 3;
    }
    // Block transfer LDM/STM: 100P USWL
    if (top === 0x4) { this._blockTransfer(op, pc); return 4; }
    // Single data transfer LDR/STR: 01x
    if (((op >>> 26) & 0x3) === 0x1) { this._singleTransfer(op, pc); return 3; }
    // Multiply MUL/MLA: 000000 A S Rd Rn Rs 1001 Rm
    if ((op & 0x0fc000f0) === 0x00000090) { this._multiply(op); return 4; }
    // Halfword / signed transfer: 000 P U I W L Rn Rd offH 1 S H 1 offL/Rm
    if (top === 0x0 && (op & 0x90) === 0x90 && ((op >>> 5) & 0x3) !== 0 &&
        ((op >>> 22) & 0x3f) !== 0) { this._halfwordTransfer(op, pc); return 3; }
    // Data processing: 00x
    if (((op >>> 26) & 0x3) === 0x0) { this._dataProcessing(op, pc); return 1; }
    // TODO: coprocessor, etc.
    this._unimpl('ARM', op, pc);
    return Math.max(1, this.cycles - cyclesBefore);
  }

  _dataProcessing(op, pc) {
    const I = (op >>> 25) & 1, opcode = (op >>> 21) & 0xf, S = (op >>> 20) & 1;
    const rn = (op >>> 16) & 0xf, rd = (op >>> 12) & 0xf;
    const a = rn === 15 ? (pc + 8) >>> 0 : this.r[rn];
    let b, shifterCarry = this._flag(FLAG.C);
    if (I) {
      const imm = op & 0xff, rot = ((op >>> 8) & 0xf) * 2;
      b = rot ? ((imm >>> rot) | (imm << (32 - rot))) >>> 0 : imm;
      if (rot) shifterCarry = (b >>> 31) & 1;
    } else {
      const rm = op & 0xf;
      let val = rm === 15 ? (pc + 8) >>> 0 : this.r[rm];
      const type = (op >>> 5) & 0x3;
      if (op & (1 << 4)) { // register shift
        const amount = this.r[(op >>> 8) & 0xf] & 0xff;
        const before = this.cpsr;
        b = this._shift(val, type, amount, false);
        shifterCarry = this._flag(FLAG.C) ? 1 : 0; // _shift(false) does not set; recompute below
        this.cpsr = before;
        // recompute carry for register shifts (simplified)
        b = this._shift(val, type, amount, true); shifterCarry = this._flag(FLAG.C) ? 1 : 0;
      } else {
        let amount = (op >>> 7) & 0x1f;
        if (type !== 0 && amount === 0) amount = 32; // LSR/ASR #0 means 32; ROR#0 = RRX (handled in _shift)
        b = this._shift(val, type, amount, true); shifterCarry = this._flag(FLAG.C) ? 1 : 0;
      }
    }
    const carryIn = this._flag(FLAG.C) ? 1 : 0;
    let result, write = true, logical = false;
    switch (opcode) {
      case 0x0: result = a & b; logical = true; break;                    // AND
      case 0x1: result = a ^ b; logical = true; break;                    // EOR
      case 0x2: result = this._sub(a, b, 1, S); write = true; return this._finishDP(rd, result, S, false, pc); // SUB
      case 0x3: result = this._sub(b, a, 1, S); return this._finishDP(rd, result, S, false, pc); // RSB
      case 0x4: result = this._add(a, b, 0, S); return this._finishDP(rd, result, S, false, pc); // ADD
      case 0x5: result = this._add(a, b, carryIn, S); return this._finishDP(rd, result, S, false, pc); // ADC
      case 0x6: result = this._sub(a, b, carryIn, S); return this._finishDP(rd, result, S, false, pc); // SBC
      case 0x7: result = this._sub(b, a, carryIn, S); return this._finishDP(rd, result, S, false, pc); // RSC
      case 0x8: result = a & b; logical = true; write = false; break;     // TST
      case 0x9: result = a ^ b; logical = true; write = false; break;     // TEQ
      case 0xa: this._sub(a, b, 1, true); return;                         // CMP
      case 0xb: this._add(a, b, 0, true); return;                         // CMN
      case 0xc: result = a | b; logical = true; break;                    // ORR
      case 0xd: result = b; logical = true; break;                        // MOV
      case 0xe: result = a & ~b; logical = true; break;                   // BIC
      case 0xf: result = ~b; logical = true; break;                       // MVN
    }
    result >>>= 0;
    if (S && logical) { this._setNZ(result); this._setFlag(FLAG.C, !!shifterCarry); }
    if (write) this._writeReg(rd, result, pc);
  }
  _finishDP(rd, result, S, _l, _pc) { if (rd !== undefined) this._writeReg(rd, result >>> 0, _pc); }
  _writeReg(rd, v, _pc) { this.r[rd] = v >>> 0; }
  _add(a, b, carry, setFlags) {
    const res = (a >>> 0) + (b >>> 0) + carry;
    const r32 = res >>> 0;
    if (setFlags) {
      this._setNZ(r32);
      this._setFlag(FLAG.C, res > 0xffffffff);
      this._setFlag(FLAG.V, ((~(a ^ b) & (a ^ r32)) & 0x80000000) !== 0);
    }
    return r32;
  }
  _sub(a, b, carry, setFlags) { // carry here is "not borrow" (1 = no borrow for SUB)
    const res = (a >>> 0) - (b >>> 0) - (1 - carry);
    const r32 = res >>> 0;
    if (setFlags) {
      this._setNZ(r32);
      this._setFlag(FLAG.C, res >= 0);
      this._setFlag(FLAG.V, (((a ^ b) & (a ^ r32)) & 0x80000000) !== 0);
    }
    return r32;
  }

  _multiply(op) {
    const accumulate = (op >>> 21) & 1, S = (op >>> 20) & 1;
    const rd = (op >>> 16) & 0xf, rn = (op >>> 12) & 0xf, rs = (op >>> 8) & 0xf, rm = op & 0xf;
    let result = Math.imul(this.r[rm] | 0, this.r[rs] | 0) >>> 0;
    if (accumulate) result = (result + this.r[rn]) >>> 0; // MLA
    this.r[rd] = result;
    if (S) this._setNZ(result);
  }

  _addrMode(op, pc) { // for LDR/STR word/byte
    const I = (op >>> 25) & 1, P = (op >>> 24) & 1, U = (op >>> 23) & 1, W = (op >>> 21) & 1;
    const rn = (op >>> 16) & 0xf;
    let base = rn === 15 ? (pc + 8) >>> 0 : this.r[rn];
    let offset;
    if (!I) offset = op & 0xfff;
    else {
      const rm = op & 0xf; let val = rm === 15 ? (pc + 8) >>> 0 : this.r[rm];
      let amount = (op >>> 7) & 0x1f; const type = (op >>> 5) & 0x3;
      if (type !== 0 && amount === 0) amount = 32;
      offset = this._shift(val, type, amount, false);
    }
    const signedOff = U ? offset : -offset;
    let addr;
    if (P) { addr = (base + signedOff) >>> 0; if (W) this.r[rn] = addr; }
    else { addr = base; this.r[rn] = (base + signedOff) >>> 0; }
    return addr;
  }

  _singleTransfer(op, pc) {
    const B = (op >>> 22) & 1, L = (op >>> 20) & 1, rd = (op >>> 12) & 0xf;
    const addr = this._addrMode(op, pc);
    if (L) {
      let v = B ? this.mem.read8(addr) : this.mem.read32(addr);
      this.r[rd] = v >>> 0;
    } else {
      const v = rd === 15 ? (pc + 12) >>> 0 : this.r[rd];
      if (B) this.mem.write8(addr, v); else this.mem.write32(addr, v);
    }
  }

  _halfwordTransfer(op, pc) {
    const P = (op >>> 24) & 1, U = (op >>> 23) & 1, I = (op >>> 22) & 1, W = (op >>> 21) & 1, L = (op >>> 20) & 1;
    const rn = (op >>> 16) & 0xf, rd = (op >>> 12) & 0xf;
    const sh = (op >>> 5) & 0x3; // 1=unsigned half, 2=signed byte, 3=signed half
    let offset;
    if (I) offset = (((op >>> 8) & 0xf) << 4) | (op & 0xf);
    else offset = this.r[op & 0xf];
    let base = rn === 15 ? (pc + 8) >>> 0 : this.r[rn];
    const signedOff = U ? offset : -offset;
    let addr;
    if (P) { addr = (base + signedOff) >>> 0; if (W) this.r[rn] = addr; }
    else { addr = base; this.r[rn] = (base + signedOff) >>> 0; }
    if (L) {
      if (sh === 1) this.r[rd] = this.mem.read16(addr);
      else if (sh === 2) { const v = this.mem.read8(addr); this.r[rd] = (v << 24) >> 24; }
      else { const v = this.mem.read16(addr); this.r[rd] = ((v << 16) >> 16) >>> 0; }
    } else {
      // STRH only in v0.1 (sh==1)
      this.mem.write16(addr, this.r[rd] & 0xffff);
    }
  }

  _blockTransfer(op, pc) {
    const P = (op >>> 24) & 1, U = (op >>> 23) & 1, W = (op >>> 21) & 1, L = (op >>> 20) & 1;
    const rn = (op >>> 16) & 0xf;
    const list = op & 0xffff;
    const regs = []; for (let i = 0; i < 16; i++) if (list & (1 << i)) regs.push(i);
    if (!regs.length) { this._unimpl('LDM/STM-empty', op, pc); return; }
    let addr = this.r[rn];
    // Compute start address
    if (U) { if (P) addr += 4; } else { addr -= regs.length * 4; if (!P) addr += 4; }
    let cur = (U ? (P ? this.r[rn] + 4 : this.r[rn]) : (P ? this.r[rn] - regs.length * 4 : this.r[rn] - (regs.length - 1) * 4)) >>> 0;
    void addr;
    for (const i of regs) {
      if (L) this.r[i] = this.mem.read32(cur);
      else this.mem.write32(cur, i === 15 ? (pc + 12) >>> 0 : this.r[i]);
      cur = (cur + 4) >>> 0;
    }
    if (W) this.r[rn] = (this.r[rn] + (U ? regs.length * 4 : -regs.length * 4)) >>> 0;
    if (L && (list & 0x8000)) this.thumb = false; // returning via PC in ARM mode (simplified)
  }

  _swi(comment) {
    // HLE, no BIOS. SWI 0x05 (VBlankIntrWait) and others: v0.1 just skips.
    // Frame driver in gba.js advances VBlank flags externally.
    void comment;
  }

  // ---------------- Thumb (subset) ----------------
  _stepThumb() {
    const pc = this.r[15];
    const op = this.mem.read16(pc);
    this.r[15] = (pc + 2) >>> 0;
    this.cycles += 1;
    const rd = op & 0x7, rs = (op >>> 3) & 0x7;

    // Format 19: long branch (pair)
    if ((op & 0xf800) === 0xf000) {
      const hi = op;
      const lo = this.mem.read16(pc + 2);
      if ((lo & 0xf800) === 0xf800) {
        let off = (((hi & 0x7ff) << 12) | ((lo & 0x7ff) << 1));
        if (off & 0x400000) off -= 0x800000;
        if ((lo & 0x0800) === 0) { /* BLX (unsupported) */ this._unimpl('THUMB-BLX', op, pc); }
        this.r[14] = (pc + 4) | 1;
        this.r[15] = (this.r[14] - 1 + off) >>> 0; // lr was pc+4; target = (pc+4)+off
        this.r[15] = (pc + 4 + off) >>> 0;
        return 3;
      }
      // first half only: stash offset in LR
      let off = (op & 0x7ff) << 12; if (off & 0x400000) off -= 0x800000;
      this.r[14] = (pc + 4 + off) >>> 0;
      return 1;
    }
    // Format 18: unconditional branch
    if ((op & 0xf800) === 0xe000) {
      let off = (op & 0x7ff) << 1; if (off & 0x800) off -= 0x1000;
      this.r[15] = (pc + 4 + off) >>> 0; return 3;
    }
    // Format 17: SWI
    if ((op & 0xff00) === 0xdf00) { this._swi(op & 0xff); return 2; }
    // Format 16: conditional branch
    if ((op & 0xf000) === 0xd000 && ((op >>> 8) & 0xf) < 0xe) {
      if (this._condOk((op >>> 8) & 0xf)) {
        let off = (op & 0xff) << 1; if (off & 0x100) off -= 0x200;
        this.r[15] = (pc + 4 + off) >>> 0;
      }
      return 3;
    }
    // Format 14: PUSH/POP
    if ((op & 0xf600) === 0xb400) {
      const isPop = (op & 0x0800) !== 0, R = (op & 0x0100) !== 0;
      if (!isPop) { // PUSH {regs, LR?}
        const regs = []; for (let i = 0; i < 8; i++) if (op & (1 << i)) regs.push(i);
        if (R) regs.push(14);
        let sp = this.r[13] - regs.length * 4; this.r[13] = sp >>> 0;
        for (const i of regs) { this.mem.write32(sp, this.r[i]); sp += 4; }
      } else {
        const regs = []; for (let i = 0; i < 8; i++) if (op & (1 << i)) regs.push(i);
        let sp = this.r[13];
        for (const i of regs) { this.r[i] = this.mem.read32(sp); sp += 4; }
        if (R) { const v = this.mem.read32(sp); sp += 4; this.r[15] = v & 0xfffffffe; this.thumb = (v & 1) !== 0; if (!this.thumb) this.r[15] = v & 0xfffffffc; }
        this.r[13] = sp >>> 0;
      }
      return 3;
    }
    // Format 13: add offset to SP
    if ((op & 0xff00) === 0xb000) {
      const off = (op & 0x7f) * 4;
      this.r[13] = (this.r[13] + ((op & 0x80) ? -off : off)) >>> 0; return 1;
    }
    // Format 12: SP-relative load/store
    if ((op & 0xf000) === 0x9000) {
      const isLoad = (op & 0x0800) !== 0, rdt = (op >>> 8) & 0x7, off = (op & 0xff) * 4;
      const addr = (this.r[13] + off) >>> 0;
      if (isLoad) this.r[rdt] = this.mem.read32(addr); else this.mem.write32(addr, this.r[rdt]);
      return 3;
    }
    // Format 11: load/store SP? (covered) / Format 10: halfword
    if ((op & 0xf000) === 0x8000) {
      const isLoad = (op & 0x0800) !== 0, off = ((op >>> 6) & 0x1f) * 2;
      const addr = (this.r[rs] + off) >>> 0;
      if (isLoad) this.r[rd] = this.mem.read16(addr); else this.mem.write16(addr, this.r[rd] & 0xffff);
      return 3;
    }
    // Format 9: load/store with immediate offset (word/byte)
    if ((op & 0xe000) === 0x6000) {
      const isLoad = (op & 0x0800) !== 0, isByte = (op & 0x1000) !== 0;
      let off = (op >>> 6) & 0x1f; if (!isByte) off *= 4;
      const addr = (this.r[rs] + off) >>> 0;
      if (isLoad) this.r[rd] = isByte ? this.mem.read8(addr) : this.mem.read32(addr);
      else { if (isByte) this.mem.write8(addr, this.r[rd]); else this.mem.write32(addr, this.r[rd]); }
      return 3;
    }
    // Format 7/8: load/store with register offset / sign-extended
    if ((op & 0xf000) === 0x5000) {
      const ro = (op >>> 6) & 0x7, addr = (this.r[rs] + this.r[ro]) >>> 0, kind = (op >>> 10) & 0x3;
      if (kind === 0) this.mem.write32(addr, this.r[rd]);
      else if (kind === 1) this.mem.write16(addr, this.r[rd] & 0xffff);
      else if (kind === 2) this.mem.write8(addr, this.r[rd]);
      else { /* kind 3 handled below as load variants by bit pattern */ }
      if ((op & 0x0200) === 0 && kind !== 3) return 3;
      // Loads: LDR/LDRH/LDRB and signed variants share this space; decode by bits 11-9
      const lkind = (op >>> 9) & 0x7;
      if (lkind === 4) this.r[rd] = this.mem.read32(addr);
      else if (lkind === 5) this.r[rd] = this.mem.read16(addr);
      else if (lkind === 6) this.r[rd] = this.mem.read8(addr);
      else if (lkind === 1) { const v = this.mem.read16(addr); this.r[rd] = ((v << 16) >> 16) >>> 0; }
      else if (lkind === 3) { const v = this.mem.read8(addr); this.r[rd] = ((v << 24) >> 24) >>> 0; }
      else if (kind !== 3) return 3;
      return 3;
    }
    // Format 6: PC-relative load
    if ((op & 0xf800) === 0x4800) {
      const rdt = (op >>> 8) & 0x7, addr = (((pc + 4) & ~2) + (op & 0xff) * 4) >>> 0;
      this.r[rdt] = this.mem.read32(addr); return 3;
    }
    // Format 5: hi-register operations / BX
    if ((op & 0xfc00) === 0x4400) {
      const opc = (op >>> 8) & 0x3, h1 = (op >>> 7) & 1, h2 = (op >>> 6) & 1;
      const rdt = rd + (h1 ? 8 : 0), rst = rs + (h2 ? 8 : 0);
      const get = (i) => i === 15 ? (pc + 4) >>> 0 : this.r[i];
      if (opc === 0) this.r[rdt] = (get(rdt) + get(rst)) >>> 0;
      else if (opc === 1) this._sub(get(rdt), get(rst), 1, true); // CMP hi
      else if (opc === 2) this.r[rdt] = get(rst);
      else { // BX / BLX reg
        const target = get(rst);
        if (rst === 15) { /* ignore */ }
        this.thumb = (target & 1) !== 0;
        this.r[15] = target & (this.thumb ? 0xfffffffe : 0xfffffffc);
      }
      if (rdt === 15) this.r[15] &= 0xfffffffe;
      return 3;
    }
    // Format 4: ALU operations
    if ((op & 0xfc00) === 0x4000) {
      const opc = (op >>> 6) & 0xf, a = this.r[rs], b0 = this.r[rd];
      let res;
      switch (opc) {
        case 0: res = b0 & a; this._setNZ(res); break;
        case 1: res = b0 ^ a; this._setNZ(res); break;
        case 2: { const amt = a & 0xff; res = this._shift(b0, 0, amt, true); this._setNZ(res); break; }
        case 3: { const amt = a & 0xff; res = this._shift(b0, 1, amt === 0 ? 0 : amt, true); this._setNZ(res); break; }
        case 4: { const amt = a & 0xff; res = this._shift(b0, 2, amt, true); this._setNZ(res); break; }
        case 5: res = this._add(b0, a, this._flag(FLAG.C) ? 1 : 0, true); break;
        case 6: res = this._sub(b0, a, this._flag(FLAG.C) ? 1 : 0, true); break;
        case 7: { const amt = a & 0xff; res = this._shift(b0, 3, amt, true); this._setNZ(res); break; }
        case 8: res = b0 & a; this._setNZ(res); this.r[rd] = b0; return 1; // TST: no write
        case 9: res = this._sub(0, a, 1, true); break; // NEG
        case 10: this._sub(b0, a, 1, true); return 1; // CMP
        case 11: this._add(b0, a, 0, true); return 1; // CMN
        case 12: res = b0 | a; this._setNZ(res); break;
        case 13: res = Math.imul(b0 | 0, a | 0) >>> 0; this._setNZ(res); break; // MUL
        case 14: res = b0 & ~a; this._setNZ(res); break;
        case 15: res = ~a; this._setNZ(res); break;
      }
      this.r[rd] = res >>> 0; return 1;
    }
    // Format 3: move/compare/add/subtract immediate
    if ((op & 0xe000) === 0x2000) {
      const opc = (op >>> 11) & 0x3, rdt = (op >>> 8) & 0x7, imm = op & 0xff;
      if (opc === 0) { this.r[rdt] = imm; this._setNZ(imm); }
      else if (opc === 1) this._sub(this.r[rdt], imm, 1, true);
      else if (opc === 2) this.r[rdt] = this._add(this.r[rdt], imm, 0, true);
      else this.r[rdt] = this._sub(this.r[rdt], imm, 1, true);
      return 1;
    }
    // Format 2: add/subtract register/immediate
    if ((op & 0xf800) === 0x1800 || (op & 0xf800) === 0x1c00 || (op & 0xfc00) === 0x1c00 || (op & 0xfe00) === 0x1800 || (op & 0xfe00) === 0x1a00) {
      const isSub = (op & 0x0200) !== 0, isImm = (op & 0x0400) !== 0;
      const rnVal = isImm ? ((op >>> 6) & 0x7) : this.r[(op >>> 6) & 0x7];
      this.r[rd] = isSub ? this._sub(this.r[rs], rnVal, 1, true) : this._add(this.r[rs], rnVal, 0, true);
      return 1;
    }
    // Format 1: move shifted register
    if ((op & 0xe000) === 0x0000) {
      const type = (op >>> 11) & 0x3; let amount = (op >>> 6) & 0x1f;
      if (type !== 0 && amount === 0) amount = 32;
      const res = this._shift(this.r[rs], type, amount, true);
      this.r[rd] = res; this._setNZ(res); return 1;
    }
    // Format 15: multiple load/store
    if ((op & 0xf000) === 0xc000) {
      const isLoad = (op & 0x0800) !== 0, rb = (op >>> 8) & 0x7;
      let addr = this.r[rb];
      for (let i = 0; i < 8; i++) if (op & (1 << i)) {
        if (isLoad) this.r[i] = this.mem.read32(addr); else this.mem.write32(addr, this.r[i]);
        addr += 4;
      }
      this.r[rb] = addr >>> 0; return 4;
    }
    // Format 8 is included in 0x5000 space above; anything else:
    this._unimpl('THUMB', op, pc);
    return 1;
  }
}
export { FLAG };

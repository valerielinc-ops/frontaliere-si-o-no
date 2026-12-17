// MT19937 + randn «legacy» di NumPy (RandomState(seed).randn): stesso rumore del campione approvato, quindi risultati riproducibili tra Python e Node.
export class NumpyRandomState {
  constructor(seed) {
    this.mt = new Uint32Array(624); this.pos = 624; this.hasGauss = false; this.gauss = 0;
    let s = seed >>> 0;
    for (let i = 0; i < 624; i++) {
      this.mt[i] = s;
      s = (Math.imul(1812433253, (s ^ (s >>> 30)) >>> 0) + i + 1) >>> 0;
    }
  }
  _gen() {
    const mt = this.mt;
    for (let k = 0; k < 624; k++) {
      const y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
      mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ ((y & 1) ? 0x9908b0df : 0);
    }
    this.pos = 0;
  }
  u32() {
    if (this.pos >= 624) this._gen();
    let y = this.mt[this.pos++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  }
  double() { const a = this.u32() >>> 5; const b = this.u32() >>> 6; return (a * 67108864 + b) / 9007199254740992; }
  randn() {
    if (this.hasGauss) { this.hasGauss = false; return this.gauss; }
    let x1; let x2; let r2;
    do { x1 = 2 * this.double() - 1; x2 = 2 * this.double() - 1; r2 = x1 * x1 + x2 * x2; } while (r2 >= 1 || r2 === 0);
    const f = Math.sqrt(-2 * Math.log(r2) / r2);
    this.gauss = f * x1; this.hasGauss = true;
    return f * x2;
  }
}

/**
 * ANDY-TV — Generador minimalista de QR SVG sin dependencias externas
 * Basado en codificación QR estándar (Byte mode, Nivel L, versiones 1-6)
 * para mostrar un código QR escaneable desde el celular en el modal M3U / Companion.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AndyQR = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  // Tabla GF(256) con polinomio 0x11d
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let v = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = v;
    LOG[v] = i;
    v <<= 1;
    if (v & 256) v ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsCompute(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const out = new Uint8Array(data.length + ecLen);
    out.set(data);
    for (let i = 0; i < data.length; i++) {
      const factor = out[i];
      if (factor !== 0) {
        for (let j = 0; j < gen.length; j++) {
          out[i + j] ^= gfMul(gen[j], factor);
        }
      }
    }
    return out.slice(data.length);
  }

  // Capacidades Nivel L (1 bloque): v1..v5 (hasta 106 bytes)
  const VERSIONS = [
    null,
    { size: 21, dataBytes: 19, ecBytes: 7, align: [] },
    { size: 25, dataBytes: 34, ecBytes: 10, align: [6, 18] },
    { size: 29, dataBytes: 55, ecBytes: 15, align: [6, 22] },
    { size: 33, dataBytes: 80, ecBytes: 20, align: [6, 26] },
    { size: 37, dataBytes: 108, ecBytes: 26, align: [6, 30] }
  ];

  function encodeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ""));
    let ver = 1;
    while (ver < VERSIONS.length && bytes.length + 2 > VERSIONS[ver].dataBytes) ver++;
    if (ver >= VERSIONS.length) ver = VERSIONS.length - 1;
    const spec = VERSIONS[ver];
    const maxPayload = spec.dataBytes - 2;
    const payload = bytes.slice(0, maxPayload);

    // Flujo de bits: 0100 (Byte), length (8 bits), datos, terminador, padding
    const bits = [];
    const pushBits = (val, n) => {
      for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(payload.length, 8);
    for (let i = 0; i < payload.length; i++) pushBits(payload[i], 8);
    pushBits(0, Math.min(4, spec.dataBytes * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCodewords = new Uint8Array(spec.dataBytes);
    for (let i = 0; i < bits.length / 8; i++) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
      dataCodewords[i] = b;
    }
    const padBytes = [0xec, 0x11];
    let pIdx = 0;
    for (let i = bits.length / 8; i < spec.dataBytes; i++) {
      dataCodewords[i] = padBytes[pIdx++ % 2];
    }

    const ec = rsCompute(dataCodewords, spec.ecBytes);
    const full = new Uint8Array(spec.dataBytes + spec.ecBytes);
    full.set(dataCodewords);
    full.set(ec, spec.dataBytes);

    const N = spec.size;
    const grid = Array.from({ length: N }, () => new Int8Array(N).fill(-1));
    const fixed = Array.from({ length: N }, () => new Uint8Array(N));

    const setFixed = (r, c, val) => {
      if (r >= 0 && r < N && c >= 0 && c < N) {
        grid[r][c] = val;
        fixed[r][c] = 1;
      }
    };

    const drawFinder = (r0, c0) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6;
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          setFixed(r0 + r, c0 + c, inBox && (border || center) ? 1 : 0);
        }
      }
    };

    drawFinder(0, 0);
    drawFinder(0, N - 7);
    drawFinder(N - 7, 0);

    for (let i = 8; i < N - 8; i++) {
      setFixed(6, i, i % 2 === 0 ? 1 : 0);
      setFixed(i, 6, i % 2 === 0 ? 1 : 0);
    }

    if (spec.align.length) {
      const a = spec.align[spec.align.length - 1];
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const val = Math.max(Math.abs(r), Math.abs(c)) !== 1 ? 1 : 0;
          setFixed(a + r, a + c, val);
        }
      }
    }

    // Reservar formato
    for (let i = 0; i < 9; i++) {
      if (!fixed[8][i]) setFixed(8, i, 0);
      if (!fixed[i][8]) setFixed(i, 8, 0);
    }
    for (let i = N - 8; i < N; i++) {
      if (!fixed[8][i]) setFixed(8, i, 0);
      if (!fixed[i][8]) setFixed(i, 8, 0);
    }
    setFixed(N - 8, 8, 1);

    // Colocar bits en zigzag con máscara 0: (r + c) % 2 === 0
    let bitIdx = 0;
    const totalBits = full.length * 8;
    let up = true;
    for (let col = N - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < N; i++) {
        const r = up ? N - 1 - i : i;
        for (let dx = 0; dx < 2; dx++) {
          const c = col - dx;
          if (!fixed[r][c]) {
            let bit = 0;
            if (bitIdx < totalBits) {
              bit = (full[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            const mask = ((r + c) % 2 === 0) ? 1 : 0;
            grid[r][c] = bit ^ mask;
          }
        }
      }
      up = !up;
    }

    // Formato Nivel L (01) + Máscara 0 (000) => 15-bit BCH + XOR 0x5412 = 0x77c4
    const fmt = 0x77c4;
    const fBit = (k) => (fmt >> k) & 1;
    for (let i = 0; i <= 5; i++) grid[8][i] = fBit(14 - i);
    grid[8][7] = fBit(8);
    grid[8][8] = fBit(7);
    grid[7][8] = fBit(6);
    for (let i = 9; i < 15; i++) grid[14 - i][8] = fBit(14 - i);

    for (let i = 0; i < 8; i++) grid[8][N - 1 - i] = fBit(i);
    for (let i = 0; i < 7; i++) grid[N - 7 + i][8] = fBit(14 - i);

    return grid;
  }

  function toSvg(text, sizePx) {
    const matrix = encodeQrMatrix(text);
    const n = matrix.length;
    const quiet = 3;
    const full = n + quiet * 2;
    let d = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c] === 1) {
          d += `M${c + quiet},${r + quiet}h1v1h-1z`;
        }
      }
    }
    const px = sizePx || 180;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" rx="1.5" fill="#ffffff"/><path d="${d}" fill="#070b14"/></svg>`;
  }

  return { toSvg, encodeQrMatrix };
});

/**
 * apps/web/src/lib/qr-generator.ts
 *
 * Lightweight, self-contained QR Code Matrix & SVG Generator.
 * Implements ISO/IEC 18004 QR Code specification (Byte mode, Error Correction Level L/M).
 * Generates crisp vector SVG without external dependencies or canvas APIs.
 */

// Galois Field GF(256) with primitive polynomial 0x11D (x^8 + x^4 + x^3 + x^2 + 1)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 256) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255] ?? 0;
  }
})();

function gfMul(x: number, y: number): number {
  if (x === 0 || y === 0) return 0;
  const logX = GF_LOG[x] ?? 0;
  const logY = GF_LOG[y] ?? 0;
  return GF_EXP[logX + logY] ?? 0;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      const p = poly[j] ?? 0;
      const expI = GF_EXP[i] ?? 0;
      next[j] = (next[j] ?? 0) ^ gfMul(p, expI);
      next[j + 1] = (next[j + 1] ?? 0) ^ p;
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: Uint8Array, ecLength: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLength);
  const msg = new Uint8Array(data.length + ecLength);
  msg.set(data);

  for (let i = 0; i < data.length; i++) {
    const coef = msg[i] ?? 0;
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        const genJ = gen[j] ?? 0;
        msg[i + j] = (msg[i + j] ?? 0) ^ gfMul(genJ, coef);
      }
    }
  }
  return msg.subarray(data.length);
}

// QR Code Version Capacity & Parameters (Byte mode, Level M)
interface VersionConfig {
  version: number;
  size: number;
  dataCapacity: number;
  ecPerBlock: number;
  blocks: { numBlocks: number; dataPerBlock: number }[];
  alignmentPatterns: number[];
}

const QR_VERSIONS: VersionConfig[] = [
  {
    version: 1,
    size: 21,
    dataCapacity: 16,
    ecPerBlock: 10,
    blocks: [{ numBlocks: 1, dataPerBlock: 16 }],
    alignmentPatterns: [],
  },
  {
    version: 2,
    size: 25,
    dataCapacity: 28,
    ecPerBlock: 16,
    blocks: [{ numBlocks: 1, dataPerBlock: 28 }],
    alignmentPatterns: [6, 18],
  },
  {
    version: 3,
    size: 29,
    dataCapacity: 44,
    ecPerBlock: 26,
    blocks: [{ numBlocks: 1, dataPerBlock: 44 }],
    alignmentPatterns: [6, 22],
  },
  {
    version: 4,
    size: 33,
    dataCapacity: 64,
    ecPerBlock: 36,
    blocks: [{ numBlocks: 2, dataPerBlock: 32 }],
    alignmentPatterns: [6, 26],
  },
  {
    version: 5,
    size: 37,
    dataCapacity: 86,
    ecPerBlock: 24,
    blocks: [{ numBlocks: 2, dataPerBlock: 43 }],
    alignmentPatterns: [6, 30],
  },
  {
    version: 6,
    size: 41,
    dataCapacity: 108,
    ecPerBlock: 28,
    blocks: [{ numBlocks: 4, dataPerBlock: 27 }],
    alignmentPatterns: [6, 34],
  },
  {
    version: 7,
    size: 45,
    dataCapacity: 124,
    ecPerBlock: 26,
    blocks: [{ numBlocks: 4, dataPerBlock: 31 }],
    alignmentPatterns: [6, 22, 38],
  },
];

export class BitBuffer {
  buffer: number[] = [];
  length = 0;

  put(num: number, length: number) {
    for (let i = 0; i < length; i++) {
      this.putBit(((num >>> (length - i - 1)) & 1) === 1);
    }
  }

  putBit(bit: boolean) {
    const bufIndex = Math.floor(this.length / 8);
    if (this.buffer.length <= bufIndex) {
      this.buffer.push(0);
    }
    if (bit) {
      const cur = this.buffer[bufIndex] ?? 0;
      this.buffer[bufIndex] = cur | (0x80 >>> (this.length % 8));
    }
    this.length++;
  }
}

export function generateQrMatrix(text: string): boolean[][] {
  const textBytes = new TextEncoder().encode(text);

  const firstVersion = QR_VERSIONS[0];
  if (!firstVersion) {
    throw new Error('No QR versions defined');
  }
  let cfg: VersionConfig = firstVersion;
  for (const v of QR_VERSIONS) {
    const requiredBytes = 1 + 1 + textBytes.length;
    if (requiredBytes <= v.dataCapacity) {
      cfg = v;
      break;
    }
    cfg = v;
  }

  // 1. Build Data Bitstream
  const bitBuf = new BitBuffer();
  // Mode: Byte (0100)
  bitBuf.put(0b0100, 4);
  // Character count indicator (8 bits for V1-9)
  bitBuf.put(textBytes.length, 8);
  // Data bytes
  for (const byte of textBytes) {
    bitBuf.put(byte, 8);
  }

  // Terminator (up to 4 zeroes)
  const totalDataBits = cfg.dataCapacity * 8;
  const paddingNeeded = totalDataBits - bitBuf.length;
  bitBuf.put(0, Math.min(4, Math.max(0, paddingNeeded)));

  // Pad to byte boundary
  while (bitBuf.length % 8 !== 0) {
    bitBuf.putBit(false);
  }

  // Pad bytes (alternating 0xEC and 0x11)
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bitBuf.length < totalDataBits) {
    bitBuf.put(padBytes[padIdx % 2] ?? 0xec, 8);
    padIdx++;
  }

  const dataBytes = new Uint8Array(bitBuf.buffer.slice(0, cfg.dataCapacity));

  // 2. Interleave Data & Error Correction Blocks
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let byteOffset = 0;

  for (const blk of cfg.blocks) {
    for (let b = 0; b < blk.numBlocks; b++) {
      const blkData = dataBytes.subarray(byteOffset, byteOffset + blk.dataPerBlock);
      dataBlocks.push(blkData);
      ecBlocks.push(rsEncode(blkData, cfg.ecPerBlock));
      byteOffset += blk.dataPerBlock;
    }
  }

  // Interleave codewords
  const finalCodewords: number[] = [];
  let maxDataLen = 0;
  for (const b of dataBlocks) {
    if (b.length > maxDataLen) maxDataLen = b.length;
  }

  for (let i = 0; i < maxDataLen; i++) {
    for (const b of dataBlocks) {
      if (i < b.length) {
        finalCodewords.push(b[i] ?? 0);
      }
    }
  }

  for (let i = 0; i < cfg.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      if (i < ec.length) {
        finalCodewords.push(ec[i] ?? 0);
      }
    }
  }

  // 3. Populate Matrix
  const size = cfg.size;
  const matrix: (boolean | null)[][] = Array.from({ length: size }, (): (boolean | null)[] => Array<boolean | null>(size).fill(null));
  const isFunction: boolean[][] = Array.from({ length: size }, (): boolean[] => Array<boolean>(size).fill(false));

  const setMatrix = (r: number, c: number, val: boolean) => {
    const rowArr = matrix[r];
    if (rowArr) rowArr[c] = val;
  };
  const setIsFunction = (r: number, c: number, val: boolean) => {
    const rowArr = isFunction[r];
    if (rowArr) rowArr[c] = val;
  };
  const getIsFunction = (r: number, c: number): boolean => {
    return isFunction[r]?.[c] ?? false;
  };
  const getMatrix = (r: number, c: number): boolean | null => {
    return matrix[r]?.[c] ?? null;
  };

  // Finder Patterns
  const addFinderPattern = (r: number, c: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= size || nc < 0 || nc >= size) continue;
        setIsFunction(nr, nc, true);
        if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
          setMatrix(
            nr,
            nc,
            dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4),
          );
        } else {
          setMatrix(nr, nc, false);
        }
      }
    }
  };

  addFinderPattern(0, 0);
  addFinderPattern(0, size - 7);
  addFinderPattern(size - 7, 0);

  // Timing Patterns
  for (let i = 8; i < size - 8; i++) {
    setIsFunction(6, i, true);
    setMatrix(6, i, i % 2 === 0);
    setIsFunction(i, 6, true);
    setMatrix(i, 6, i % 2 === 0);
  }

  // Alignment Patterns (Version >= 2)
  if (cfg.alignmentPatterns.length > 0) {
    const coords = cfg.alignmentPatterns;
    for (const r of coords) {
      for (const c of coords) {
        if (
          (r === 6 && c === 6) ||
          (r === 6 && c === size - 7) ||
          (r === size - 7 && c === 6)
        ) {
          continue;
        }

        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = r + dr;
            const nc = c + dc;
            setIsFunction(nr, nc, true);
            setMatrix(
              nr,
              nc,
              Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0),
            );
          }
        }
      }
    }
  }

  // Format Information Area Reservation
  for (let i = 0; i < 9; i++) {
    setIsFunction(8, i, true);
    setIsFunction(i, 8, true);
    setIsFunction(8, size - 1 - i, true);
    setIsFunction(size - 1 - i, 8, true);
  }
  setIsFunction(size - 8, 8, true);
  setMatrix(size - 8, 8, true); // Dark module

  // 4. Place Data Bits in Matrix
  let row = size - 1;
  let col = size - 1;
  let dir = -1; // -1 = up, 1 = down
  let bitIndex = 0;
  const totalBits = finalCodewords.length * 8;

  while (col > 0) {
    if (col === 6) col--;

    for (let i = 0; i < size; i++) {
      const r = row + (dir === -1 ? -i : i);
      for (let c = 0; c < 2; c++) {
        const currentCol = col - c;
        if (!getIsFunction(r, currentCol)) {
          let bit = false;
          if (bitIndex < totalBits) {
            const byteVal = finalCodewords[Math.floor(bitIndex / 8)] ?? 0;
            bit = ((byteVal >>> (7 - (bitIndex % 8))) & 1) === 1;
            bitIndex++;
          }
          setMatrix(r, currentCol, bit);
        }
      }
    }

    row = dir === -1 ? 0 : size - 1;
    dir = dir === -1 ? 1 : -1;
    col -= 2;
  }

  // 5. Apply Mask Pattern (Mask 0: (row + col) % 2 === 0)
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!getIsFunction(r, c)) {
        if ((r + c) % 2 === 0) {
          const curVal = getMatrix(r, c);
          setMatrix(r, c, !curVal);
        }
      }
    }
  }

  // 6. Write Format Information (Level M = 00, Mask 0 = 000 -> BCH code: 101010000010010)
  const formatBits = [
    true, false, true, false, true, false, false, false, false, false, true, false, false, true, false
  ];

  for (let i = 0; i < 6; i++) {
    const bit = formatBits[i] ?? false;
    setMatrix(8, i, bit);
    setMatrix(size - 1 - i, 8, bit);
  }
  setMatrix(8, 7, formatBits[6] ?? false);
  setMatrix(size - 7, 8, formatBits[6] ?? false);

  setMatrix(8, 8, formatBits[7] ?? false);
  setMatrix(size - 8, 8, formatBits[7] ?? false);

  setMatrix(7, 8, formatBits[8] ?? false);
  setMatrix(8, size - 7, formatBits[8] ?? false);

  for (let i = 0; i < 6; i++) {
    const bit = formatBits[9 + i] ?? false;
    setMatrix(5 - i, 8, bit);
    setMatrix(8, size - 6 + i, bit);
  }

  return matrix.map((rowArr) => rowArr.map((cell) => cell ?? false));
}

/**
 * Generates an SVG string representation of the QR code.
 */
export function generateQrSvgString(text: string, sizePx = 200, margin = 4): string {
  const matrix = generateQrMatrix(text);
  const matrixSize = matrix.length;
  const viewBoxSize = matrixSize + margin * 2;

  let rects = '';
  for (let r = 0; r < matrixSize; r++) {
    const rowArr = matrix[r];
    if (!rowArr) continue;
    for (let c = 0; c < matrixSize; c++) {
      if (rowArr[c]) {
        rects += `<rect x="${String(c + margin)}" y="${String(r + margin)}" width="1" height="1" fill="#000000"/>`;
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(viewBoxSize)} ${String(viewBoxSize)}" width="${String(sizePx)}" height="${String(sizePx)}" shape-rendering="crispEdges">
    <rect width="${String(viewBoxSize)}" height="${String(viewBoxSize)}" fill="#ffffff"/>
    ${rects}
  </svg>`;
}

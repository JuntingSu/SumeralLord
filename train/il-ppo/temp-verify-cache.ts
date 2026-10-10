import { readFileSync } from 'node:fs';
import { decodeHeader, HEADER_BYTES, BYTES_PER_RECORD } from './env/format.js';
import path from 'node:path';

const dir = path.join(import.meta.dirname, 'runs', 'il-cache');
let total = 0;
const files: string[] = [];
for (let i = 0; i < 10; i++) {
  const p = path.join(dir, `il-cache-${String(i).padStart(6, '0')}.bin`);
  if (import.meta.dirname && !exists(p)) break;
  const buf = readFileSync(p);
  const h = decodeHeader(buf.subarray(0, HEADER_BYTES));
  const sizeOk = buf.length === HEADER_BYTES + h.records * BYTES_PER_RECORD + 4;
  console.log(
    `il-cache-${i} version=${h.version} recordBytes=${h.recordBytes} records=${h.records} 文件大小校验=${sizeOk ? 'OK' : 'FAIL'}`,
  );
  total += h.records;
  files.push(p);
}
console.log('总拍数 =', total, '文件数 =', files.length);

function exists(p: string): boolean {
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
}

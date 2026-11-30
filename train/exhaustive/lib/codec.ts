// codec.ts — 意图的定长二进制编码（5 字节/条：u8 type + u16 a + u16 b）
// type: 0 MOVE(a=from,b=to) | 1 ATTACK(a=from,b=to) | 2 ADD_POINT(a=cell,b=amount)
//       3 SWITCH_PHASE | 4 SURRENDER(a=seat,b=timeout?1:0)
import type { PlayerIntent } from '@dl/shared';

export const INTENT_BYTES = 5;

export function encodeIntents(intents: PlayerIntent[]): Buffer {
  const buf = Buffer.allocUnsafe(intents.length * INTENT_BYTES);
  intents.forEach((it, i) => {
    const off = i * INTENT_BYTES;
    switch (it.intentType) {
      case 'MOVE':
        buf[off] = 0;
        buf.writeUInt16LE(it.from, off + 1);
        buf.writeUInt16LE(it.to, off + 3);
        break;
      case 'ATTACK':
        buf[off] = 1;
        buf.writeUInt16LE(it.from, off + 1);
        buf.writeUInt16LE(it.to, off + 3);
        break;
      case 'ADD_POINT':
        buf[off] = 2;
        buf.writeUInt16LE(it.coordinate, off + 1);
        buf.writeUInt16LE(it.amount, off + 3);
        break;
      case 'SWITCH_PHASE':
        buf[off] = 3;
        buf.writeUInt16LE(0, off + 1);
        buf.writeUInt16LE(0, off + 3);
        break;
      case 'SURRENDER':
        buf[off] = 4;
        buf.writeUInt16LE(it.seat, off + 1);
        buf.writeUInt16LE(it.reason === 'timeout' ? 1 : 0, off + 3);
        break;
    }
  });
  return buf;
}

export function decodeIntents(data: Buffer, off: number, count: number): PlayerIntent[] {
  const out: PlayerIntent[] = [];
  for (let i = 0; i < count; i++) {
    const p = off + i * INTENT_BYTES;
    const t = data[p]!;
    const a = data.readUInt16LE(p + 1);
    const b = data.readUInt16LE(p + 3);
    switch (t) {
      case 0:
        out.push({ intentType: 'MOVE', from: a, to: b });
        break;
      case 1:
        out.push({ intentType: 'ATTACK', from: a, to: b });
        break;
      case 2:
        out.push({ intentType: 'ADD_POINT', coordinate: a, amount: b });
        break;
      case 3:
        out.push({ intentType: 'SWITCH_PHASE' });
        break;
      case 4:
        out.push({ intentType: 'SURRENDER', seat: a, reason: b === 1 ? 'timeout' : 'voluntary' });
        break;
      default:
        throw new Error(`未知意图类型 ${t}`);
    }
  }
  return out;
}

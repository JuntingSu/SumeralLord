import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyIntent, initState } from '@dl/shared';
import type { GameState, MapFullData } from '@dl/shared';
import { mulberry32 } from '../lib/rng.js';
import { randomTurn } from '../lib/turn.js';

const map = JSON.parse(
  fs.readFileSync(new URL('../../eval-maps/map_gl2oah0g.json', import.meta.url), 'utf8'),
) as MapFullData;

function init(): GameState {
  const seats = map.player_list.map((p) => p.seat);
  return initState({
    map,
    seatAssignments: seats.map((s) => ({ seat: s, playerId: 9000 + s, isAI: false })),
    seed: 'turn-test',
    timeSettings: { stepTime: 60, gameTime: 600, additionalTime: 0 },
  }).state;
}

describe('随机完整回合', () => {
  it('抽出的意图可逐条重放，且终点一致', () => {
    const start = init();
    const rng = mulberry32(42);
    for (let n = 0; n < 50; n++) {
      const seat = start.currentSeat;
      const sample = randomTurn(start, rng, 500);
      let cur = start;
      for (const intent of sample.intents) {
        const r = applyIntent(cur, { actor: { kind: 'PLAYER', seat }, intent });
        expect(r.ok).toBe(true);
        if (r.ok) cur = r.state;
      }
      expect(cur).toEqual(sample.state);
    }
  });

  it('每次都把回合交出去（或终局）', () => {
    const rng = mulberry32(7);
    for (let n = 0; n < 200; n++) {
      const start = init();
      const seat = start.currentSeat;
      const sample = randomTurn(start, rng, 500);
      const movedOn = sample.state.finished || sample.state.currentSeat !== seat || sample.state.turn > start.turn;
      expect(movedOn).toBe(true);
    }
  });

  it('同种子同结果', () => {
    const a = randomTurn(init(), mulberry32(99), 500);
    const b = randomTurn(init(), mulberry32(99), 500);
    expect(a).toEqual(b);
  });
});

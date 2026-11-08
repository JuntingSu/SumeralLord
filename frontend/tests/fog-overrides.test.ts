// 战役触发器：战争迷雾覆盖（revealed / hidden / enabled）。
import { describe, expect, it } from 'vitest';
import { computeFog } from '../src/game/fog';

describe('computeFog overrides', () => {
  it('applies reveal and hide when fog is on', () => {
    const { levels } = computeFog(3, 3, false, [], true, new Set(), { revealed: [4], hidden: [0] });
    expect(levels[4]).toBe('visible');
    expect(levels[0]).toBe('hidden');
  });

  it('enabled=false 时旧显示/隐藏列表不生效', () => {
    const { levels } = computeFog(2, 2, false, [], true, new Set(), {
      enabled: false,
      revealed: [],
      hidden: [0],
    });
    expect(levels.every((l) => l === 'visible')).toBe(true);
  });

  it('enabled=false 时新逐地块强制设雾仍然生效', () => {
    const { levels } = computeFog(2, 2, false, [], true, new Set(), {
      enabled: false,
      revealed: [],
      hidden: [],
      tiles: { 0: 'fog' },
    });
    expect(levels[0]).toBe('hidden');
    expect(levels[1]).toBe('visible');
  });

  it('新逐地块状态优先于旧的显示/隐藏列表', () => {
    const { levels } = computeFog(2, 2, false, [], true, new Set(), {
      revealed: [1],
      hidden: [0],
      tiles: { 0: 'open', 1: 'fog' },
    });
    expect(levels[0]).toBe('visible');
    expect(levels[1]).toBe('hidden');
  });

  it('enabled=true forces fog on even when the config is off', () => {
    const { levels } = computeFog(2, 2, false, [], false, new Set(), {
      enabled: true,
      revealed: [1],
      hidden: [],
    });
    expect(levels[1]).toBe('visible');
    expect(levels[0]).toBe('hidden');
  });

  it('revealed wins over hidden on the same tile', () => {
    const { levels } = computeFog(2, 2, false, [], true, new Set(), {
      revealed: [0],
      hidden: [0],
    });
    expect(levels[0]).toBe('visible');
  });
});

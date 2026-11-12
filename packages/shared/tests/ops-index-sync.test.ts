// op 自动注册：ops/generated.ts 必须与 condition/effect/value 目录内容一致。
// 新增或删除 op 文件后未重新生成时，这里会失败并提示运行 npm run gen:ops。
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/gen-op-index.mjs', import.meta.url));

describe('op 自动注册', () => {
  it('generated.ts 与 ops 目录同步', () => {
    expect(() =>
      execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' }),
    ).not.toThrow();
  });
});

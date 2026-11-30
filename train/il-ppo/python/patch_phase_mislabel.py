"""一次性数据修复：meta[PHASE] 与候选张量布局不一致的拍。

根因：il-extract 的 emit() 用的是调用方在循环顶部捕获的 phase；而 flushAdd 回放加点操作时，
点数用尽会让 reducer 自动切到 ACTION —— 于是加点阶段之后紧跟的那条 MOVE/ATTACK/SWITCH 意图
被标成 ADD_POINT，而它的观测、候选张量（A 池有效位 [18]=255）、标签（行动池候选第 0 位）
全都是行动池的。全量 145,442 拍（占 6.62%，占"加点拍"的 11.8%）。

后果：这些拍按 meta[PHASE] 被路由到加点头的损失（加点头 11.8% 的样本是垃圾），行动头则看不到它们。

修复：把「标签候选行第 18 字节 > 127（A 池布局）」且 meta[PHASE]==1 的拍的 meta[PHASE] 改为 0。
与修复后的 il-extract 输出逐字节等价：观测本来就是 ACTION、标签本来就在行动池候选第 0 位、
SEG_BOUNDARY 本来就是 1（它们是该行动阶段的第一拍）。

用法：python patch_phase_mislabel.py [--dir <cache>] [--apply]   （默认 dry-run）
"""
import glob
import os
import sys

import numpy as np

RB = 8538               # recordBytes（v3）
META_OFF = RB - 12
CAND_OFF = META_OFF - 128 * 23
PHASE_OFF = META_OFF + 6  # meta int16 第 3 项（PHASE）小端首字节
HDR = 64


def main() -> None:
    args = sys.argv[1:]
    d = args[args.index('--dir') + 1] if '--dir' in args else '.'
    apply = '--apply' in args
    files = sorted(glob.glob(os.path.join(d, 'il-cache-*.bin')))
    if not files:
        raise SystemExit(f'无 cache 文件: {d}')
    tot_fix = 0
    for f in files:
        size = os.path.getsize(f)
        n2 = (size - 68) // RB
        if 68 + n2 * RB != size:
            raise SystemExit(f'文件尺寸与 recordBytes 不符，拒绝改写: {f}')
        mm = np.memmap(f, dtype=np.uint8, mode='r+' if apply else 'r', shape=(size,))
        rec = mm[HDR:HDR + n2 * RB].reshape(n2, RB)
        rows = np.arange(n2)
        ci = rec[:, META_OFF].astype(np.int32) | (rec[:, META_OFF + 1].astype(np.int32) << 8)
        ph = rec[:, PHASE_OFF].astype(np.int32) | (rec[:, PHASE_OFF + 1].astype(np.int32) << 8)
        if int(((ph != 0) & (ph != 1)).sum()):
            raise SystemExit(f'{f}: PHASE 取值异常，拒绝改写')
        row0 = CAND_OFF + ci * 23
        vA = rec[rows, row0 + 18]          # A 池有效位（P 布局恒 0）
        kind = rec[rows, row0 + 0]
        bad = (ph == 1) & (vA > 127)
        if bool((bad & (kind == 255)).any()):
            raise SystemExit(f'{f}: 存在 kind=ADD_POINT 的命中项，判据不自洽，拒绝改写')
        nfix = int(bad.sum())
        tot_fix += nfix
        print(f'{os.path.basename(f)}  需修正={nfix}')
        if apply and nfix:
            idx = np.nonzero(bad)[0]
            rec[np.ix_(idx, [PHASE_OFF, PHASE_OFF + 1])] = 0
            mm.flush()
        del rec, mm
    print(f'合计：meta[PHASE] 1→0 的拍={tot_fix}  [{"已应用" if apply else "DRY-RUN"}]')


if __name__ == '__main__':
    main()

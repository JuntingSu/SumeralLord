"""一次性数据修复：旧 v3 提取产物中，候选池 >CAND_CAP 的拍把末尾的 SWITCH 槽截断了。

背景：`enumCandidates` 把 SWITCH 追加在池末尾，旧 `observe` 直接按序 slice，池超过容量时 SWITCH 被切掉——
该拍模型看不到"结束当前阶段"的兜底动作，且以 SWITCH 为标签的拍 cand_idx 会越界（最大 606 → CE 报错）。
修复后的 `truncateCandidates` 把 SWITCH 固定在窗口末尾（第 CAND_CAP-1 = 127 行）。

本脚本把已提取的 cache 就地改写成与修复后提取器**逐字节等价**的形式：
  - 对每个"被截断"的拍（无 SWITCH 标记 且 第 127 行仍有效 ⟺ 非 SWITCH 候选数 ≥ CAND_CAP），
    把候选窗口第 127 行改写为 SWITCH 槽（有效=1、SWITCH 标记=1，其余 23 字节中除这两位外全 0）；
  - 以 SWITCH 为标签的拍（cand_idx ≥ CAND_CAP）把 cand_idx 改为 127。
旧窗口第 0..126 行与新窗口逐字节相同（两次截断都取同一非 SWITCH 序列的前缀），故只动第 127 行。

用法：python patch_switch_truncation.py [--dir <cache 目录>] [--apply]   （默认 dry-run）
"""
import glob
import os
import sys

import numpy as np

RB = 8538               # recordBytes（v3）
META_OFF = RB - 12      # meta int16×6 起址
CAND_OFF = META_OFF - 128 * 23
ROW = 127               # SWITCH 槽所在行
ROW_OFF = CAND_OFF + ROW * 23
HDR = 64
OTHER = [ROW_OFF + j for j in range(23) if j not in (15, 16)]


def main() -> None:
    args = sys.argv[1:]
    d = args[args.index('--dir') + 1] if '--dir' in args else '.'
    apply = '--apply' in args
    files = sorted(glob.glob(os.path.join(d, 'il-cache-*.bin')))
    if not files:
        raise SystemExit(f'无 cache 文件: {d}')
    tot_fix = tot_lbl = 0
    for f in files:
        size = os.path.getsize(f)
        n2 = (size - 68) // RB
        if 68 + n2 * RB != size:
            raise SystemExit(f'文件尺寸与 recordBytes 不符，拒绝改写: {f}')
        mm = np.memmap(f, dtype=np.uint8, mode='r+' if apply else 'r', shape=(size,))
        rec = mm[HDR:HDR + n2 * RB].reshape(n2, RB)

        sw_idx = CAND_OFF + np.arange(128) * 23 + 16            # 每行 SWITCH 标记（P 池 [16]）
        sw = (rec[:, sw_idx] > 127).any(axis=1)
        va_last = rec[:, ROW_OFF + 15] > 127                     # 第 127 行 P 池有效位
        trunc = (~sw) & va_last                                  # ⟺ 非 SWITCH 候选数 ≥ 128（被截断）

        ci = rec[:, META_OFF].astype(np.int32) | (rec[:, META_OFF + 1].astype(np.int32) << 8)
        bad = ci >= 128                                          # 越界的 SWITCH 标签
        if bool((bad & ~trunc).any()):
            raise SystemExit(f'{f}: 存在越界标签但未判定为截断拍，拒绝改写')

        nfix, nbad = int(trunc.sum()), int(bad.sum())
        tot_fix += nfix
        tot_lbl += nbad
        print(f'{os.path.basename(f)}  截断拍={nfix}  越界标签={nbad}')
        if apply and nfix:
            idx = np.nonzero(trunc)[0]
            rec[np.ix_(idx, OTHER)] = 0
            rec[np.ix_(idx, [ROW_OFF + 15, ROW_OFF + 16])] = 255
            if nbad:
                bidx = np.nonzero(bad)[0]
                rec[np.ix_(bidx, [META_OFF])] = 127
                rec[np.ix_(bidx, [META_OFF + 1])] = 0
            mm.flush()
        del rec, mm
    print(f'合计：截断拍={tot_fix}  越界标签={tot_lbl}  [{"已应用" if apply else "DRY-RUN"}]')


if __name__ == '__main__':
    main()

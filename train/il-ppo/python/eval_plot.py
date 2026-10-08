# eval_plot.py — 平均总兵力曲线图（il-eval.ts 输出 eval-curve.csv → PNG）
#
# 用法：python eval_plot.py <curve.csv> <out.png>
# 列（固定顺序，跳过表头）：我方回合, 场景a均兵力, a局数, 场景b均兵力, b局数, 场景c均兵力, c局数
# 空值（该回合无样本）不连线。
import csv
import sys

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

plt.rcParams['font.sans-serif'] = ['Microsoft YaHei', 'SimHei', 'Arial Unicode MS']
plt.rcParams['axes.unicode_minus'] = False

def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit('用法: python eval_plot.py <curve.csv> <out.png>')
    curve_csv, out_png = sys.argv[1], sys.argv[2]
    rows = list(csv.reader(open(curve_csv, encoding='utf-8-sig')))
    header, body = rows[0], rows[1:]
    # 列索引：0=回合, 1/2/3/4/5/6 = a_avg/a_n/b_avg/b_n/c_avg/c_n
    series = [
        ('a: v1 MCTS', 1),
        ('b: 规则 AI', 3),
        ('c: random', 5),
    ]
    xs = [int(r[0]) for r in body]
    fig, ax = plt.subplots(figsize=(10, 6))
    for label, col in series:
        ys = [float(r[col]) if len(r) > col and r[col] else None for r in body]
        ax.plot(xs, ys, marker='.', markersize=3, linewidth=1.2, label=label)
    ax.set_xlabel('我方回合序号（每个我方回合结束时）')
    ax.set_ylabel('平均总兵力')
    ax.set_title('平均总兵力曲线（200 局 × 3 对手，eval-maps）')
    ax.grid(alpha=0.3)
    ax.legend()
    fig.tight_layout()
    fig.savefig(out_png, dpi=150)
    print(f'saved {out_png} (turns={max(xs) if xs else 0})')


if __name__ == '__main__':
    main()

"""从训练日志生成曲线 CSV + PNG（可选，供复盘用）。"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--log', default='temp/addpoint/addpoint-bc.log.jsonl')
    parser.add_argument('--out', default='temp/addpoint/addpoint-bc.curve.png')
    args = parser.parse_args()
    rows = [json.loads(line) for line in Path(args.log).open(encoding='utf8') if line.strip()]
    epochs = [row['epoch'] for row in rows]
    series = {
        'l1_per_point': [row['val_metrics']['l1_per_point'] for row in rows],
        'sel_f1': [row['val_metrics']['sel_f1'] for row in rows],
        'exact': [row['val_metrics']['exact'] for row in rows],
        'amount_acc': [row['val_metrics']['amount_acc'] for row in rows],
        'top1_target': [row['val_metrics']['top1_target'] for row in rows],
    }
    csv_path = Path(args.out).with_suffix('.csv')
    with csv_path.open('w', newline='', encoding='utf8') as handle:
        writer = csv.writer(handle)
        writer.writerow(['epoch', *series.keys()])
        for index, epoch in enumerate(epochs):
            writer.writerow([epoch, *[values[index] for values in series.values()]])
    fig, axes = plt.subplots(1, 2, figsize=(11, 4))
    axes[0].plot(epochs, series['l1_per_point'], label='L1 / point')
    axes[0].plot(epochs, [1 - value for value in series['sel_f1']], label='1 - selection F1')
    axes[0].set_title('allocation error (lower better)')
    axes[0].legend()
    axes[1].plot(epochs, series['exact'], label='exact allocation')
    axes[1].plot(epochs, series['amount_acc'], label='amount accuracy')
    axes[1].plot(epochs, series['top1_target'], label='top1 target')
    axes[1].set_title('match rates (higher better)')
    axes[1].legend()
    for axis in axes:
        axis.set_xlabel('epoch')
        axis.grid(alpha=0.3)
    fig.tight_layout()
    fig.savefig(args.out, dpi=150)
    print(json.dumps({'png': args.out, 'csv': str(csv_path), 'epochs': len(epochs)}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

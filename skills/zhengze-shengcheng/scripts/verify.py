#!/usr/bin/env python3
# verify.py —— Python 版独立复核器：交付前双口径验证（与 JS 引擎相互印证）
# 用法：
#   python3 verify.py --regex '<正则>' --general 泛化1 泛化2 ... --negatives 规避1 规避2 ...
#   python3 verify.py --file result.json     # 从引擎导出的 JSON 复核
# 退出码：0=全通过，1=未通过，2=参数/编译错误
import argparse, json, re, sys

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--regex')
    ap.add_argument('--general', nargs='*', default=[])
    ap.add_argument('--negatives', nargs='*', default=[])
    ap.add_argument('--file', help='引擎导出的 JSON 文件（含 regex/general/negatives）')
    a = ap.parse_args()

    if a.file:
        d = json.load(open(a.file, encoding='utf-8'))
        regex, general, negatives = d['regex'], d.get('general', []), d.get('negatives', [])
    else:
        regex, general, negatives = a.regex, a.general, a.negatives

    if not regex:
        print('缺少正则', file=sys.stderr); sys.exit(2)
    try:
        # Python 与 JS 正则的 lookbehind 语义一致（均要求定宽），可互为验证
        rx = re.compile(regex)
    except re.error as e:
        print(f'正则编译失败：{e}'); sys.exit(2)

    miss = [s for s in general if not rx.search(s)]
    false_hit = [(s, rx.search(s).group(0)) for s in negatives if rx.search(s)]
    g_ok = len(general) > 0 and not miss
    n_ok = not false_hit
    for s in general:
        m = rx.search(s)
        print(('✓ 命中' if m else '✗ 未中'), s, f'「{m.group(0)}」' if m else '')
    for s, seg in false_hit:
        print(f'✗ 误中 {s} 「{seg}」')
    ok = g_ok and n_ok
    print('-' * 40)
    print(f'泛化 {len(general)-len(miss)}/{len(general)}；规避 {len(negatives)-len(false_hit)}/{len(negatives)}；'
          f'{"全部通过 ✔" if ok else "未全部通过 ✘"}')
    sys.exit(0 if ok else 1)

if __name__ == '__main__':
    main()

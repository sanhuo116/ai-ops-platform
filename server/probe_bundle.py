#!/usr/bin/env python3
# probe_bundle.py —— 话术包格式探测（供 sy 模块上传时识别 bot）
# 支持：
#   ① huashubao 破解包：manifest.json（bot 字段）/ bot_<id>/ 目录
#   ② 百应原生导出包：<sceneDefId>_<robotDefId>_<yyyymmdd>_<hh>_<mm>_<ss>/ + robot_def.json
#   ③ 套娃包：外层 zip 内多个原生包 zip（可能是中文目录，文件名 UTF-8 但无 UTF-8 标志位）
# 输出 JSON：{kind, bots:[{id,name}], error}
import json
import os
import sys
import zipfile
import tempfile
import shutil

MAX_INNER = 80          # 最多探测内层 zip 数
MAX_DEPTH = 3           # 套娃层数


def fix_name(info):
    """zip 内文件名：优先 UTF-8 标志位；否则按 cp437→utf-8 还原（平台打包常见）"""
    n = info.filename
    if info.flag_bits & 0x800:      # 已标记 UTF-8
        return n
    try:
        return n.encode('cp437').decode('utf-8')
    except Exception:
        try:
            return n.encode('cp437').decode('gbk')
        except Exception:
            return n


def read_json_from_zip(zf, name):
    try:
        with zf.open(name) as f:
            return json.loads(f.read().decode('utf-8', 'ignore'))
    except Exception:
        return None


def probe_zip(path, depth=0, out=None):
    """探测单个 zip；返回 (kind, bots[{id,name}])"""
    if out is None:
        out = []
    try:
        zf = zipfile.ZipFile(path)
    except Exception:
        return
    names = [(info, fix_name(info)) for info in zf.infolist()]
    files = {fixed for info, fixed in names if not fixed.endswith('/')}

    # ① huashubao：manifest.json
    if 'manifest.json' in files:
        mj = read_json_from_zip(zf, 'manifest.json')
        if isinstance(mj, list):
            for x in mj:
                if isinstance(x, dict) and x.get('bot'):
                    out.append({'id': str(x['bot']), 'name': ''})
        if out:
            return
    # ① huashubao：bot_<id>/ 目录
    bots_dir = set()
    for _, fixed in names:
        for part in fixed.split('/'):
            if part.startswith('bot_') and part[4:].isdigit():
                bots_dir.add(part[4:])
    if bots_dir:
        for b in sorted(bots_dir):
            out.append({'id': b, 'name': ''})
        return

    # ② 原生包：robot_def.json（可能在子目录内）
    rd_candidates = [fixed for fixed in files if fixed.endswith('robot_def.json')]
    if rd_candidates:
        for rdc in rd_candidates:
            rj = read_json_from_zip(zf, rdc)
            if isinstance(rj, dict) and rj.get('robotDefId'):
                info = {'id': str(rj['robotDefId']), 'name': rj.get('name') or ''}
                # 顺带统计 decision.json 里的可巡检分支数（有无 keyword），用于提示用户
                dd = os.path.dirname(rdc)
                dj = read_json_from_zip(zf, (dd + '/' if dd else '') + 'decision.json')
                if isinstance(dj, list) and dj:
                    kwn = 0
                    for d in dj:
                        kw = d.get('keyword')
                        if isinstance(kw, str) and kw.strip() and kw != 'None':
                            kwn += 1
                        akd = d.get('answerKeywordDef')
                        if isinstance(akd, str) and akd.strip() and akd not in ('{}', 'None'):
                            kwn += 1
                    info['decisionNodes'] = len(dj)
                    info['nodesWithKeyword'] = kwn
                out.append(info)
        if out:
            return

    # ③ 套娃：内层 zip 递归（限制层数与数量）
    if depth >= MAX_DEPTH:
        return
    inner = [info for info, fixed in names if fixed.lower().endswith('.zip') and not fixed.startswith('__MACOSX')]
    if not inner:
        return
    tmp = tempfile.mkdtemp(prefix='bundle_probe_')
    try:
        for info in inner[:MAX_INNER]:
            try:
                data = zf.read(info)
            except Exception:
                continue
            sub = os.path.join(tmp, f'sub{abs(hash(info.filename)) % 10**8}.zip')
            try:
                with open(sub, 'wb') as f:
                    f.write(data)
                probe_zip(sub, depth + 1, out)
            except Exception:
                continue
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    path = sys.argv[1]
    bots = []
    probe_zip(path, 0, bots)
    # 去重保序
    seen = set()
    uniq = []
    for b in bots:
        if b['id'] in seen:
            continue
        seen.add(b['id'])
        uniq.append(b)
    kind = 'unknown'
    if uniq:
        try:
            zf = zipfile.ZipFile(path)
            files = {fix_name(i) for i in zf.infolist()}
            if 'manifest.json' in files or any(f.startswith('bot_') for f in files):
                kind = 'huashubao'
            else:
                kind = 'native'
        except Exception:
            kind = 'native'
    print(json.dumps({
        'kind': kind,
        'bots': uniq,
        'error': '' if uniq else '包内未识别到 bot',
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()

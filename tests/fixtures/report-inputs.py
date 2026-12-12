"""Only synthetic inputs; no API, credentials, or production database access."""
from pathlib import Path
import json
import sys

from PIL import Image
from docx import Document
from openpyxl import Workbook

root = Path(sys.argv[1])
inputs = root / 'inputs'
inputs.mkdir()

def workbook(name, rows):
    p = inputs / name
    w = Workbook()
    for row in rows:
        w.active.append(row)
    w.save(p)
    return p

def uploaded(*files):
    return [dict(name=f.name, abs=str(f), size=f.stat().st_size) for f in files]

calls = workbook('calls.xlsx', [
    ['通话记录id', '话术名称', '通话状态', '通话时长(秒)', '通话标签', '通话记录', '通话开始时间', '通话结束时间'],
    ['synthetic-1', '适配验证', '已接听', 20, '正常', 'AI：您好，这是服务回访。用户：好的。AI：感谢您的配合，再见。', '2026-10-01 09:00:00', '2026-10-01 09:00:20'],
])
yh_calls = workbook('yuhang-calls.xlsx', [
    ['线路名称', '请求人机切换'],
    ['余杭人才呼入', '未通知'], ['余杭社保局办呼入', '已通知'], ['余杭社保网关呼入057189395402', '通知失败'],
])
knowledge = workbook('knowledge.xlsx', [['知识库名称', '命中次数'], ['测试知识', 20]])

template = Document()
for i in range(28):
    template.add_paragraph(f'合成模板段落{i}')
template.add_table(rows=2, cols=2)
images = []
for i in range(7):
    f = inputs / f'chart-{i}.png'
    Image.new('RGB', (120, 80), (10 + i * 20, 80, 160)).save(f)
    template.add_picture(str(f))
    images.append(f)
template_path = inputs / 'synthetic-template.docx'
template.save(template_path)

fixtures = {
    'saas-general': dict(files=uploaded(calls)),
    'voice-inbound': dict(files=uploaded(calls)),
    'hangzhou-shebao': dict(files=uploaded(template_path, *images), metrics={
        'year': 2026, 'month': 10, 'last_day': 31,
        'reception_total': 10, 'consultation_total': 20,
        'intent_recognized': 18, 'intent_unrecognized': 1, 'silent_fallback': 1,
        'service_label': '测试咨询', 'service_count': 2,
        'weekend_consult_range': '1至2次', 'weekday_consult_range': '2至3次',
        'top_topics': '测试业务', 'weekly_peak': '周一较多', 'hour_peak': '9时至10时',
        'business_rows': [['测试业务', 2]],
    }),
    'text-project': dict(files=[], metrics={
        'project_name': '适配验证', 'period_label': '2026年10月',
        'totals': {'sessions': 10},
        'summary_cards': [{'label': f'测试指标{i}', 'value': i + 1} for i in range(4)],
        'daily_sessions': {'10月1日': 4, '10月2日': 6},
        'distribution_panels': [{'title': '测试分布', 'items': [['命中', 9], ['未命中', 1]]}],
        'narrative': {'consultation': ['测试咨询共10次。'], 'distribution': '测试分布说明。',
                      'issue_intro': '无待优化案例。', 'issue_action': '持续观察。', 'good_intro': '无优秀案例。'},
        'detail_rows': [{'label': '测试指标', 'value': 10, 'ratio': '100%', 'note': '合成数据'}],
        'issue_cases': [], 'good_cases': [], 'next_actions': ['检查后续测试结果。'],
    }),
    'yuhang-shebao': dict(files=uploaded(calls)),
}
(root / 'fixtures.json').write_text(json.dumps(fixtures, ensure_ascii=False), encoding='utf8')

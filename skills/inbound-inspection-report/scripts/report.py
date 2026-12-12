"""将完整证据、逐通语义分类和案例复核结果生成可编辑DOCX及同版PDF。"""
from pathlib import Path
import argparse, collections, datetime as dt, json, math, os, re, shutil, statistics, subprocess, tempfile
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from PIL import Image, ImageDraw, ImageFont

def stats(calls,items):
    n=len(calls); byid={c['id']:c for c in calls}
    if n==0 or len(byid)!=n or len(items)!=n or {str(i['id']) for i in items}!=set(byid):raise ValueError('通话与分析未逐通完整对齐')
    durations=[float(c['metadata']['duration']) for c in calls if c['metadata'].get('duration') is not None and float(c['metadata']['duration'])>=0]
    answered=[c for c in calls if str(c['metadata'].get('finish_status'))=='0']
    ad=[float(c['metadata']['duration']) for c in answered if c['metadata'].get('duration') is not None and float(c['metadata']['duration'])>=0]
    transfer=collections.Counter(str(c['metadata'].get('transfer_status')) for c in calls)
    bins=collections.Counter()
    for x in ad:bins['≤30秒' if x<=30 else '31–60秒' if x<=60 else '61–180秒' if x<=180 else '181–300秒' if x<=300 else '>300秒']+=1
    topics=collections.Counter(x['topic'] for x in items)
    consulted=sum(v for k,v in topics.items() if k not in ['无可用对话','未表达明确咨询事项','仅要求人工（未说明事项）'])
    pct=lambda v,d:round(100*v/d,2) if d else None
    return {'total':n,'answered':len(answered),'answer_rate':pct(len(answered),n),'duration_valid':len(durations),'duration_seconds':sum(durations) if durations else None,'duration_avg':statistics.mean(durations) if durations else None,'answered_duration_avg':statistics.mean(ad) if ad else None,'duration_median':statistics.median(ad) if ad else None,'duration_p90':sorted(ad)[max(0,math.ceil(.9*len(ad))-1)] if ad else None,'duration_max':max(durations) if durations else None,'ai_seconds':sum(float(c['metadata'].get('ai_duration') or 0) for c in calls) if any(c['metadata'].get('ai_duration') is not None for c in calls) else None,'cs_seconds':sum(float(c['metadata'].get('cs_duration') or 0) for c in calls) if any(c['metadata'].get('cs_duration') is not None for c in calls) else None,'transfer':dict(transfer),'transfer_attempt':transfer['1']+transfer['2'],'transfer_rate':pct(transfer['1']+transfer['2'],n) if sum(transfer[k] for k in ['0','1','2'])==n else None,'transfer_success_rate':pct(transfer['1'],transfer['1']+transfer['2']),'duration_bins':dict(bins),'topics':dict(topics),'top10':collections.Counter({k:v for k,v in topics.items() if k not in ['无可用对话','未表达明确咨询事项','仅要求人工（未说明事项）','其他明确事项']}).most_common(10),'consulted':consulted,'empty':sum(not c['turns'] for c in calls),'no_user':sum(not any(t['role']=='用户' for t in c['turns']) for c in calls),'unreliable_order':sum(not c.get('order_reliable',False) for c in calls),'statuses':dict(collections.Counter(str(c['metadata'].get('finish_status')) for c in calls)),'satisfaction_recorded':sum(str(c['metadata'].get('sqf') or '') in ['1','2','3'] for c in calls)}

def pdf_binary():
    configured=os.environ.get('AIOPS_SOFFICE')
    candidates=[configured, str(Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/soffice'),shutil.which('soffice')]
    for p in candidates:
        if p and Path(p).is_file():return p
    raise RuntimeError('PDF转换器缺失，请配置AIOPS_SOFFICE为LibreOffice无头转换器路径')

def to_pdf(docx,out):
    if out.exists():out.unlink()
    with tempfile.TemporaryDirectory(prefix='inbound-pdf-',dir=out.parent) as profile:
        # The portable headless runtime uses Fontconfig, not macOS CoreText font discovery.
        font_dirs=[str(Path(os.environ['AIOPS_REPORT_FONT']).resolve().parent)] if os.environ.get('AIOPS_REPORT_FONT') else []
        font_dirs += [d for d in ['/System/Library/Fonts/Supplemental','/usr/share/fonts','/usr/local/share/fonts'] if Path(d).is_dir()]
        font_env={}
        if font_dirs:
            import xml.etree.ElementTree as ET
            root=ET.Element('fontconfig')
            for directory in font_dirs:ET.SubElement(root,'dir').text=directory
            ET.SubElement(root,'cachedir').text=str(Path(profile)/'font-cache')
            config=Path(profile)/'fonts.conf';ET.ElementTree(root).write(config,encoding='utf-8',xml_declaration=True)
            font_env={'FONTCONFIG_FILE':str(config.resolve()),'SAL_FONTPATH':os.pathsep.join(font_dirs)}
        env={**os.environ,**font_env,'TMPDIR':'/private/tmp' if os.path.isdir('/private/tmp') else tempfile.gettempdir()}
        r=subprocess.run([pdf_binary(),'-env:UserInstallation='+Path(profile).resolve().as_uri(),'--headless','--convert-to','pdf','--outdir',str(out.parent.resolve()),str(docx.resolve())],capture_output=True,text=True,timeout=180,env=env)
        if r.returncode or not out.is_file() or out.stat().st_size<500:raise RuntimeError('PDF转换失败：'+(r.stderr or r.stdout)[-800:])
    from pypdf import PdfReader
    pages=PdfReader(out).pages
    if not pages:raise RuntimeError('PDF没有页面')
    text='\n'.join(p.extract_text() or '' for p in pages)
    if '呼入巡检报告' not in text or '下一月优化计划' not in text:raise RuntimeError('PDF中文字体或正文校验失败，停止交付；请配置AIOPS_REPORT_FONT及转换器')

def redact(text,protected_ids=()):
    return re.sub(r'(?<!\d)1[3-9]\d{9}(?!\d)',lambda m:m[0] if m[0] in protected_ids else m[0][:3]+'****'+m[0][-4:],str(text))

def chart(items,title,out):
    width=1500;h=100+len(items)*64;im=Image.new('RGB',(width,h),'white');d=ImageDraw.Draw(im)
    fonts=[os.environ.get('AIOPS_REPORT_FONT',''),'/System/Library/Fonts/Supplemental/Arial Unicode.ttf','/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc']
    font=next((ImageFont.truetype(f,26) for f in fonts if f and Path(f).exists()),ImageFont.load_default())
    d.text((15,10),title,fill='#162743',font=font);maxv=max([v for _,v in items]or[1])or 1
    for i,(k,v) in enumerate(items):
        y=72+i*64;label=k if len(k)<=22 else k[:21]+'…';d.text((15,y),label,fill='#263649',font=font);x=615;bar=int(700*v/maxv);d.rectangle((x,y,x+max(1,bar),y+34),fill='#3574b8');d.text((x+bar+12,y),str(v),fill='#263649',font=font)
    im.save(out)

def transfer_chart(transfer,out):
    im=Image.new('RGB',(1500,560),'white');draw=ImageDraw.Draw(im)
    font_path=next((p for p in [os.environ.get('AIOPS_REPORT_FONT',''),'/System/Library/Fonts/Supplemental/Arial Unicode.ttf','/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'] if p and Path(p).exists()),None)
    font=ImageFont.truetype(font_path,28) if font_path else ImageFont.load_default()
    parts=[('未转接',transfer.get('0',0),'#3574b8'),('转人工成功',transfer.get('1',0),'#30a286'),('转人工失败',transfer.get('2',0),'#db7751')]
    unknown=sum(v for k,v in transfer.items() if k not in ['0','1','2'])
    if unknown:parts.append(('转接状态未知',unknown,'#9099a6'))
    total=sum(v for _,v,_ in parts);angle=-90
    for i,(label,value,color)in enumerate(parts):
        if value:draw.pieslice((60,40,540,520),angle,angle+360*value/total,fill=color);angle+=360*value/total
        y=100+i*90;draw.rectangle((680,y,720,y+35),fill=color);draw.text((745,y),f'{label}：{value:,}通（{100*value/total:.2f}%）',font=font,fill='#263649')
    im.save(out)

def build(work,out,title,start,end):
    work=Path(work);out=Path(out);out.mkdir(parents=True,exist_ok=True,mode=0o700);out.chmod(0o700)
    load=lambda name:json.loads((work/name).read_text())
    calls=load('evidence/calls.json');analysis=load('analysis.json');review=load('report-review.json');snapshot=load('baseline-prod/snapshot.json');manifest=load('evidence/manifest.json');s=stats(calls,analysis['items']);(work/'statistics.json').write_text(json.dumps(s,ensure_ascii=False,indent=2))
    byid={c['id']:c for c in calls};has_status=all(c['metadata'].get('finish_status') not in [None,''] for c in calls);doc=Document();sec=doc.sections[0];sec.page_width=Inches(8.5);sec.page_height=Inches(11);sec.top_margin=sec.bottom_margin=sec.left_margin=sec.right_margin=Inches(1)
    for name in ['Normal','Title','Heading 1','Heading 2','Heading 3']:
        style=doc.styles[name];style.font.name='Times New Roman';style.element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'),'Arial Unicode MS');style.font.color.rgb=RGBColor(0,0,0);style.font.size=Pt(12 if name=='Normal' else 18 if name=='Title' else 15 if name=='Heading 1' else 13);style.paragraph_format.space_after=Pt(6);style.paragraph_format.line_spacing=1.1
        for key in list(style.element.get_or_add_rPr().rFonts.attrib):
            if 'Theme' in key:del style.element.get_or_add_rPr().rFonts.attrib[key]
    for b in doc.styles['Title'].element.xpath('./w:pPr/w:pBdr/w:bottom'):b.set(qn('w:val'),'nil')
    safe=lambda text:redact(text,byid)
    def p(text,sensitive=True):return doc.add_paragraph(safe(text) if sensitive else str(text))
    def h(text,level=1):return doc.add_heading(text,level)
    def table(headers,rows,widths=None):
        t=doc.add_table(rows=1,cols=len(headers));t.autofit=False
        if widths:
            for c,w in zip(t.columns,widths):c.width=Inches(w)
        for j,x in enumerate(headers):t.rows[0].cells[j].text=str(x)
        pr=t.rows[0]._tr.get_or_add_trPr();repeat=OxmlElement('w:tblHeader');pr.append(repeat)
        for row in rows:
            for cell,value in zip(t.add_row().cells,row):cell.text=safe(value)
        for i,row in enumerate(t.rows):
            row._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))
            for j,cell in enumerate(row.cells):
                if widths:cell.width=Inches(widths[j])
                cp=cell._tc.get_or_add_tcPr();borders=OxmlElement('w:tcBorders')
                for side in ['top','left','bottom','right']:
                    x=OxmlElement('w:'+side);x.set(qn('w:val'),'single');x.set(qn('w:sz'),'4');x.set(qn('w:color'),'D9D9D9');borders.append(x)
                cp.append(borders)
                if i==0:
                    shade=OxmlElement('w:shd');shade.set(qn('w:fill'),'E8EDF3');cp.append(shade)
                for par in cell.paragraphs:
                    par.paragraph_format.space_after=Pt(4)
                    for r in par.runs:r.font.size=Pt(10.5);r.bold=i==0
        return t
    def fmt(n,unit=''):return f'{n:.2f}'+unit if n is not None else '未记录'
    def ratio(n,d):return f'{100*n/d:.2f}%' if d else '未记录'
    doc.add_heading(title+'呼入巡检报告',0);p(f'{start}至{end}全量巡检');p(f'租户ID {snapshot["robot"]["companyId"]}    Bot ID {snapshot["bot_id"]}');p('本报告按通话内容归类用户诉求，结合当前线上提示词和知识库审核案例，并提出下一月优化计划。')
    known_transfer=sum(s['transfer'].get(k,0) for k in ['0','1','2'])
    h('一、结论与服务场景');p(f'本期共 {s["total"]:,} 通呼入。'+(f'接听 {s["answered"]:,} 通（{s["answer_rate"]:.2f}%）。' if has_status else '接听状态未完整提供。')+(f'已知转人工成功 {s["transfer"].get("1",0):,} 通，失败 {s["transfer"].get("2",0):,} 通；转接尝试占全部呼入 {fmt(s["transfer_rate"],"%")}，尝试中的成功率为 {fmt(s["transfer_success_rate"],"%")}。' if known_transfer else '转人工状态未提供，无法计算转接率。'));p(review.get('conclusion',''))
    p(analysis['scene']['summary']);p('主要解决事项：'+'；'.join(analysis['scene']['matters'])+'。');p('服务边界：依据当前提示词和知识库回答；资料冲突、信息不足或需要人工办理时，遵循已配置的确认与转接流程，不承诺尚未核实的处理结果。')
    h('二、基础通话数据');table(['指标','结果','口径'],[
      ['全部呼入',f'{s["total"]:,} 通','按通话ID去重'],['接听',f'{s["answered"]:,} 通' if has_status else '未记录',f'{s["answer_rate"]:.2f}%，分母为全部呼入' if has_status else '未提供接听状态，不能推算接听率'],['数据表通话总时长',fmt(s['duration_seconds']/3600 if s['duration_seconds'] is not None else None,' 小时'),(f'{s["duration_seconds"]:,.0f} 秒；duration字段' if s['duration_seconds'] is not None else '未提供duration字段')],['平均接听时长',f'{s["answered_duration_avg"]:.2f} 秒' if s['answered_duration_avg'] is not None else '未记录','分母为有有效duration的已接听通话'],['接听时长中位数 / P90',f'{s["duration_median"]:.0f} / {s["duration_p90"]:.0f} 秒' if s['duration_median'] is not None else '未记录','已接听且时长有效；P90取最近秩'],['AI / 人工累计时长',fmt(s['ai_seconds']/3600 if s['ai_seconds'] is not None else None)+' / '+fmt(s['cs_seconds']/3600 if s['cs_seconds'] is not None else None)+' 小时','分别汇总ai_duration、cs_duration，不等于纯语音发言时间'],['满意度评价',f'{s["satisfaction_recorded"]} 通','sqf有效评价；无评价时不计算满意度']], [1.8,1.6,3.1])
    table(['转人工状态','通数','占全部呼入'],[[label,s['transfer'].get(code,0),ratio(s['transfer'].get(code,0),s['total'])] for code,label in [('0','未转接'),('1','成功'),('2','失败')]]+([['状态未记录/其他',sum(v for k,v in s['transfer'].items() if k not in ['0','1','2']),ratio(sum(v for k,v in s['transfer'].items() if k not in ['0','1','2']),s['total'])]] if any(k not in ['0','1','2'] for k in s['transfer'])else[]),[2.5,1.5,2.5]);p('未提供转人工状态时，以上已知状态计数不代表零转接；未知状态单列。') if any(k not in ['0','1','2'] for k in s['transfer']) else None;p('转接尝试率＝（成功＋失败）÷全部呼入；转接成功率＝成功÷（成功＋失败）。未转接仅表示状态为0，不能据此认定AI已解决；转接成功也不证明人工已解决。')
    im=work/'transfer.png';transfer_chart(s['transfer'],im);doc.add_picture(str(im),width=Inches(6.5))
    bars=[(x,s['duration_bins'].get(x,0))for x in ['≤30秒','31–60秒','61–180秒','181–300秒','>300秒']];im=work/'duration.png';chart(bars,'已接听通话时长分布（通）',im);doc.add_picture(str(im),width=Inches(6.5))
    h('三、用户主要咨询事项');table(['文本覆盖情况','通数'],[[k,s['topics'].get(k,0)] for k in ['仅要求人工（未说明事项）','未表达明确咨询事项','无可用对话']]+[['已明确业务事项',s['consulted']],['其中：其他明确事项（未细分）',s['topics'].get('其他明确事项',0)]],[4.5,2]);p(f'对全部 {s["total"]:,} 通逐通检查，每通按核心诉求只归一个类别。多问题按主诉分类，不重复计数。下表同时列全部呼入 {s["total"]:,} 通和明确业务事项 {s["consulted"]:,} 通两个分母；仅要求人工但未说明业务、未表达明确事项和无正文独立归类。')
    table(['排名','主要咨询事项','通数','占全部','占明确事项'],[[i+1,k,v,ratio(v,s['total']),ratio(v,s['consulted'])]for i,(k,v)in enumerate(s['top10'])],[.35,3.15,.5,1.2,1.3]);top=sum(v for _,v in s['top10']);p(f'前十类合计 {top:,} 通，占全部呼入 {ratio(top,s["total"])}。其余明确业务类别 {s["consulted"]-top:,} 通，未明确业务或无正文 {s["total"]-s["consulted"]:,} 通。分类反映文本主诉，不代表知识命中准确率或需求解决率。');im=work/'topics.png';chart(s['top10'],'前十类主要咨询事项（通）',im);doc.add_picture(str(im),width=Inches(6.5))
    h('四、优秀案例');p('入选标准：用户核心诉求得到AI完整回答，用户有明确认可，且真实转接状态为未转接；引用当前配置作为依据。双方引用按角色展示，时间不可靠的记录不推断跨角色先后。')
    def case(c,i,kind):
        raw=byid[str(c['id'])];h(f'{i}．{c["title"]}',2);p(f'通话记录ID：{c["id"]}；开始时间：{raw["metadata"].get("start_time", "未记录")}；时长：{raw["metadata"].get("duration", "未记录")} 秒。',False)
        table(['证据','原文'],[['用户诉求',c['user_quote']],['AI回答',c['ai_quote']]]+[['AI补充原话',q]for q in c.get('extra_ai_quotes',[])]+([['用户明确认可',c['accept_quote']]]if c.get('accept_quote')else[]),[1.2,5.3]);p('判断：'+c['finding']);
        for ref in c.get('sources',[]):p(f'当前配置依据 [{ref["id"]}]：{safe(ref["quote"])}',False)
        p(('可复用做法：' if kind=='good'else'改进动作：')+c['action'])
    for i,c in enumerate(review['good_cases'],1):case(c,i,'good')
    if len(review['good_cases'])<4:p(f'符合严格标准且证据充分的优秀案例为{len(review["good_cases"])}例，未为凑足4例放宽标准。')
    h('五、待优化案例');p('以下是从全量巡检线索中复核的具体案例，不由两例推算总体错误率。与当前配置不一致，只能认定当前口径下的改进线索，不能证明本报告周期当时违反了生效配置。')
    for i,c in enumerate(review['issue_cases'],1):case(c,i,'issue')
    if len(review['issue_cases'])<2:p(f'当前充分证据支持{len(review["issue_cases"])}例，其他线索需要补证。')
    h('六、下一月优化计划');next_month=(dt.date.fromisoformat(end).replace(day=28)+dt.timedelta(days=4)).replace(day=1);p(f'计划周期：{next_month.year}年{next_month.month}月。若该月已开始，按剩余周次顺延执行；以下目标是建议的验收要求，并非已实现的效果。')
    for plan in review['next_plan']:
        h(plan['phase']+'：'+plan['goal'],2);p('动作：'+( '；'.join(plan['actions']) if isinstance(plan['actions'],list)else plan['actions']));p('验收：'+('；'.join(plan['acceptance'])if isinstance(plan['acceptance'],list)else plan['acceptance']));p('关联通话记录ID：'+('、'.join(str(x)for x in plan['case_ids'])or'全量基线与持续监控'),False)
    if analysis['scene'].get('source_conflicts'):
        h('七、当前知识与提示词需核对项')
        for x in analysis['scene']['source_conflicts']:p(x['description']+'；来源：'+'、'.join(x['source_ids']))
    h('数据来源与阅读限制');p(f'取数范围：{start} 00:00:00至{end} 23:59:59（中国时间，按实例dt分区）。来源为呼入实例表和呼入日志表，限定租户与Bot，不使用外呼表。逐日实例COUNT与实取一致，日志COUNT {manifest.get("log_count",0):,} 行与实取一致；不抽样，不按单次接口默认行数截断。')
    if manifest.get('source')=='upload':
        # Replace the automatic-extraction paragraph with the true upload boundary.
        doc.paragraphs[-1].text=f'上传记录覆盖范围：{start}至{end}；共{s["total"]}通。以本次上传文件为分析全集，未与数仓COUNT对账；不能证明覆盖该周期全部实际来电。未提供的状态、时长、转人工及满意度字段保持未知。'
    captured=dt.datetime.fromtimestamp(snapshot.get('source',{}).get('captured_at_epoch',0),dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S');p(f'配置基准：{captured}抓取的当前线上prod配置，知识库 {len(snapshot.get("knowledge",[]))} 条。缺少本报告周期生效版本快照，因此政策口径差异不作为当时违规的最终判断。')
    p(f'数据完整性：{s["empty"]} 通没有有效正文；{s["no_user"]} 通没有用户发言；{s["unreliable_order"]} 通缺乏可靠跨角色时序。对补录AI时间为0的记录保留原日志，不能据此判断说话顺序、响应延迟或打断。案例仅引用双方能直接核对的内容。原始数据、查询SQL、DLC任务ID、分类台账和配置指纹按本任务独立留存。')
    p('时长采用数据中duration、ai_duration、cs_duration字段，不能以end_time减start_time替代；转人工后实例结束时间与完整通话时长可能口径不同。未收集到满意度评价时，口头认可只作为案例证据，不计算全量满意率。')
    if s['cs_seconds'] and not any(t['role']=='人工客服' for c in calls for t in c['turns']):p('本期取得的日志没有人工客服发言正文。人工时长与转接结果来自实例字段；咨询分类只反映已取得的对话内容，不代表覆盖人工接通后的咨询事项，也不将人工解决结果计为AI成果。')
    for limit in review.get('limitations',[]):
        if not any(term in limit for term in ['candidate_good_ids','validation_error','候选输入']):p(limit)
    footer=sec.footer.paragraphs[0];footer.alignment=1;run=footer.add_run();fld=OxmlElement('w:fldSimple');fld.set(qn('w:instr'),'PAGE');run._r.addnext(fld)
    # Canonical names cannot include path components from customer-supplied report titles.
    name=re.sub(r'[/\\\x00-\x1f]','_',title)[:80]+'呼入巡检报告';docx=out/(name+'.docx');doc.save(docx);docx.chmod(0o600);pdf=out/(name+'.pdf');to_pdf(docx,pdf);pdf.chmod(0o600);return [docx,pdf]

if __name__=='__main__':
    a=argparse.ArgumentParser(description=__doc__)
    for x in ['work','out','title','start','end']:a.add_argument('--'+x,required=True)
    v=a.parse_args();print(json.dumps([str(p) for p in build(v.work,v.out,v.title,v.start,v.end)],ensure_ascii=False))

# 只抽取上传材料，不执行文档内的脚本、公式或指令。
import sys,json,os,zipfile,xml.etree.ElementTree as ET
out=[]
for item in json.load(sys.stdin):
    p=item['path']; ext=os.path.splitext(p)[1].lower(); text=''; error=''; kb=[]
    try:
        if ext in ('.txt','.md','.json','.jsonl','.csv'):
            text=open(p,encoding='utf-8-sig').read()
            if ext=='.csv':
                import csv
                rows=list(csv.reader(text.splitlines()))
            else: rows=[]
        elif ext=='.xls':
            import xlrd
            wb=xlrd.open_workbook(p); rows=[]; sections=[]
            for ws in wb.sheets():
                r=[[str(c) if c is not None else '' for c in ws.row_values(i)] for i in range(ws.nrows)]
                sections.append(ws.name+'\n'+'\n'.join(' | '.join(x) for x in r));rows.extend(r)
            text='\n'.join(sections)
        elif ext in ('.xlsx','.xlsm'):
            from openpyxl import load_workbook
            wb=load_workbook(p,read_only=True,data_only=True)
            rows=[]; sections=[]
            for ws in wb:
                ws.reset_dimensions()
                r=[[str(c) if c is not None else '' for c in row] for row in ws.iter_rows(values_only=True)]
                sections.append(ws.title+'\n'+'\n'.join(' | '.join(x) for x in r));rows.extend(r)
            text='\n'.join(sections);wb.close()
        elif ext=='.docx':
            with zipfile.ZipFile(p) as z:
                root=ET.fromstring(z.read('word/document.xml'))
                text='\n'.join(''.join(n.itertext()) for n in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t'))
            rows=[]
        elif ext=='.xmind':
            # XMind是结构化压缩包，直接读取主题与备注，无需提交人另行导出。
            with zipfile.ZipFile(p) as z:
                name='content.json' if 'content.json' in z.namelist() else 'content.xml'
                if z.getinfo(name).file_size>10*1024*1024: raise ValueError('思维导图内容超过10MB，请按主题拆分')
                content=z.read(name)
                if name.endswith('.json'):
                    lines=[]
                    def topic(node,depth=0):
                        if not isinstance(node,dict): return
                        if node.get('title'): lines.append('  '*depth+str(node['title']))
                        notes=node.get('notes',{})
                        if isinstance(notes,dict):
                            plain=notes.get('plain',{})
                            if isinstance(plain,dict) and plain.get('content'): lines.append(str(plain['content']))
                        children=node.get('children',{})
                        if isinstance(children,dict):
                            for group in children.values():
                                if isinstance(group,list):
                                    for child in group: topic(child,depth+1)
                    sheets=json.loads(content)
                    for sheet in sheets if isinstance(sheets,list) else [sheets]:
                        if sheet.get('title'): lines.append(str(sheet['title']))
                        topic(sheet.get('rootTopic',{}))
                    text='\n'.join(lines)
                else:
                    root=ET.fromstring(content)
                    text='\n'.join(''.join(n.itertext()) for n in root.iter() if n.tag.rsplit('}',1)[-1] in ('title','plain'))
            rows=[]
        elif ext=='.pdf':
            from pypdf import PdfReader
            text='\n'.join(page.extract_text() or '' for page in PdfReader(p).pages); rows=[]
        else:
            rows=[];error='该材料作为任务输入保留，未自动理解内容；请补充文字说明或可解析文档'
        if rows:
            header=rows[0]; ti=next((i for i,v in enumerate(header) if any(k in v for k in ['标准问','知识库名称','问题','标题'])),None)
            ai=next((i for i,v in enumerate(header) if '答案' in v),None)
            gi=next((i for i,v in enumerate(header) if '分组' in v or '分类' in v),None)
            if ti is not None:
                kb=[{'title':r[ti].strip(),'answer':r[ai] if ai is not None and len(r)>ai else '', 'group':r[gi] if gi is not None and len(r)>gi else ''} for r in rows[1:] if len(r)>ti and r[ti].strip()]
        if not text.strip() and not error: error='未提取到文字，请提供可读版本或文字说明'
        if len(text)>80000: error='材料文字超出本次自动分析容量，请拆分资料或补充重点摘要（原件保留）';text=text[:80000]
    except Exception as e: error='材料解析失败：'+str(e)[:160]
    out.append({'index':item['index'],'name':item['name'],'text':text,'kb':kb,'error':error})
print(json.dumps(out,ensure_ascii=False))
if len(sys.argv)>2 and sys.argv[1]=='--kb-xlsx':
    if not out or out[0]['error'] or not out[0]['kb']:
        raise ValueError('知识库需包含标准问或知识库名称列，以及答案列')
    from openpyxl import Workbook
    wb=Workbook(); ws=wb.active; ws.append(['标准问','答案','分组'])
    for row in out[0]['kb']: ws.append([row['title'],row['answer'],row['group']])
    wb.save(sys.argv[2])

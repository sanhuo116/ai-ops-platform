from pathlib import Path
import csv
import zipfile
import xml.etree.ElementTree as ET
from openpyxl import Workbook

NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'

def shared_workbook(source, target, *, bad_dimension=False):
    # openpyxl writes inlineStr. Re-encode the same valid workbook as shared strings.
    strings = ET.Element('{%s}sst' % NS)
    with zipfile.ZipFile(source) as old, zipfile.ZipFile(target, 'w') as new:
        for name in old.namelist():
            body = old.read(name)
            if name.startswith('xl/worksheets/sheet') and name.endswith('.xml'):
                sheet = ET.fromstring(body)
                for cell in sheet.iter('{%s}c' % NS):
                    if cell.get('t') != 'inlineStr':
                        continue
                    inline = cell.find('{%s}is' % NS)
                    if inline is None:
                        continue
                    item = ET.SubElement(strings, '{%s}si' % NS)
                    for child in list(inline):
                        item.append(child)
                    cell.remove(inline)
                    cell.set('t', 's')
                    ET.SubElement(cell, '{%s}v' % NS).text = str(len(strings) - 1)
                if bad_dimension:
                    sheet.find('{%s}dimension' % NS).set('ref', 'A1')
                body = ET.tostring(sheet)
            elif name == '[Content_Types].xml':
                types = ET.fromstring(body)
                ET.SubElement(types, '{http://schemas.openxmlformats.org/package/2006/content-types}Override', PartName='/xl/sharedStrings.xml', ContentType='application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml')
                body = ET.tostring(types)
            elif name == 'xl/_rels/workbook.xml.rels':
                rels = ET.fromstring(body)
                ET.SubElement(rels, '{http://schemas.openxmlformats.org/package/2006/relationships}Relationship', Id='shared-upload-strings', Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings', Target='sharedStrings.xml')
                body = ET.tostring(rels)
            new.writestr(name, body)
        new.writestr('xl/sharedStrings.xml', ET.tostring(strings))


def write_inputs(directory, calls):
    directory = Path(directory)
    book = Workbook()
    header = ['通话记录ID', 'Bot名称', '通话开始时间', '通话时长(秒)', '通话详情']
    rows = [[call['id'], '合成助手', call['day'] + ' 10:00:00', 60,
             '\n'.join(turn['role'] + '：' + turn['text'] for turn in call['turns'])] for call in calls]
    book.active.append(header)
    for row in rows:
        book.active.append(row)
    book.save(directory / 'calls-inline.xlsx')
    shared_workbook(directory / 'calls-inline.xlsx', directory / 'calls-shared.xlsx', bad_dimension=True)
    with (directory / 'calls.csv').open('w', encoding='utf-8-sig', newline='') as stream:
        writer = csv.writer(stream)
        writer.writerow(header)
        writer.writerows(rows)

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const GD_INPUT_FIELDS = ['type','media','version','engine','receiver','requirements','tenant_id','call_direction','bot_id','period','due_date','title','remarks'];
const fail = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
const safeName = name => path.basename(String(name || '需求材料')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || '需求材料';

// 只从服务端登记的需求附件取文件，拒绝客户端路径和指向附件目录以外的符号链接。
function sourceFile(attachment, uploadDir) {
  try {
    const root = fs.realpathSync(uploadDir), file = fs.realpathSync(attachment.path);
    if (!file.startsWith(root + path.sep)) return null;
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= 200 * 1024 * 1024 ? { file, size: stat.size } : null;
  } catch { return null; }
}
export function repeatTemplate(order, uploadDir, today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())) {
  if (!order) fail('原工单不存在，请返回工单库重新选择', 404);
  const fields = Object.fromEntries(GD_INPUT_FIELDS.map(k => [k, String(order[k] || '')]));
  const expiredDueDate = fields.due_date && fields.due_date < today ? fields.due_date : '';
  if (expiredDueDate) fields.due_date = '';
  const attachments = (order.attachments || []).map((a, index) => {
    const file = sourceFile(a, uploadDir);
    return { index, name: safeName(a.name), size: file?.size || Number(a.size) || 0, available: !!file };
  });
  const attachmentVersion = createHash('sha256').update(JSON.stringify(order.attachments || [])).digest('hex');
  return { sourceOrderId: order.id, fields, attachments, attachmentVersion, expiredDueDate };
}
export function repeatAttachments(fields, getOrder, uploadDir) {
  if (!fields.source_order_id) {
    if (fields.source_attachment_indices || fields.source_attachment_version) fail('请先选择要复制的原工单');
    return { sourceOrderId: '', files: [] };
  }
  const sourceOrderId = String(fields.source_order_id);
  const source = getOrder(sourceOrderId), template = repeatTemplate(source, uploadDir);
  let indices;
  try { indices = JSON.parse(fields.source_attachment_indices || '[]'); } catch { fail('复制附件选择无效，请重新打开“再来一单”'); }
  if (!Array.isArray(indices) || indices.length > 20 || indices.some(i => !Number.isSafeInteger(i) || i < 0 || !template.attachments[i]) || new Set(indices).size !== indices.length) fail('复制附件选择无效，请重新打开“再来一单”');
  if (indices.length && fields.source_attachment_version !== template.attachmentVersion) fail('原工单附件已变更，请重新打开“再来一单”核对材料', 409);
  const files = indices.map(i => {
    const file = sourceFile(source.attachments[i], uploadDir);
    if (!file) fail(`原附件“${template.attachments[i].name}”已不可用，请移除后重新上传`, 409);
    return { ...file, name: template.attachments[i].name };
  });
  return { sourceOrderId, files };
}
export function saveOrderAttachments(dir, inherited, uploads) {
  fs.mkdirSync(dir, { recursive: true });
  try {
    const files = [];
    for (const f of inherited) {
      const name = safeName(f.name), dest = path.join(dir, `${files.length}_${name}`);
      fs.copyFileSync(f.file, dest, fs.constants.COPYFILE_EXCL); fs.chmodSync(dest, 0o600);
      files.push({ name, path: dest, size: fs.statSync(dest).size });
    }
    for (const f of uploads) {
      const name = safeName(f.name), dest = path.join(dir, `${files.length}_${name}`);
      fs.writeFileSync(dest, f.content, { flag: 'wx', mode: 0o600 });
      files.push({ name, path: dest, size: f.content.length });
    }
    return files;
  } catch (error) { fs.rmSync(dir, { recursive: true, force: true }); throw error; }
}

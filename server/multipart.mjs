// 多文件版 multipart 解析：同名 files 字段全部保留
export function parseMultipartAll(req, boundary) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  }).then(buf => {
    const parts = [];
    const delim = Buffer.from(`--${boundary}`);
    let pos = buf.indexOf(delim);
    while (pos !== -1) {
      const next = buf.indexOf(delim, pos + delim.length);
      if (next === -1) break;
      parts.push(buf.slice(pos + delim.length, next));
      pos = next;
    }
    const fields = {}; const files = [];
    for (const p of parts) {
      const headEnd = p.indexOf('\r\n\r\n');
      if (headEnd === -1) continue;
      const head = p.slice(0, headEnd).toString('utf8');
      const content = p.slice(headEnd + 4, p.length - 2);
      const nameM = head.match(/name="([^"]+)"/);
      const fileM = head.match(/filename="([^"]*)"/);
      if (fileM && content.length) files.push({ name: fileM[1] || 'calls.xlsx', content, field: nameM?.[1] || '' });
      else if (nameM) fields[nameM[1]] = content.toString('utf8');
    }
    return { fields, files };
  });
}


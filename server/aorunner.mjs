// Agent优化路径及主执行器；历史单案结果保留读取，新问题统一进入持续集合。
import fs from 'node:fs';
import path from 'node:path';
import { REPO } from './skillpaths.mjs';
export const AO_DIR=path.join(REPO,'data/ao-tasks');
export const AO_UPLOAD_DIR=path.join(REPO,'data/ao-uploads');
fs.mkdirSync(AO_DIR,{recursive:true});fs.mkdirSync(AO_UPLOAD_DIR,{recursive:true});
export { runAoTask } from './aoworkflow.mjs';

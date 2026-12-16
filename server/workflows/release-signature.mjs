import { createHash } from 'node:crypto';

export function releaseSignature(snapshot) {
  return 'sha256:' + createHash('sha256').update(snapshot, 'utf8').digest('hex');
}

// 旧评审在说明字段存了整份跨部门材料。读取时只保留核对审批所需的摘要，原始冻结记录不回写。
export function readReleaseDecision(record) {
  if (record.type === 'Decision' && ['发布评审', '发布批准'].includes(record.data.recordBasis)
      && typeof record.data.description === 'string' && record.data.description.startsWith('{"baseline":')) {
    record.data.description = releaseSignature(record.data.description);
  }
  return record;
}

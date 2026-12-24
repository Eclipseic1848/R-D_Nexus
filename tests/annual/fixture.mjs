import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { planRecords } from '../../scripts/annual/records.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';

export const name = '验收清单版本勾稽';
export function fixture() {
  const roster = seedRecords();
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE records(type TEXT, json TEXT)');
  const now = new Date().toISOString();
  const owner = createHash('sha256').update('role:PERSON-CHEN').digest('hex').slice(0,24);
  function add(type,id,data) {
    const row = {type,id,version:1,archived:false,frozen:false,createdAt:now,updatedAt:now,data:{ entityId:id,isSynthetic:true,...data }};
    db.prepare('INSERT INTO records VALUES(?,?)').run(type,JSON.stringify(row));
  }
  add('ControlledConcept','draft',{nameZh:'草稿'});
  add('ControlledConcept','planned',{nameZh:'待处理'});
  add('Project','portfolio',{nameZh:'交付核对',ownedBy:owner});
  add('Task','assignment',{nameZh:name,taskInProject:'portfolio',ownedBy:owner,currentStatus:'planned'});
  add('WorkLog','summary',{nameZh:'核对回执工作记录',workAssignee:owner,workFor:'assignment',
    description:'核对回执。',reportedDate:'2026-11-05',effortValue:3,effortUnit:'person-hour'});
  add('Approval','decision',{nameZh:'申请批准'});
  const {rows} = planRecords(db,roster,['PERSON-CHEN'],now);
  db.close();
  return {roster, rows};
}

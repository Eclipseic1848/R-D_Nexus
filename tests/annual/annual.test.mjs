import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { annualWorkspace } from '../../server/annual/workspace.mjs';
import { seedRecords } from '../../server/fixtures/seed.mjs';
import { canRead, canRunRecordAction as canRun } from '../../server/index.mjs';

test('年度岗位办理按当前人员与岗位限定，执行原工作流且重复提交只保存一次', t => {
  const folder = mkdtempSync(join(tmpdir(),'rd-annual-'));
  const file = join(folder,'annual.sqlite');
  assert.equal(annualWorkspace(file,{canRead,canRun}),undefined);
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA user_version=1;
    CREATE TABLE role_assignments(person,details,department);
    CREATE TABLE cases(action PRIMARY KEY,role,title,name,type,status,expected,payload);
    CREATE TABLE completions(person,action,at,result,PRIMARY KEY(person,action));`);
  const actor = {id:'member',role:'member',personId:'PERSON-ZHOU'};
  const id = 'task.start';
  const source = seedRecords();
  const key = createHash('sha256').update('role:'+actor.personId).digest('hex').slice(0,24);
  db.prepare('INSERT INTO role_assignments VALUES(?,?,?)').run(key,JSON.stringify({
    id:key,role:'member',alias:'项目组成员',managementOrgId:null,
  }),'');
  db.prepare("INSERT INTO cases VALUES(?,?,'梳理日报关联字段','开始任务','Task','草稿','进行中',?)")
    .run(id,actor.role,gzipSync(JSON.stringify({user:actor,source,id:'TASK-035',input:{}})));
  const space = annualWorkspace(file,{canRead,canRun});
  t.after(()=>{space.close();db.close();rmSync(folder,{recursive:true});});
  const form = {section:'flows',id,action:id};
  for (const changed of [{personId:'other'},{role:'manager'},{managementOrgId:'other'}]) {
    assert.throws(()=>space.submit({...actor,...changed},form),e=>e.status===403);
  }
  assert.throws(()=>space.submit(actor,{...form,action:'task.accept'}),e=>e.status===400);
  assert.equal(space.list(actor,new URLSearchParams('section=flows')).completed,0);
  const result = space.submit(actor,form);
  assert.equal(result.status,'进行中');
  assert.deepEqual(space.submit(actor,form),result);
  assert.equal(space.list(actor,new URLSearchParams('section=flows')).completed,1);
  assert.deepEqual(space.detail(actor,id,true),result);
  assert.equal(JSON.stringify(result).includes(actor.personId),false);
});

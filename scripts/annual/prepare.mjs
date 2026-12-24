// 年度档案在独立文件中编制和索引，服务启动时不复制业务库。
import { DatabaseSync } from 'node:sqlite';
import { existsSync, copyFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { catalog } from '../../server/ontology/catalog.mjs';
import { workflowCatalog, runAction } from '../../server/workflows/workflows.mjs';

const [source, folder, output] = process.argv.slice(2);
assert(source && folder && output && !existsSync(output), '请指定年度档案、流程目录及新的输出文件');
const load = name => JSON.parse(readFileSync(resolve(folder, name), 'utf8'));
const { staff } = load('positions.json');
const selected = load('selected.json');
copyFileSync(source, output);
const db = new DatabaseSync(output);
assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
assert.equal(db.prepare("SELECT count(*) n FROM records WHERE json_extract(json,'$.data.isSynthetic') IS NOT 1").get().n, 0);
const roles = new Map(db.prepare('SELECT * FROM role_assignments').all().map(r => [r.person, JSON.parse(r.details)]));
assert.equal(roles.size, staff.length);
db.exec('BEGIN IMMEDIATE');
db.exec('ALTER TABLE role_assignments ADD COLUMN department TEXT');
for (const [id, role, orgs, scope] of staff) {
  const data = roles.get(id);
  assert(data && data.role === role && data.managementOrgId === scope);
  data.department = orgs[0] || '';
  db.prepare('UPDATE role_assignments SET department=? WHERE person=?').run(data.department, id);
}
db.exec('CREATE TABLE catalog(id TEXT PRIMARY KEY, type TEXT, name TEXT, owner TEXT, department TEXT, project TEXT, lead TEXT, stamp TEXT, hours REAL)');
const add = db.prepare('INSERT INTO catalog VALUES(?,?,?,?,?,?,?,?,?)');
const linked = new Map();
const find = key => linked.get(Array.isArray(key) ? key[0] : key);
// 先建立归属关系，避免打开月份时反复遍历档案。
for (const r of db.prepare("SELECT json FROM records WHERE type IN ('Project','Task','Requirement','WorkLog','WorkAllocation','RequirementRevision','ChangeRequest','Document')").iterate()) {
  const { id, type, data } = JSON.parse(r.json);
  linked.set(id, { owner: data.workAssignee || data.ownedBy, project: type === 'Project' ? id : data.taskInProject,
    parent: data.workFor || data.aboutEntity || data.revisionOfRequirement || data.affects });
}
for (const row of db.prepare('SELECT json FROM records').iterate()) {
  const {id, type, data: d, createdAt} = JSON.parse(row.json);
  const subject = d.workFor || d.decisionAbout || d.aboutEntity || d.approvalOf || d.documentVersionOf || d.revisionOfRequirement || d.affects;
  let owner = d.workAssignee || d.ownedBy || (type === 'Person' ? id : null);
  let project = type === 'Project' ? id : d.taskInProject || d.milestoneOf || d.deliverableOf?.[0];
  let ref = find(subject);
  for (let depth = 0; ref && depth < 4; depth++) {
    owner ||= ref.owner;
    project ||= ref.project;
    ref = find(ref.parent);
  }
  const stamp = d.reportedDate || d.plannedStart || d.effectiveFrom || d.recordedAt || createdAt;
  add.run(id, type, catalog.classes[type].name, owner || '', roles.get(owner)?.department || '', project || '',
    find(project)?.owner || '', String(stamp).slice(0, 10), Number(d.effortValue) || 0);
}
db.exec('CREATE INDEX catalog_owner ON catalog(owner,type,stamp);CREATE INDEX catalog_department ON catalog(department,type,stamp);CREATE INDEX catalog_lead ON catalog(lead,type,stamp);CREATE INDEX catalog_month ON catalog(type,stamp);CREATE INDEX catalog_stamp ON catalog(stamp DESC,id);CREATE INDEX catalog_type_name ON catalog(type,name);CREATE INDEX catalog_project ON catalog(project,type,stamp);CREATE INDEX events_unit ON events(unit,at)');
db.exec('CREATE TABLE cases(action TEXT PRIMARY KEY, role TEXT, title TEXT, name TEXT, type TEXT, status TEXT, expected TEXT, payload BLOB)');
const save = db.prepare('INSERT INTO cases VALUES(?,?,?,?,?,?,?,?)');
const phase = (rows,id) => rows.find(r => r.id === rows.find(t => t.id === id)?.data.currentStatus)?.data.nameZh || '草稿';
for (const action of workflowCatalog) {
  const pick = selected[action.id];
  assert(pick && /^[\w.-]+\.gz$/.test(pick.file));
  const c = JSON.parse(gunzipSync(readFileSync(resolve(folder,'capture',pick.file))));
  assert.equal(c.actionId,action.id);
  const {source: rows, id, user, input, signedPriceFile} = c;
  user.personId = pick.actor;
  assert.equal(user.role, pick.role);
  const r = rows.find(x => x.id === id);
  const title = pick.subject || r.data.nameZh;
  const result = runAction(rows,id,action.id,input,user,signedPriceFile);
  assert.equal(phase(result.records,id),c.state,action.id);
  save.run(action.id, user.role, title, action.label, r.type, phase(rows,id), c.state, gzipSync(JSON.stringify(c)));
}
db.exec('CREATE TABLE completions(person TEXT, action TEXT, at TEXT, result TEXT, PRIMARY KEY(person,action)); CREATE TABLE updates(id TEXT PRIMARY KEY, revision INTEGER, snapshot TEXT); PRAGMA user_version=1; COMMIT; ANALYZE');
const metrics = db.prepare('SELECT (SELECT count(*) FROM role_assignments) people,(SELECT count(*) FROM catalog) items, (SELECT count(DISTINCT type) FROM catalog) types, (SELECT count(*) FROM cases) actions,(SELECT count(*) FROM events) events').get();
assert.equal(metrics.actions, workflowCatalog.length);
assert.equal(metrics.types,Object.keys(catalog.classes).length);
db.close();
console.log(metrics);

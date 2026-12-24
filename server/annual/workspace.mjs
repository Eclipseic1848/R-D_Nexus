import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync } from 'node:zlib';
import { getActions, runAction, workflowCatalog } from '../workflows/workflows.mjs';
import { catalog } from '../ontology/catalog.mjs';

const key = (prefix, id) => id ? createHash('sha256').update(prefix + ':' + id).digest('hex').slice(0, 24) : null;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const actionName = new Map(workflowCatalog.map(a => [a.id, a.label]));
const text = value => typeof value === 'string' ? value : '';
const phase = (records, id) => records.find(r => r.id === records.find(t => t.id === id)?.data.currentStatus)?.data.nameZh || '草稿';
const roleName = { admin: '系统管理员', director: '总监', manager: '经理', member: '成员' };
const pageSize = 16;

// 单独的年度文件只包含岗位映射、合成档案和办理结果。登录、账号与权限沿用当前会话。
export function annualWorkspace(file, { canRun, canRead }) {
  if (!file || !existsSync(file)) return;
  const db = new DatabaseSync(file);
  if (db.prepare('PRAGMA user_version').get().user_version !== 1) {
    db.close();
    return;
  }
  const roles = new Map(db.prepare('SELECT * FROM role_assignments').all()
    .map(r => [r.person, { ...JSON.parse(r.details), department: r.department }]));
  function profile(user) {
    const p = roles.get(key('role', user.personId));
    if (p && p.role === user.role && p.managementOrgId === key('organization', user.managementOrgId)) return p;
  }
  // 个人仅看本人，经理还可查看本部门或本人负责的项目。
  function scope(p) {
    if (p.role === 'admin' || p.role === 'director') return ['1', []];
    if (p.role === 'manager' && p.managementOrgId) return ['(c.owner=? OR c.lead=? OR c.department=?)', [p.id,p.id,p.managementOrgId]];
    return ['c.owner=?', [p.id]];
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const label = id => roles.get(id)?.alias || '';
  const profileOf = user => profile(user) || fail(403, '当前岗位未关联年度业务');
  const record = id => {
    const row = db.prepare('SELECT json FROM records WHERE id=?').get(id);
    return row && JSON.parse(row.json);
  };
  const typeLists = new Map();
  function listing(p, params) {
    const [where, args] = scope(p);
    const section = params.get('section') || 'tasks';
    const month = params.get('month') || '';
    const keyword = (params.get('q') || '').trim().slice(0,80);
    const page = Number(params.get('page') || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000
      || (month && !/^(2026-(0[1-9]|1[012])|2027-0[123])$/u.test(month))) fail(400, '请选择年度范围内的月份和页码');
    const identity = { alias: p.alias, org: p.org, role: roleName[p.role], job: p.job };
    const result = { identity, page, pageSize };
    if (section === 'flows') {
      const rows = db.prepare('SELECT f.action id,f.title,f.name,f.status,c.at,c.result FROM cases f LEFT JOIN completions c ON c.person=? AND c.action=f.action WHERE f.role=? ORDER BY c.at IS NOT NULL,f.name')
        .all(p.id,p.role).filter(r => (r.title + r.name).includes(keyword));
      const items = rows.slice((page-1)*pageSize,page*pageSize).map(r => ({...r,status:r.result ? JSON.parse(r.result).status : r.status, done:!!r.result, result:undefined}));
      return {...result, items, total: rows.length, completed: rows.filter(r=>r.at).length};
    }
    const kind = { tasks:'Task', reports:'WorkLog', records:params.get('type') || '' };
    if (!Object.hasOwn(kind,section)) fail(400, '请选择年度业务栏目');
    const filters = [where];
    if (kind[section]) { filters.push('c.type=?'); args.push(kind[section]); }
    if (month) { filters.push('c.stamp>=? AND c.stamp<?'); args.push(month+'-01',month+'-32'); }
    if (keyword) { filters.push('instr(r.title,?)>0'); args.push(keyword); }
    if (params.get('own')==='1') { filters.push('c.owner=?'); args.push(p.id); }
    const from = ' FROM catalog c JOIN records r ON r.id=c.id WHERE '+filters.join(' AND ');
    const total = db.prepare('SELECT count(*) n'+(keyword ? from : ' FROM catalog c WHERE '+filters.join(' AND '))).get(...args).n;
    const items = db.prepare('SELECT c.id,c.name,c.owner,c.stamp,c.hours,r.title,r.status'+from+
      ' ORDER BY c.stamp DESC,c.id LIMIT ? OFFSET ?').all(...args,pageSize,(page-1)*pageSize)
      .map(r => ({...r,owner:label(r.owner)}));
    if (section==='records' && !typeLists.has(p.id)) typeLists.set(p.id, db.prepare('SELECT DISTINCT c.type,c.name FROM catalog c WHERE '+where+' ORDER BY name').all(...scope(p)[1]));
    const types = section==='records' ? typeLists.get(p.id) : undefined;
    return {...result,total,items,types};
  }
  function visible(p,id) {
    const [where,args] = scope(p);
    return db.prepare('SELECT c.*,r.title,r.status,r.json FROM catalog c JOIN records r ON c.id=r.id WHERE c.id=? AND '+where).get(id,...args)
      || fail(404,'找不到当前岗位可查阅的年度档案');
  }

  // 年度任务只加载本条业务链，办理产生的成果、决定与状态留在这一条链上。
  function editable(p,row) {
    const existing = db.prepare('SELECT revision,snapshot FROM updates WHERE id=?').get(row.id);
    const actor = {id:p.id, personId:p.id, role:p.role, managementOrgId:p.managementOrgId};
    const target = JSON.parse(row.json);
    const data = target.data;
    const records = [target, ...db.prepare("SELECT json FROM records WHERE type IN ('Person','OrganizationalUnit','ControlledConcept')").all().map(r=>JSON.parse(r.json))];
    // 只保留本条办理产生的关联成果，依赖和当天工时始终读当前状态。
    const artifacts = existing ? JSON.parse(existing.snapshot) : [];
    records.push(...artifacts);
    const related = [row.project, row.owner, data.workFor, data.dependsOn, data.produces].flat();
    if (row.type==='WorkLog') {
      const day = db.prepare("SELECT id FROM catalog WHERE type='WorkLog' AND owner=? AND stamp=?").all(row.owner,row.stamp);
      related.push(...day.map(r=>r.id));
    }
    for (const id of new Set(related)) {
      if (!id || records.some(r=>r.id===id)) continue;
      const r = record(id);
      if (r) records.push(r);
    }
    const originalIds = new Set(records.map(r=>r.id));
    for (const item of artifacts) originalIds.delete(item.id);
    const actions = getActions(target,records,actor).filter(a=>a.enabled && /^(task|worklog)\./u.test(a.id)
      && canRun(actor,target,records,a.id) && (!['task.accept','task.return','worklog.confirm','worklog.return'].includes(a.id) || row.owner!==p.id));
    return {records, actor, originalIds, actions, revision: existing?.revision || 0};
  }
  function detail(p,id) {
    const row = visible(p,id);
    const data = JSON.parse(row.json).data;
    const t = ['Task','WorkLog'].includes(row.type) ? editable(p,row) : null;
    const history = db.prepare('SELECT actor,action,at,state,note FROM events WHERE object=? ORDER BY at DESC,id DESC').all(id)
      .map(e=>({...e,actor:label(e.actor),action:actionName.get(e.action)||'办理'}));
    const project = row.project && record(row.project)?.data.nameZh;
    return {id,title:row.title,name:row.name,status:row.status,owner:label(row.owner),stamp:row.stamp,hours:row.hours,
      project, description:text(data.description || data.decisionReason || data.recordBasis), criteria:text(data.acceptanceCriteria),
      end:text(data.plannedEnd), history, revision:t?.revision, actions:t?.actions.map(action=>({id:action.id,label:action.label,fields:action.fields})) || []};
  }
  function handleTask(p, input) {
    const row = visible(p,text(input.id));
    if (!['Task','WorkLog'].includes(row.type)) fail(400,'请选择年度任务或日报');
    const {records, actor, originalIds, actions, revision} = editable(p,row);
    if (input.revision!==revision) fail(409,'状态已经更新，请重新打开记录');
    const action = actions.find(a=>a.id===input.action);
    if (!action) fail(403,'当前岗位不能办理此操作');
    const note = text(input.note).trim();
    if (note.length>2000) fail(400,'办理说明请控制在 2000 字以内');
    const fields = Object.fromEntries(action.fields.map(f=>[f.key,note]));
    const next = runAction(records,row.id,action.id,fields,actor).records;
    const status = phase(next,row.id);
    const now = new Date().toISOString();
    db.prepare('INSERT OR REPLACE INTO updates VALUES(?,?,?)').run(row.id,revision+1,JSON.stringify(next.filter(r=>!originalIds.has(r.id))));
    db.prepare('UPDATE records SET status=?,json=? WHERE id=?').run(status,JSON.stringify(next.find(r=>r.id===row.id)),row.id);
    db.prepare('INSERT INTO events(unit,object,actor,role,action,at,state,note) VALUES(?,?,?,?,?,?,?,?)')
      .run(row.id,row.id,p.id,p.role,action.id,now,status,note);
    return detail(p,row.id);
  }

  // 岗位流程使用独立的业务起点。账号只能办理本岗位场景，不能传入执行人或任意业务快照。
  function flow(p, id, input) {
    const row = db.prepare('SELECT * FROM cases WHERE role=? AND action=?').get(p.role,id);
    if (!row) fail(404,'找不到当前岗位可办理的流程');
    const previous = db.prepare('SELECT result FROM completions WHERE person=? AND action=?').get(p.id,id);
    const base = {id,title:row.title,name:row.name,status:row.status,history:[],actions:[]};
    if (previous) return {...base,...JSON.parse(previous.result)};
    const {source,id:targetId,user,input:values,signedPriceFile} = JSON.parse(gunzipSync(row.payload));
    const target = source.find(r=>r.id===targetId);
    const action = getActions(target,source,user).find(a=>a.id===id && a.enabled);
    if (!action || user.role!==p.role || !canRead(user,target,source) || !canRun(user,target,source,id,values))
      fail(403,'当前岗位或业务状态不能办理这项操作');
    const fields = action.fields.filter(f=>['reason','evidence'].includes(f.key) && typeof values?.[f.key]==='string');
    const description = [catalog.classes[row.type]?.name, row.status, '办理后为'+row.expected].join(' · ');
    const note = text(values?.[fields[0]?.key]);
    if (!input) return {...base,description,note,actions:[{id,label:row.name,fields:fields.slice(0,1)}]};
    if (input.action!==id) fail(400,'请核对办理动作');
    const useNote = fields.length && typeof input.note==='string' ? input.note.trim() : note;
    if (useNote.length>2000) fail(400,'办理说明请控制在 2000 字以内');
    const data = fields.length ? {...values,[fields[0].key]:useNote} : values;
    const {records} = runAction(source,targetId,id,data,user,signedPriceFile);
    const status = phase(records,targetId);
    if (status!==row.expected) fail(409,'办理结果与当前流程不一致，请核对业务状态');
    const added = [...new Set(records.slice(source.length).map(r=>catalog.classes[r.type]?.name).filter(Boolean))];
    const at = new Date().toISOString();
    const result = {status,description:added.length ? '已形成'+added.join('、') : row.name+'已办理',
      history:[{at,actor:p.alias,action:row.name,state:status,note:useNote}]};
    db.prepare('INSERT INTO completions VALUES(?,?,?,?)').run(p.id,id,at,JSON.stringify(result));
    return {...base,...result};
  }
  return {
    eligible:user=>!!user && !!profile(user),
    list:(user,params)=>listing(profileOf(user),params),
    detail:(user,id,isFlow)=>isFlow ? flow(profileOf(user),id) : detail(profileOf(user),id),
    submit(user,input) {
      const p = profileOf(user);
      if (!text(input?.id)) fail(400,'请选择要办理的事项');
      return transaction(()=>input.section==='flows' ? flow(p,input.id,input) : handleTask(p,input));
    },
    close:()=>db.close()
  };
}

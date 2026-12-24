import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../../server/index.mjs';
import { seedRecords } from '../../../server/fixtures/seed.mjs';
import { returningUserPage } from '../fixtures/returning-user.mjs';

test('现有账号从导航进入年度业务，岗位隔离、翻页、办理和正式档案互不影响', {timeout:35000}, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'annual-'));
  const annualFile = join(folder, 'annual.sqlite');
  const db = new DatabaseSync(annualFile);
  db.exec(`PRAGMA user_version=1;
    CREATE TABLE role_assignments(person,details,department);
    CREATE TABLE records(id,type,title,status,json);
    CREATE TABLE catalog(id,type,name,owner,department,project,lead,stamp,hours);
    CREATE TABLE updates(id PRIMARY KEY,revision,snapshot);
    CREATE TABLE events(id INTEGER PRIMARY KEY,unit,object,actor,role,action,at,state,note);`);
  const person = createHash('sha256').update('role:PERSON-MANAGER').digest('hex').slice(0,24);
  const actor = {id:person,role:'manager',alias:'项目负责人',managementOrgId:null};
  db.prepare('INSERT INTO role_assignments VALUES(?,?,?)').run(person,JSON.stringify(actor),'');
  const add = db.prepare('INSERT INTO records VALUES(?,?,?,?,?)');
  for (const r of seedRecords().filter(item=>item.type==='ControlledConcept')) {
    add.run(r.id,r.type,r.data.nameZh,'',JSON.stringify(r));
  }
  for (let i=0;i<=17;i++) {
    const id = 'annual-'+i;
    const owner = i ? person : 'other';
    const title = '设备复核 '+i;
    add.run(id,'Task',title,'草稿',JSON.stringify({id,type:'Task',version:1,
      data:{nameZh:title,ownedBy:owner,entityId:id,isSynthetic:true,
        currentStatus:'STATUS-DRAFT'}}));
    db.prepare("INSERT INTO catalog VALUES(?,'Task','任务',?,'','','','2026-09-01',4)").run(id,owner);
  }
  db.close();
  const password = randomBytes(18).toString('base64url');
  const app = createApp({filename:':memory:',annualFile,seed:seedRecords,initialPassword:password});
  const original = app.store.records();
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const browser = await chromium.launch({channel:process.env.RD_NEXUS_BROWSER_CHANNEL});
  t.after(async () => { await browser.close(); await app.close(); rmSync(folder,{recursive:true}); });
  const page = await returningUserPage(browser,app);
  page.setDefaultTimeout(6000);
  const button = name => page.getByRole('button',{name,exact:true});
  const origin = 'http://127.0.0.1:'+app.server.address().port;
  assert.equal((await page.request.get(origin+'/api/annual')).status(),401);
  await page.goto(origin);
  await page.getByLabel('账号',{exact:true}).fill('manager');
  await page.getByLabel('密码',{exact:true}).fill(password);
  await button('登录').click();
  await button('年度业务').click();
  await page.getByText('共 17 项',{exact:true}).waitFor();
  assert.equal((await page.request.get(origin+'/api/annual?id=annual-0')).status(),404);
  await button('下一页').click();
  await page.getByText('2 / 2',{exact:false}).waitFor();
  assert.equal(await page.locator('.annual-row').count(),1);
  await page.locator('.annual-row').click();
  await button('开始任务').click();
  await page.getByText('开始任务已办理').waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('进行中',{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.locator('.annual').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
  assert.deepEqual(app.store.records(),original);
});

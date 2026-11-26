import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { createApp } from '../../server/index.mjs';
import { seedRecords } from '../../server/seed.mjs';
import { passwordCredentials } from '../../server/store.mjs';
import { shanghaiDate } from '../../server/time.mjs';

test('合同经办人登记原件价格，只读员工核对报价差额并从申报详情回查通知期限', { timeout: 75_000 }, async t => {
  const password = randomBytes(18).toString('base64url');
  const today = shanghaiDate();
  const filename = '报价与签约价格核对样表.xlsx';
  const items = [
    { name: '计算节点', lineId: 'REC-QUOTE-LINE-001', obligationId: 'OBLIGATION-NODE', quantity: 2, unit: '台', quoted: 12000, signed: 11500, tax: '含税' },
    { name: '部署服务', lineId: 'QUOTE-SERVICE', obligationId: 'OBLIGATION-SERVICE', quantity: 1, unit: '项', quoted: 3600, signed: 3600, tax: '不含税' },
  ];
  const seed = () => {
    const records = seedRecords();
    const patch = (type, data) => {
      const record = records.find(item => item.type === type);
      Object.assign(record.data, data);
      return record;
    };
    patch('Quote', { nameZh: '设备报价', hasCustomer: ['ORG-HUASU'], currentStatus: 'STATUS-APPROVED' }).frozen = true;
    const contract = patch('Contract', { nameZh: '一期合同', hasCustomer: ['ORG-HUASU'] });
    const quoteLine = records.find(row => row.id === items[0].lineId);
    const obligation = patch('ContractObligation', { nameZh: '计算节点', quantity: 1, unitCode: '台' });
    const copy = (record, id, data) => ({ ...record, id, data: { ...record.data, entityId: id, ...data } });
    records.push({ ...copy(contract, 'CONTRACT-SECOND', { nameZh: '二期合同', currentStatus: 'STATUS-EFFECTIVE' }), frozen: true },
      copy(contract, 'CONTRACT-PRIVATE', { nameZh: '内部谈判合同', securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' }));
    for (const item of items) {
      const data = { nameZh: item.name, quantity: item.quantity, unitCode: item.unit };
      const quoted = { ...data, unitPrice: item.quoted, amount: item.quoted * item.quantity, currency: 'CNY', taxBasis: '含税' };
      if (item.lineId === quoteLine.id) Object.assign(quoteLine.data, quoted);
      else records.push(copy(quoteLine, item.lineId, quoted));
      records.push(copy(obligation, item.obligationId, { ...data, obligationOf: 'CONTRACT-SECOND', ownedBy: 'PERSON-MANAGER' }));
    }
    patch('Document', { nameZh: '模拟签约清单', aboutEntity: ['CONTRACT-SECOND'], ownedBy: 'PERSON-MANAGER' });
    const program = patch('FundingProgram', { nameZh: '技术成果申报批次', programDeadline: today, plannedEnd: '2090-12-31' });
    const application = patch('ApplicationCase', { nameZh: '成果奖励申请', applicationSubject: program.id, internalDueOn: today });
    const source = id => records.find(item => item.id === id);
    const yesterday = shanghaiDate(Date.now() - 86_400_000);
    records.push(copy(source('PERSON-CHEN'), 'PILOT-WANG', { nameZh: '小王' }),
      copy(source('STATUS-DRAFT'), 'READY-TO-FILE', { nameZh: '待提交' }),
      copy(program, 'FUND-WANG', { nameZh: '人才培养资金批次', programDeadline: yesterday }),
      copy(source('DOC-012-2'), 'MATERIAL-WANG', { nameZh: '人才培养资金申报书定稿' }),
      copy(application, 'APP-WANG', { nameZh: '人才培养资金申请', applicationSubject: 'FUND-WANG', ownedBy: 'PILOT-WANG', applicationKind: '资金荣誉',
        internalDueOn: yesterday, currentStatus: 'READY-TO-FILE', supportedBy: ['MATERIAL-WANG'] }));
    return records;
  };
  const app = createApp({ filename: ':memory:', seed, initialPassword: password });
  t.after(() => app.close());
  app.store.saveAccount({ username: 'pilot.wang', name: '小王', role: 'member', personId: 'PILOT-WANG', active: true, expiresAt: null, managementOrgId: null }, await passwordCredentials(password));
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  const browser = await chromium.launch({ channel: process.env.RD_NEXUS_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const moduleButton = name => page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name, exact: true });
  const toolbar = page.locator('.management-toolbar');
  const answer = page.locator('.aw-message-assistant').last();
  const login = async username => {
    await page.getByLabel('账号', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await button('登录').click();
  };
  await page.goto(origin);
  await login('manager');
  await moduleButton('知识与成果').click();
  await page.getByRole('tab', { name: /文档与报告/u }).click();
  await page.locator('tr[data-record-id="REC-DOCUMENT-001"]').getByRole('button', { name: '模拟签约清单', exact: true }).click();
  await page.getByRole('tab', { name: '证据附件' }).click();
  const chooser = page.waitForEvent('filechooser');
  await button('上传文件').click();
  await (await chooser).setFiles(resolve('docs', filename));
  await page.getByRole('link', { name: '下载 ' + filename, exact: true }).waitFor();
  for (const item of items) {
    await moduleButton('客户与经营').click();
    await page.getByRole('tab', { name: /合同与义务/u }).click();
    await page.locator('tr[data-record-id="' + item.obligationId + '"]').getByRole('button', { name: item.name, exact: true }).click();
    await page.getByRole('tab', { name: '办理操作' }).click();
    const action = page.locator('.operation-grid > div').filter({ has: page.getByRole('heading', { name: '登记签约价格' }) });
    await action.getByRole('button', { name: '开始办理' }).click();
    const form = page.getByRole('dialog', { name: '登记签约价格' });
    await form.getByRole('combobox', { name: /对应报价明细/u }).selectOption(item.lineId);
    await form.getByRole('combobox', { name: /签约原件/u }).selectOption({ label: '模拟签约清单 · ' + filename });
    await form.getByLabel(/签约单价/u).fill(String(item.signed));
    await form.getByLabel(/币种/u).fill('CNY');
    await form.getByRole('combobox', { name: /税口径/u }).selectOption(item.tax);
    await form.getByLabel(/计价单位/u).fill(item.unit);
    await form.getByRole('button', { name: '登记签约价格' }).click();
    await form.waitFor({ state: 'hidden' });
  }
  await button('退出登录').click();
  await login('viewer');
  await moduleButton('客户与经营').waitFor();
  assert.equal(await page.locator('.toast').count(), 0);
  await moduleButton('客户与经营').click();
  await page.getByRole('tab', { name: /^报价/u }).click();
  await toolbar.getByRole('button', { name: '核对合同与报价' }).click();
  await page.getByRole('combobox', { name: '报价', exact: true }).selectOption('REC-QUOTE-001');
  const partner = page.getByRole('combobox', { name: '对照合同', exact: true });
  await partner.waitFor();
  assert.equal(await partner.inputValue(), '');
  assert.equal(await partner.getByRole('option', { name: /内部谈判合同/u }).count(), 0);
  assert.ok(await button('开始核对').isDisabled());
  await partner.selectOption('CONTRACT-SECOND');
  await button('开始核对').click();
  await answer.getByText(/金额差额 -1000\.00 CNY/u).first().waitFor();
  const comparison = await answer.innerText();
  assert.match(comparison, /报价单价 12000 CNY\/台（含税），签约单价 11500 CNY\/台（含税）/u);
  assert.match(comparison, /报价金额 24000\.00，签约金额 23000\.00/u);
  assert.match(comparison, /待核对[\s\S]*3600 CNY\/项（不含税）.*税口径不一致/u);
  await page.locator('.aw-thread-list').getByRole('button', { name: /设备报价 · 二期合同/u }).waitFor();
  assert.doesNotMatch(await answer.innerText(), /一期合同|内部谈判合同/u);
  await answer.getByText(/引用资料 ·/u).click();
  await answer.getByRole('button', { name: /模拟签约清单/u }).click();
  await page.getByRole('tab', { name: '证据附件' }).click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载 ' + filename, exact: true }).click();
  assert.deepEqual(await readFile(await (await downloaded).path()), await readFile(resolve('docs', filename)));
  await page.goBack();
  await page.getByRole('heading', { name: '核对合同与报价' }).waitFor();
  await button('返回报价').click();
  await page.locator('tr[data-record-id="REC-QUOTE-001"]').getByRole('button', { name: '设备报价', exact: true }).click();
  await button('核对合同与报价').click();
  await answer.getByText(/金额差额 -1000\.00 CNY/u).first().waitFor();
  assert.equal(await partner.inputValue(), 'CONTRACT-SECOND');
  assert.equal(await page.getByRole('combobox', { name: '报价', exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await partner.isVisible());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.setViewportSize({ width: 1280, height: 720 });
  const quote = app.store.records().find(record => record.id === 'REC-QUOTE-001');
  app.store.save([{ ...quote, data: { ...quote.data, securityLevel: 'restricted', ownedBy: 'PERSON-ADMIN' } }]);
  await button('刷新历史对话').click();
  await page.locator('.aw-messages').getByRole('alert').waitFor();
  assert.equal(await answer.count(), 0);

  await moduleButton('客户与经营').click();
  await page.getByRole('tab', { name: /资金与荣誉计划/u }).click();
  await page.getByRole('columnheader', { name: /申报截止日期/u }).waitFor();
  const programRow = page.getByRole('row').filter({ has: button('技术成果申报批次') });
  assert.match(await programRow.innerText(), new RegExp(today, 'u'));
  assert.doesNotMatch(await programRow.innerText(), /2090-12-31/u);
  await moduleButton('知识与成果').click();
  await page.getByRole('tab', { name: /成果申报/u }).click();
  const filingRow = page.getByRole('row').filter({ has: button('成果奖励申请') });
  const deadlineEntry = filingRow.getByRole('button', { name: '查看申报期限' });
  const materialsEntry = filingRow.getByRole('button', { name: '核对申报材料' });
  await materialsEntry.waitFor();
  assert.equal((await deadlineEntry.boundingBox()).y, (await materialsEntry.boundingBox()).y);
  await page.setViewportSize({ width: 320, height: 568 });
  const mobileDeadline = await deadlineEntry.boundingBox();
  const mobileMaterials = await materialsEntry.boundingBox();
  assert.equal(mobileDeadline.x, mobileMaterials.x);
  assert.ok(mobileMaterials.y >= mobileDeadline.y + mobileDeadline.height);
  await materialsEntry.click();
  await page.getByRole('heading', { level: 1, name: '核对申报材料' }).waitFor();
  await page.goBack();
  await page.setViewportSize({ width: 1280, height: 720 });
  await toolbar.getByRole('button', { name: '查看申报期限' }).click();
  await button('查询期限').click();
  await answer.getByText(/成果奖励申请/u).first().waitFor();
  await button('返回成果申报').click();
  await button('成果奖励申请').click();
  await button('查看申报期限').click();
  await button('查询期限').click();
  await answer.getByText(/批次.*截止/u).first().waitFor();
  assert.match(await answer.innerText(), new RegExp(today, 'u'));
  await answer.getByRole('button', { name: /技术成果申报批次/u }).click();
  await page.getByRole('heading', { name: '技术成果申报批次', exact: true }).waitFor();

  await button('退出登录').click();
  await login('manager');
  await moduleButton('知识与成果').click();
  await page.getByRole('tab', { name: /成果申报/u }).click();
  await button('人才培养资金申请').click();
  await page.getByRole('tab', { name: '办理操作' }).click();
  const submit = page.locator('.operation-grid > div').filter({ has: page.getByRole('heading', { name: '登记外部提交与接收凭据' }) });
  await submit.getByRole('button', { name: '开始办理' }).click();
  const receipt = page.getByRole('dialog', { name: '登记外部提交与接收凭据' });
  await receipt.getByLabel(/接收凭据编号/u).fill('SL-PILOT-01');
  await receipt.getByRole('checkbox', { name: /人才培养资金申报书定稿/u }).check();
  await receipt.getByLabel(/办理说明与证据/u).fill('主管部门已出具受理回执。');
  await receipt.getByRole('button', { name: '登记外部提交与接收凭据' }).click();
  await receipt.waitFor({ state: 'hidden' });
  await button('退出登录').click();
  await login('pilot.wang');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /我的待办/u }).click();
  const followUp = page.getByRole('row').filter({ has: button('人才培养资金申请') });
  await followUp.getByRole('button', { name: '跟进主办方办理进度' }).waitFor();
  assert.equal(await followUp.count(), 1);
  assert.doesNotMatch(await followUp.innerText(), /逾期|登记外部提交/u);
  await followUp.getByRole('button', { name: '跟进主办方办理进度' }).click();
  await page.getByRole('heading', { name: '人才培养资金申请', exact: true }).waitFor();
  await button('查看申报期限').click();
  await button('查询期限').click();
  await answer.getByText(/回执编号 SL-PILOT-01/u).first().waitFor();
  assert.match(await answer.innerText(), /跟进主办方办理进度/u);
  assert.doesNotMatch(await answer.innerText(), /批次申报截止|逾期 [0-9]+ 天/u);
  assert.deepEqual(errors, []);
});

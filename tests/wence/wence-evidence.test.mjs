import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../../server/index.mjs';
import { passwordCredentials } from '../../server/storage/store.mjs';

const row = (id, type, data) => ({ id, type, version: 1, data: { entityId: id, nameZh: id, ...data } });
const parentTitle = '提交回执原件';
const versionTitle = '本轮补正通知';
const versionAttachmentQuestion = '这份说明的原件上传到了文档还是版本？';

test('问策引用保留实际附件下载，追问复用原出处，撤权后失效', async t => {
  const password = randomBytes(18).toString('base64url');
  const app = createApp({ filename: ':memory:', initialPassword: password,
    initialAdmin: { username: 'evidence-admin', name: '隔离库管理员' },
    wenceRuntimeOptions: { run: async ({ input, tools }) => {
      const detail = tools.find(tool => tool.name === 'read_center_record');
      if (input.问题 === versionAttachmentQuestion) {
        const parent = await detail.execute({ id: 'software-document' }, { callId: 'parent-files' });
        const version = await detail.execute({ id: 'software-version' }, { callId: 'version-files' });
        assert.deepEqual(parent.attachments, []);
        assert.deepEqual(parent.versionAttachments, [{ id: version.id, title: version.title, version: '1.0', attachments: version.attachments }]);
        assert.equal(version.attachments[0].name, '软件功能说明 1.0.txt');
        assert.equal((await detail.execute({ id: 'private-software-version' }, { callId: 'private-files' })).found, false);
        return { value: { message: '附件登记在第 1 版。', referenceIds: [version.id] } };
      }
      if (input.问题 === '这份原件还在哪里下载？') {
        const reference = input.对话.at(-1).references[0];
        const result = await detail.execute({ id: reference.id }, { callId: 'prior-evidence' });
        return { value: { message: result.title, referenceIds: [reference.id] } };
      }
      const lookup = tools.find(tool => tool.name === 'search_center_knowledge');
      const hits = await lookup.execute({ query: input.问题 }, { callId: 'evidence-search' });
      const id = input.问题 === parentTitle ? 'document-parent' : 'notice-version';
      const sameRecord = hits.filter(hit => hit.id === id);
      assert.ok(sameRecord.some(hit => hit.downloadUrl));
      assert.ok(sameRecord.some(hit => !hit.downloadUrl));
      const record = await detail.execute({ id }, { callId: 'evidence-record' });
      return { value: { message: record.title, referenceIds: [id] } };
    } },
  });
  t.after(() => app.close());
  app.store.save([
    row('rd-center', 'OrganizationalUnit', { nameZh: '研发中心' }),
    row('rd-ip', 'OrganizationalUnit', { nameZh: '知识产权部', orgUnitOf: 'rd-center' }),
    row('ip-officer', 'Person', { businessCode: 'A02148', belongsToOrg: ['rd-ip'] }),
    row('ip-position', 'Position', { nameZh: '经理' }),
    row('ip-employment', 'Employment', { assignmentAgent: 'ip-officer', employmentUnit: 'rd-ip',
      holdsPosition: 'ip-position', effectiveFrom: '2024-01-01' }),
    row('application', 'ApplicationCase', { nameZh: '内存库知识产权申报', ownedBy: 'ip-officer',
      supportedBy: ['document-version', 'notice-version', 'software-version', 'private-software-version'] }),
    row('document-parent', 'Document', { nameZh: parentTitle }),
    row('document-version', 'DocumentVersion', { nameZh: '已登记回执版本',
      documentVersionOf: 'document-parent', aboutEntity: ['application'] }),
    row('notice-version', 'DocumentVersion', { nameZh: versionTitle, aboutEntity: ['application'] }),
    row('software-document', 'Document', { nameZh: '软件功能说明', aboutEntity: ['application'] }),
    row('software-version', 'DocumentVersion', { nameZh: '软件功能说明 1.0', versionLabel: '1.0',
      documentVersionOf: 'software-document', aboutEntity: ['application'] }),
    row('private-software-version', 'DocumentVersion', { nameZh: '另一人保管的修订', versionLabel: '2.0',
      documentVersionOf: 'software-document', aboutEntity: ['application'], securityLevel: 'restricted', ownedBy: 'other-person' }),
  ]);
  const insert = app.store.db.prepare('INSERT INTO files (id,recordId,name,mediaType,size,sha256,createdAt,createdBy,content) VALUES (?,?,?,?,?,?,?,?,?)');
  const attachFixture = (recordId, title) => {
    const id = randomUUID();
    const body = `${title}：说明应标明同一版本号。`;
    const content = Buffer.from(body, 'utf8');
    const hash = createHash('sha256').update(content).digest('hex');
    insert.run(id, recordId, title + '.txt', 'text/plain', content.length, hash,
      new Date().toISOString(), 'evidence-admin', content);
    return { id, title, body, recordId };
  };
  const originals = [attachFixture('document-parent', parentTitle), attachFixture('notice-version', versionTitle)];
  const software = attachFixture('software-version', '软件功能说明 1.0');
  const privateSoftware = attachFixture('private-software-version', '另一人保管的修订');
  const { salt, hash } = await passwordCredentials(password);
  app.store.db.prepare('INSERT INTO users (username,name,role,personId,salt,hash,managementOrgId) VALUES (?,?,?,?,?,?,?)')
    .run('evidence-officer', '隔离库知识产权经理', 'manager', 'ip-officer', salt, hash, 'rd-ip');
  await new Promise(ready => app.server.listen(0, '127.0.0.1', ready));
  const origin = 'http://127.0.0.1:' + app.server.address().port;
  let cookie = '';
  const request = (path, body) => fetch(origin + '/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const login = await request('login', { username: 'evidence-officer', password });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie').split(';')[0];
  const threads = new Map();
  const chat = async (message, threadId) => {
    const response = await request('wence/chat', { message, threadId, requestId: randomUUID() });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).thread;
  };
  for (const { id, title, body, recordId } of originals) {
    const thread = await chat(title);
    threads.set(recordId, thread.id);
    const reference = thread.messages.at(-1).references[0];
    assert.equal(reference.id, recordId);
    assert.equal(reference.downloadUrl, '/api/files/' + id);
    const file = await request('files/' + id);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), body);
    const followup = await chat('这份原件还在哪里下载？', thread.id);
    assert.equal(followup.messages.at(-1).references[0].downloadUrl, reference.downloadUrl);
  }
  const attachmentLocation = await chat(versionAttachmentQuestion);
  assert.equal(attachmentLocation.messages.at(-1).references[0].downloadUrl, '/api/files/' + software.id);
  assert.equal((await request('files/' + privateSoftware.id)).status, 404);
  const parent = app.store.records().find(record => record.id === 'document-parent');
  app.store.save([{ ...parent, data: { ...parent.data, securityLevel: 'restricted', ownedBy: 'other-person' } }]);
  assert.equal((await request('files/' + originals[0].id)).status, 404);
  const history = await request('wence?threadId=' + threads.get('document-parent'));
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).thread.messages, []);
});

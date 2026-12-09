import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { createSkillHubImporter, prepareSkillHubPackage } from '../../server/skills/skillhub-import.ts';

const markdown = '---\r\nname: delivery-check\r\ndescription: >\r\n  核对交付条件。\r\nmetadata:\r\n  version: "v1.0"\r\n---\r\n第一步：打开需求原文。\r\n';

test('维护服务预览时原文件字节只装入根目录 SKILL.md', async () => {
  const seen = [];
  const importer = createSkillHubImporter(async (role, path, method, form) => {
    const zip = form.get('file');
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    seen.push({ role, method, path, filename: zip.name, files });
    return {
      name: 'delivery-check', displayName: '交付检查', description: '核对交付条件。', version: 'v1.0',
    };
  });
  const preview = await importer.preview(Buffer.from(markdown, 'utf8'));
  assert.deepEqual(preview, { name: 'delivery-check', displayName: '交付检查', description: '核对交付条件。', version: 'v1.0' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].path, '/api/web/skills/package-preview');
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].role, 'maintainer');
  assert.equal(seen[0].filename, 'delivery-check.zip');
  assert.deepEqual(Object.keys(seen[0].files), ['SKILL.md']);
  assert.deepEqual(Buffer.from(seen[0].files['SKILL.md']), Buffer.from(markdown, 'utf8'));
});

test('验证 YAML、标识、用途、可选版本及原件编码，允许上游自动赋版本', () => {
  const withoutVersion = '---\nname: delivery-check\ndescription: 核对交付物\n---\n正文';
  assert.equal(prepareSkillHubPackage(withoutVersion).name, 'delivery-check');
  for (const input of [withoutVersion.replace('name:', 'name: duplicate\nname:'), withoutVersion.replace('delivery-check', '../bad'),
    withoutVersion.replace('description: 核对交付物', 'description: " "'), withoutVersion.slice(3),
    withoutVersion.replace('description:', 'version: "../bad"\ndescription:'), new Uint8Array([0xff])]) {
    assert.throws(() => prepareSkillHubPackage(input), { status: 400 });
  }
});

test('拒绝未授权、错包与错误的上游预览响应', async () => {
  const denied = createSkillHubImporter(async () => { throw Object.assign(new Error('无权预览'), { status: 403 }); });
  await assert.rejects(denied.preview(markdown), { status: 403 });
  for (const data of [null, { name: 'different' }, { code: 401 }]) {
    const importer = createSkillHubImporter(async () => data);
    await assert.rejects(importer.preview(markdown), { status: 502 });
  }
});

test('预览无版本文件保留注册中心返回的空版本', async () => {
  const source = '---\nname: delivery-check\ndescription: 核对交付\n---\n确认验收标准。';
  const data = { name: 'delivery-check', displayName: 'delivery-check', description: '核对交付', version: null };
  const importer = createSkillHubImporter(async () => data);
  assert.deepEqual(await importer.preview(source), data);
});

import { registerRecordSources } from '../records/provenance.ts';
import { validateAll } from '../ontology/validate.mjs';

type InitialAdmin = { username?: string; name?: string };

export const accountUsernamePattern = /^[a-zA-Z0-9_.-]{3,40}$/;

export function workDatabaseBootstrap(input: InitialAdmin | undefined, password: unknown) {
  const username = input?.username ?? '';
  const name = input?.name?.trim() ?? '';
  if (typeof username !== 'string' || !accountUsernamePattern.test(username) || !name || name.length > 80) {
    throw new Error('首次启动请设置管理员的个人账号和姓名（RD_CENTER_ADMIN_USERNAME、RD_CENTER_ADMIN_NAME）');
  }
  if (typeof password !== 'string' || password.length < 10 || password.length > 200) {
    throw new Error('首次启动请设置10至200个字符的管理员密码（RD_CENTER_INITIAL_PASSWORD）');
  }
  const personId = `PERSON-${username}`;
  const now = new Date().toISOString();
  const user = { id: username, name, role: 'admin', personId };
  const foundations = [
    { id: 'STATUS-DRAFT', type: 'ControlledConcept', data: { entityId: 'STATUS-DRAFT', nameZh: '草稿' }, frozen: true },
    { id: personId, type: 'Person', data: { entityId: personId, nameZh: name, ownedBy: personId }, frozen: false },
  ].map(record => ({ ...record, archived: false, deleted: false, version: 1, createdAt: now, updatedAt: now }));
  const records = registerRecordSources([], foundations, { user, action: 'workspace.initialize' });
  validateAll(records);
  return { user, password, records };
}

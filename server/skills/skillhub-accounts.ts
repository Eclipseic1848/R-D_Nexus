import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

type Profile = { userId: string; displayName: string };
const nonceSize = 12, tagSize = 16;

export function createSkillHubAccounts({ db }: { db: DatabaseSync }, keyHex: string, origin: string) {
  if (typeof keyHex !== 'string' || !/^[0-9a-f]{64}$/iu.test(keyHex)) {
    throw new Error('SkillHub 连接密钥须为 64 位十六进制字符串');
  }
  const key = Buffer.from(keyHex, 'hex');
  const url = URL.parse(origin);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请配置 SkillHub 服务地址');
  }
  const instance = url.href.replace(/\/$/u, '');
  const binding = (username: string) => Buffer.from(JSON.stringify([instance, username]), 'utf8');
  const save = db.prepare(`INSERT INTO skillhub_accounts(username, origin, userId, displayName, credential) VALUES(?,?,?,?,?)
    ON CONFLICT(username) DO UPDATE SET origin=excluded.origin, userId=excluded.userId,
    displayName=excluded.displayName, credential=excluded.credential`);
  const readProfile = db.prepare('SELECT userId, displayName FROM skillhub_accounts WHERE username=? AND origin=?');
  const readToken = db.prepare('SELECT credential FROM skillhub_accounts WHERE username=? AND origin=?');
  const remove = db.prepare('DELETE FROM skillhub_accounts WHERE username=? AND origin=?');

  return {
    connect(username: string, { userId, displayName }: Profile, token: string): Profile {
      if (typeof token !== 'string' || !token.trim() || /[\r\n]/u.test(token)) {
        throw Object.assign(new Error('请输入 SkillHub 访问令牌'), { status: 400 });
      }
      const nonce = randomBytes(nonceSize);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(binding(username));
      const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
      save.run(username, instance, userId, displayName, Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]));
      return { userId, displayName };
    },
    profile(username: string): Profile | null {
      const row = readProfile.get(username, instance);
      return row ? { userId: String(row.userId), displayName: String(row.displayName) } : null;
    },
    token(username: string): string | null {
      const row = readToken.get(username, instance);
      if (!row) return null;
      const data = row.credential;
      try {
        if (!(data instanceof Uint8Array) || data.length <= nonceSize + tagSize) throw new Error();
        const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, nonceSize));
        cipher.setAAD(binding(username));
        cipher.setAuthTag(data.subarray(nonceSize, nonceSize + tagSize));
        return Buffer.concat([cipher.update(data.subarray(nonceSize + tagSize)), cipher.final()]).toString('utf8');
      } catch {
        throw Object.assign(new Error('无法读取当前 SkillHub 连接，请重新连接'), { status: 409 });
      }
    },
    disconnect(username: string): boolean {
      return remove.run(username, instance).changes > 0;
    },
  };
}

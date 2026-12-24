import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import nacl from 'tweetnacl';
import { testScope, type ModelTest, type Provider } from '../../shared/assistants/model-settings.ts';

export const keyNames = { deepseek: 'DEEPSEEK_API_KEY', qwen: 'DASHSCOPE_API_KEY' };
const memoryKeys = new WeakMap<DatabaseSync, Buffer>();

export function reject(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

export function createModelCredentials(db: DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS assistant_model_credentials (provider TEXT PRIMARY KEY, credential BLOB NOT NULL)');
  const row = db.prepare('SELECT credential FROM assistant_model_credentials WHERE provider=?');
  const filename = db.location();
  let master: Buffer | undefined;
  let transport: nacl.BoxKeyPair | undefined;
  const pair = () => transport ??= nacl.box.keyPair();

  // 仅在首次保存网页密钥时建立独立保护文件，不随工作库快照打包。
  function storageKey(create = false) {
    if (master) return master;
    if (!filename) {
      const key = memoryKeys.get(db) ?? randomBytes(32);
      memoryKeys.set(db, key);
      return key;
    }
    const path = filename + '.model-key';
    if (create && !existsSync(path) && !db.prepare('SELECT 1 FROM assistant_model_credentials LIMIT 1').get()) {
      writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true });
    }
    const key = readFileSync(path);
    if (key.length !== 32) reject(503, '请恢复本系统的模型密钥保护文件。');
    return master = key;
  }

  return {
    publicKey: () => Buffer.from(pair().publicKey).toString('base64'),
    open(test: ModelTest): string {
      try {
        const box = Buffer.from(test.sealed!, 'base64');
        const end = nacl.box.publicKeyLength + nacl.box.nonceLength;
        const body = nacl.box.open(box.subarray(end), box.subarray(nacl.box.publicKeyLength, end),
          box.subarray(0, nacl.box.publicKeyLength), pair().secretKey);
        if (body) {
          const [scope, key] = JSON.parse(Buffer.from(body).toString('utf8'));
          if (scope === testScope(test) && typeof key === 'string' && /^[!-~]{1,512}$/u.test(key)) return key;
        }
      } catch { /* 过期或损坏的封包不能用于测试和保存。 */ }
      reject(400, '无法读取新密钥，请核对 API Key 后重新测试连接。');
    },
    read(provider: Provider) {
      const saved = row.get(provider);
      if (!saved) return process.env[keyNames[provider]]?.trim();
      try {
        const data = Buffer.from(saved.credential as Uint8Array);
        const decipher = createDecipheriv('aes-256-gcm', storageKey(), data.subarray(0, 12));
        decipher.setAAD(Buffer.from(provider));
        decipher.setAuthTag(data.subarray(12, 28));
        return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
      } catch {
        reject(503, '无法读取已保存的模型密钥，请恢复匹配的密钥保护文件。');
      }
    },
    save(provider: Provider, value: string) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', storageKey(true), nonce);
      cipher.setAAD(Buffer.from(provider));
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      db.prepare('INSERT OR REPLACE INTO assistant_model_credentials VALUES (?,?)')
        .run(provider, Buffer.concat([nonce, cipher.getAuthTag(), encrypted]));
    },
  };
}

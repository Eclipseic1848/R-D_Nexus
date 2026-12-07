import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), 'utf8'));
const source = read('source-model.json');
const mapping = read('mapping.json');
const schemaBytes = readFileSync(new URL('../data/schema.json', import.meta.url));
if (createHash('sha256').update(schemaBytes).digest('hex') !== mapping.json_schema_sha256) {
  throw new Error('本体字典与结构规范版本不一致，请核对规范文件。');
}

export const catalog = {
  version: mapping.version,
  sourceVersion: mapping.source_version,
  groups: source.groups,
  applications: source.applications,
  scenes: source.scenes,
  classes: mapping.classes,
  relations: mapping.properties,
  attributes: mapping.attributes,
  effectiveSlots: mapping.effective_slots,
  collections: mapping.collections,
  schema: JSON.parse(schemaBytes.toString('utf8')),
  rules: read('rules.json'),
  prechecks: read('prechecks.json'),
};

export function isA(type, target) {
  while (Object.hasOwn(catalog.classes, type)) {
    if (type === target) return true;
    type = catalog.classes[type].parent;
  }
  return false;
}

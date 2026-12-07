import assert from 'node:assert/strict';
import { globSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('应用、Sites 和浏览器命令能发现各自全部功能目录的测试', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const all = readdirSync('tests', { recursive: true })
    .filter(file => file.endsWith('.test.mjs'))
    .map(file => 'tests/' + file.replaceAll('\\', '/')).sort();
  const browser = file => file.startsWith('tests/browser/');
  const sites = file => file.startsWith('tests/sites/');
  for (const [command, expected] of [
    ['test', all.filter(file => !browser(file) && !sites(file))],
    ['test:browser', all.filter(browser)],
    ['test:sites', all.filter(file => sites(file) || file === 'tests/sites-worker.test.mjs')],
  ]) {
    const patterns = scripts[command].match(/tests\/[^"\s]+/gu) ?? [];
    const found = patterns.flatMap(pattern => globSync(pattern));
    assert.deepEqual(found.map(file => file.replaceAll('\\', '/')).sort(), expected, command);
  }
});

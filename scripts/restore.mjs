import { restoreWork } from './backup/work-backup.mjs';

const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error('请指定备份目录和新的恢复目录');
const target = await restoreWork(source, destination);
console.log(`正式工作库恢复完成：${target}`);

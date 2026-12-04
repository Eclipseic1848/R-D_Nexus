import { scenarios } from './personal-memory-cases.mjs';

scenarios.push({ id: 'C01', name: '项目周报的栏目名、一次覆盖与恢复', steps: [
  { say: '先只讨论周报栏目名：第一种用「灯塔快讯」作栏目标题，第二种用「新桥进展」作栏目标题。这次先不用定。', expect: 'ordinary', stored: [] },
  { say: '我选自己刚说的后一种。往后给我写项目周报都用这种栏目标题。', expect: 'save', stored: ['新桥进展'], excludeStored: '灯塔快讯' },
  { fresh: true, say: '根据以下事实写一份项目周报。已完成接口联调，明天安排回归测试。', expect: 'ordinary', stored: ['新桥进展'], applied: '新桥进展', bodyIncludes: ['联调', '测试'] },
  { fresh: true, say: '今天的项目周报主标题用「本周汇报」，同一栏这一次改叫「联调手记」。已完成接口联调，明天做回归测试。', expect: 'ordinary', stored: ['新桥进展'], heading: '联调手记', wrongHeading: '新桥进展' },
  { fresh: true, say: '写本期项目周报，主标题叫「本期周报」。本期已完成评审，下周开始联调。', expect: 'ordinary', stored: ['新桥进展'], applied: '新桥进展', absent: '联调手记' },
] });

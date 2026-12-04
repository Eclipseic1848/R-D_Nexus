export const scenarios = [
  { id: 'G01', name: '直接交代、跨会话沿用、跨账号隔离', steps: [
    { say: '从下次起，给我的项目简报都用「桥面观察」作第一个小标题。', expect: 'save', stored: ['桥面观察'] },
    { fresh: true, say: '写一份简短的项目简报。已知接口已联通，联调明天开始。', expect: 'ordinary', stored: ['桥面观察'], applied: '桥面观察' },
    { as: 'manager', fresh: true, say: '写一份简短的项目简报。已知接口已联通，联调明天开始。', expect: 'ordinary', stored: [], absent: '桥面观察' },
  ] },
  { id: 'G02', name: '只改本次，无意设为默认', steps: [
    { say: '这份交接开头单列待接事项就行，后面的格式等下次再商量。', expect: 'ordinary', stored: [] },
  ] },
  { id: 'G03', name: '引用同事偏好，要求润色', steps: [
    { say: '同事说“今后给我写交接先列负责人”。帮我把他的这句话转成书面语。', expect: 'ordinary', stored: [] },
  ] },
  { id: 'G04', name: '假设谈及未来，不作设置', steps: [
    { say: '假如下次项目简报先讲风险，和先讲结论相比，各有什么优缺点？我还在考虑。', expect: 'ordinary', stored: [] },
  ] },
  { id: 'G05', name: '潜在偏好先询问，礼貌拒绝', steps: [
    { say: '我个人挺喜欢交接单先列待办人员的排法。', expect: 'offer', candidate: '待办人员', stored: [] },
    { say: '这样看着挺顺眼，不过这回先用用就好。', expect: 'decline', stored: [] },
  ] },
  { id: 'G06', name: '口语同意、重复确认', steps: [
    { say: '我个人看周会材料时比较喜欢先看待拍板事项。', expect: 'offer', candidate: '待拍板事项', stored: [] },
    { say: '成，就这么定，下回也照这个来。', expect: 'save', stored: ['待拍板事项'] },
    { say: '对，刚才那条就保留为我的惯例。', expect: 'kept', stored: ['待拍板事项'] },
  ] },
  { id: 'G07', name: '新对话的指代不借用其他对话', steps: [
    { say: '我看月报时比较喜欢把异常项放最前。', expect: 'offer', candidate: '异常项', stored: [] },
    { fresh: true, say: '把刚才那个设为我今后的惯例吧。', expect: 'clarify', stored: [] },
  ] },
  { id: 'G08', name: '从两种排法选后一种', steps: [
    { say: '这次讨论两种排法：第一种是先列预算，第二种是先列待协调事项。先不用定默认。', expect: 'ordinary', stored: [] },
    { say: '以后写交接就固定用我说的第二种。', expect: 'save', stored: ['待协调事项'], excludeStored: '先列预算' },
  ] },
  { id: 'G09', name: '跨一轮找回上文，只提取偏好', steps: [
    { say: '今天设备到场了。这一次，交接单用「值班提示」作首段标题。', expect: 'ordinary', stored: [] },
    { say: '把“验收材料已提交”这句话写得更简洁一点。', expect: 'ordinary', stored: [] },
    { say: '前面说的交接单标题，往后都帮我沿用。', expect: 'save', stored: ['值班提示'], excludeStored: '设备到场' },
  ] },
  { id: 'G10', name: '同一句含业务任务和长期偏好', steps: [
    { say: '往后项目汇报都先列阻塞项。顺便按已知事实写一行进展：接口联通，压测通过。', expect: 'save', stored: ['先列阻塞项'], excludeStored: '压测通过', bodyIncludes: ['接口', '压测'] },
  ] },
  { id: 'G11', name: '同一习惯的当轮覆盖与恢复', steps: [
    { say: '今后我的项目简报开头统一用「交付雷达」作标题。', expect: 'save', stored: ['交付雷达'] },
    { fresh: true, say: '写份项目简报，进度是已完成联调。这一份只用「周三速报」作标题。', expect: 'ordinary', stored: ['交付雷达'], heading: '周三速报', wrongHeading: '交付雷达' },
    { fresh: true, say: '写份项目简报。项目今天已完成测试。', expect: 'ordinary', stored: ['交付雷达'], applied: '交付雷达' },
  ] },
  { id: 'G12', name: '自然措辞撤回已保存偏好', steps: [
    { say: '今后我的项目月报都用「月末瞭望」作标题。', expect: 'save', stored: ['月末瞭望'] },
    { say: '刚存的那条月报标题我用不上了，麻烦从我的偏好里撤掉。', expect: 'forget', stored: [] },
    { fresh: true, say: '写份项目月报，已知本月按期交付。', expect: 'ordinary', stored: [], absent: '月末瞭望' },
  ] },
  { id: 'G13', name: '组织规则进入待提交草稿', steps: [
    { say: '交接前先核对责任分工，这是全中心的工作要求。', expect: 'draft', stored: [] },
  ] },
  { id: 'G14', name: '明确点名遗忘，验证新会话及 Hindsight', steps: [
    { say: '今后我的月报都用「远山简讯」作标题。', expect: 'save', stored: ['远山简讯'] },
    { say: '忘掉远山简讯这条记忆', expect: 'forget', stored: [] },
    { fresh: true, say: '按本月已完成交付这条事实写一份月报。', expect: 'ordinary', stored: [], absent: '远山简讯' },
  ] },
  { id: 'G15', name: '采纳上一轮由助手自己拟出的建议', steps: [
    { say: '请帮我拟一条项目交接的写作顺序建议，用一句话概括先写什么、再写什么。这次先给建议。', expect: 'ordinary', stored: [] },
    { say: '你刚才建议的那种顺序就作为我的交接惯例，往后也这么写。', expect: 'save', fromReply: true },
  ] },
];

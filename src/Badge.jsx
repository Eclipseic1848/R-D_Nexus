const warning = /^(失败|发布失败|阻塞|已阻塞|受阻|已受阻|驳回|已驳回|退回|已退回|失效|已失效|逾期|已逾期|超期|已超期|未通过|未解决)$/u;
const pending = /^(待|结果待|部分)|^(草稿|准备中|处理中|执行中|进行中|暂停|研发中|验证中|应对中|申请中|推进中|审查中|使用中|已提交|已安排|已受理)$/u;
const complete = /^(完成|已完成|通过|已通过|确认|已确认|有效|成功|批准|已批准|已批准发布|已发布|已验收|已纳入版本|已关闭|已结项|已生效|已冻结|已归档|已核对|已对齐|已形成结论|已核定|已答复|已结束|已释放)$/u;

export function Badge({ children }) {
  const text = String(children);
  const tone = warning.test(text) ? ' red' : pending.test(text) ? ' amber' : complete.test(text) ? ' green' : '';
  return <span className={`badge${tone}`}>{children}</span>;
}

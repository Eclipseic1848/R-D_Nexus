const actionNames = {
  'record.create': '新建档案',
  'record.update': '更新档案',
  'record.archive': '归档对象',
  'record.delete': '删除记录',
  'record.restore': '恢复记录',
  'assistant.confirm': '执行智能体提案',
  'assistant.model.run': '助手模型调用',
  'file.upload': '上传附件',
  'file.download': '下载附件',
  'account.create': '创建账户',
  'account.update': '更新账户授权',
  'account.password.change': '修改密码',
  'account.password.reset': '重置密码',
  login: '登录',
  logout: '退出登录',
  create: '新建档案',
  update: '更新档案',
  archive: '归档对象',
  import: '导入档案',
  export: '导出档案',
  upload: '上传附件',
  file_upload: '上传附件',
};

export function auditActionName(item, workflows = []) {
  return item.actionLabel || workflows.find(action => action.id === item.action)?.label
    || (Object.hasOwn(actionNames, item.action) ? actionNames[item.action] : item.action)
    || item.label || item.data?.nameZh || '业务操作';
}

export function storedFailureClass(detail) {
  return /，失败分类 (输出格式|运行预算|状态冲突|模型服务暂时异常|模型执行|服务不可用|超时|未分类)(?:，|$)/u.exec(detail)?.[1];
}

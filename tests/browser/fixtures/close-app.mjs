// 浏览器测试结束时主动关闭本地夹具的套接字，避免关闭顺序让 HTTP 服务等待浏览器。
export function closeBrowserApp(app) {
  const closed = app.close();
  app.server.closeAllConnections();
  return closed;
}

import { Component } from 'react';

export class WorkspaceErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="panel content-panel" role="alert">
      <h2>暂时无法打开这个页面</h2>
      <p>重新加载后可继续办理。</p>
      <div className="button-row">
        <button type="button" className="primary" onClick={() => window.location.reload()}>重新加载页面</button>
        <button type="button" onClick={this.props.back}>返回需求池</button>
      </div>
    </section>;
  }
}

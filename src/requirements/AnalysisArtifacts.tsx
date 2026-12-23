import { useEffect, useRef, useState } from 'react';
import { Download, Eye, FileSpreadsheet, FileText, Presentation } from 'lucide-react';
import { getApi } from '../api/api.js';
import { DetailDialog } from '../components/DetailDialog.js';
import './analysis-artifacts.css';

const formats = { pdf: 'PDF', pptx: 'PPT', docx: 'Word', xlsx: 'Excel' };
export const templates = { full: '完整评估', brief: '汇报摘要' };
type Format = keyof typeof formats;
type Template = keyof typeof templates;
type Artifact = {
  id: string; name: string; downloadUrl: string; format: Format; version: number; size: number;
  analysisTurn?: number; options?: { template?: Template };
};
type Page = { title?: string; lines?: string[]; rows?: (string | number | null)[][] };

export function MoreFormats({ busy, turn, onExport }: {
  busy: boolean; turn?: number; onExport: (format: Format, turn: number | undefined, template: Template) => void;
}) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<Format>('pdf');
  const [template, setTemplate] = useState<Template>('full');
  return <>
    <button type="button" aria-haspopup="dialog" disabled={busy} onClick={() => setOpen(true)}>更多格式</button>
    {open && <DetailDialog title={turn == null ? '导出当前评估' : turn ? '导出第 ' + turn + ' 轮评估' : '导出旧会话留存版'}
      onDismiss={() => setOpen(false)}>
      <div className="analysis-export-options">
        <label>文件格式<select value={format} onChange={event => setFormat(event.target.value as Format)}>
          {Object.entries(formats).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <label>内容模板<select value={template} onChange={event => setTemplate(event.target.value as Template)}>
          {Object.entries(templates).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select></label>
        <p>{template === 'brief' ? '重点列出需求范围、验收条件、承接判断和待确认事项。' : '逐项列出评估详情，附上已有的投入依据和原文出处。'}</p>
        <button type="button" className="primary" disabled={busy} onClick={() => {
          setOpen(false);
          onExport(format, turn, template);
        }}><Download size={16} />生成并下载 {formats[format]}</button>
      </div>
    </DetailDialog>}
  </>;
}

function Preview({ file, close, download }: { file: Artifact; close: () => void; download: () => void }) {
  const [pages, setPages] = useState<Page[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    getApi(file.downloadUrl.slice('/api'.length) + '?preview=1', controller.signal)
      .then(result => { if (!controller.signal.aborted) setPages(result.pages); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [file.downloadUrl]);
  const page = pages[index];
  const unit = file.format === 'xlsx' ? '张工作表' : file.format === 'docx' ? '节' : '页';
  function turn(next: number) {
    setIndex(next);
    content.current?.scrollTo(0, 0);
  }
  return <DetailDialog title={file.name} label="成果预览" onDismiss={close}>
    <div className="artifact-actions">
      {page && <>
        <button type="button" disabled={!index} onClick={() => turn(index - 1)}>上一{unit[0]}</button>
        <span aria-live="polite">第 {index + 1} / {pages.length} {unit}</span>
        <button type="button" disabled={index + 1 === pages.length} onClick={() => turn(index + 1)}>下一{unit[0]}</button>
      </>}
      <button type="button" className="primary" onClick={() => { close(); download(); }}><Download size={16} />下载文件</button>
    </div>
    {error ? <p role="alert">{error}</p> : !page ? <p role="status">正在读取文件…</p> :
      <div className="artifact-content" role="region" aria-label="文件内容" tabIndex={0} ref={content}>
        {page.title && <h3>{page.title}</h3>}
        {page.rows && <table>
          <thead><tr>{page.rows[0].map((cell, i) => <th key={i} scope="col">{cell}</th>)}</tr></thead>
          <tbody>{page.rows.slice(1).map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
        </table>}
        {page.lines && <p>{page.lines.join('\n')}</p>}
      </div>}
  </DetailDialog>;
}

export function AnalysisArtifact({ file, onDownload }: { file: Artifact; onDownload: (file: Artifact) => void }) {
  const [open, setOpen] = useState(false);
  const Icon = file.format === 'xlsx' ? FileSpreadsheet : file.format === 'pptx' ? Presentation : FileText;
  return <div className="analysis-artifact">
    <a className="rna-artifact" href={file.downloadUrl} download={file.name}
      onClick={event => { event.preventDefault(); onDownload(file); }}>
      <Icon size={20} aria-hidden="true" />
      <span>下载 {file.name}<small>第 {file.version} 版
        {file.analysisTurn != null && (file.analysisTurn ? ' · 第 ' + file.analysisTurn + ' 轮评估' : ' · 旧会话留存版')}
        {file.options?.template && ' · ' + templates[file.options.template]} · {Math.ceil(file.size / 1024)} KB</small></span>
      <Download size={16} aria-hidden="true" />
    </a>
    <button type="button" className="text-button" aria-haspopup="dialog" aria-label={'预览 ' + file.name}
      onClick={() => setOpen(true)}><Eye size={15} />预览</button>
    {open && <Preview file={file} close={() => setOpen(false)} download={() => onDownload(file)} />}
  </div>;
}

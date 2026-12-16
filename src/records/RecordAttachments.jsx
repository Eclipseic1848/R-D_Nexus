import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, FileText, Layers, Upload } from 'lucide-react';
import { api, dateText } from '../api/api';

const attachmentTypes = '.pdf,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.docx,.xlsx';

/**
 * @param {{
 *   record: {id: string, type?: string, version?: number, canEdit?: boolean, frozen?: boolean},
 *   removeFile?: (id: string) => Promise<void>,
 *   onUploaded?: () => void,
 *   renderFileStatus?: (file: {id: string, name: string}) => import('react').ReactNode,
 * }} props
 */
export function RecordAttachments({ record, removeFile, onUploaded, renderFileStatus }) {
  const picker = useRef(null);
  const heading = useRef(null);
  const confirm = useRef(null);
  const confirmTitle = useId();
  const [pendingFile, setPendingFile] = useState(null);
  const [files, setFiles] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [loadingError, setLoadingError] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [message, setMessage] = useState('');
  const [uploading, setUploading] = useState(false);
  useEffect(() => {
    let active = true;
    setLoadingError('');
    api('/records/' + encodeURIComponent(record.id) + '/files').then(result => {
      if (active) setFiles(result.files);
    }).catch(error => {
      if (active) setLoadingError(error.message);
    });
    return () => { active = false; };
  }, [record.id, record.version, attempt]);

  async function upload(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file || uploading) return;
    setUploadError(''); setMessage('');
    if (!file.size || file.size > 5 * 1024 * 1024) {
      setUploadError('请选择 5 MB 以内且有内容的文件。');
      return;
    }
    setUploading(true);
    try {
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('文件读取失败，请重新选择。'));
        reader.readAsDataURL(file);
      });
      const result = await api('/files', { recordId: record.id, name: file.name, mediaType: file.type || 'application/octet-stream', content });
      setFiles(current => current?.some(item => item.id === result.file.id) ? current : [...(current || []), result.file]);
      if (files === null) setAttempt(value => value + 1);
      setMessage(result.message);
      onUploaded?.();
    } catch (error) {
      setUploadError(error.message);
    } finally {
      setUploading(false);
    }
  }

  async function remove() {
    if (uploading || !pendingFile) return;
    setUploadError(''); setMessage(''); setUploading(true);
    try {
      await removeFile(pendingFile.id);
      confirm.current?.close();
      setFiles(current => current?.filter(item => item.id !== pendingFile.id) ?? null);
      setMessage('附件已移除');
      heading.current?.focus({ preventScroll: true });
    } catch (error) {
      confirm.current?.close();
      setUploadError(error.message);
    }
    finally { setUploading(false); }
  }

  return <>
    <div className="panel-title">
      <div><h2 ref={heading} tabIndex={-1}>证据与文件</h2></div>
      {record.canEdit && !record.frozen && <>
        <button type="button" data-tour={onUploaded ? 'knowledge-upload' : undefined} disabled={uploading} onClick={() => picker.current.click()}>
          <Upload size={16} aria-hidden="true" />{uploading ? '正在上传…' : '上传文件'}
        </button>
        <input type="file" ref={picker} accept={record.type === 'ProductVersion' ? attachmentTypes + ',.html' : attachmentTypes} hidden onChange={upload} />
      </>}
    </div>
    {uploadError && <p className="error" role="alert">{uploadError}</p>}
    {message && <p role="status">{message}</p>}
    {loadingError ? <div className="button-row"><p className="error" role="alert">{loadingError}</p>
      <button type="button" onClick={() => setAttempt(value => value + 1)}>重新读取附件</button>
    </div> : files === null ? <p role="status">正在读取附件…</p> : !files.length
      ? <div className="empty"><Layers size={32} aria-hidden="true" /><b>尚未上传附件</b></div> : null}
    {!!files?.length && <div className="file-list">{files.map(file => <div key={file.id}>
      <FileText size={25} aria-hidden="true" /><div><b>{file.name}</b><small>{Math.round((file.size || file.bytes || 0) / 1024)} KB · {dateText(file.createdAt)}</small>
        {renderFileStatus?.(file)}
      </div>
      <a className="button" href={'/api/files/' + encodeURIComponent(file.id)} download aria-label={'下载 ' + file.name}>
        <ArrowDownToLine size={15} aria-hidden="true" />下载
      </a>
      {removeFile && <button type="button" disabled={uploading} aria-label={'移除附件 ' + file.name} onClick={() => {
        setPendingFile(file);
        confirm.current.showModal();
      }}>移除附件</button>}
    </div>)}</div>}
    {removeFile && <dialog ref={confirm} className="dialog" aria-labelledby={confirmTitle}
      onClose={() => setPendingFile(null)} onCancel={event => { if (uploading) event.preventDefault(); }}>
      <header><h2 id={confirmTitle}>移除附件</h2></header>
      <div className="dialog-content">
        <p className="delete-record-name">移除「<b>{pendingFile?.name}</b>」？</p>
        <div className="form-footer">
          <button type="button" autoFocus disabled={uploading} onClick={() => confirm.current.close()}>取消</button>
          <button type="button" className="danger-button" disabled={uploading} onClick={remove}>
            {uploading ? '正在移除…' : '确认移除'}
          </button>
        </div>
      </div>
    </dialog>}
  </>;
}

import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, FileText, Layers, Upload } from 'lucide-react';
import { api, dateText } from './api';

export function RecordAttachments({ record, removeFile }) {
  const picker = useRef(null);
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
    } catch (error) {
      setUploadError(error.message);
    } finally {
      setUploading(false);
    }
  }

  async function remove(file) {
    if (uploading) return;
    setUploadError(''); setMessage(''); setUploading(true);
    try {
      await removeFile(file.id);
      setFiles(current => current?.filter(item => item.id !== file.id) ?? null);
      setMessage('附件已移除');
    } catch (error) { setUploadError(error.message); }
    finally { setUploading(false); }
  }

  return <>
    <div className="panel-title">
      <div><h2>证据与文件</h2></div>
      {record.canEdit && !record.frozen && <>
        <button type="button" disabled={uploading} onClick={() => picker.current.click()}>
          <Upload size={16} aria-hidden="true" />{uploading ? '正在上传…' : '上传文件'}
        </button>
        <input type="file" ref={picker} accept=".pdf,.txt,.md,.csv,.json,.png,.jpg,.jpeg,.docx,.xlsx" hidden onChange={upload} />
      </>}
    </div>
    {uploadError && <p className="error" role="alert">{uploadError}</p>}
    {message && <p role="status">{message}</p>}
    {loadingError ? <div className="button-row"><p className="error" role="alert">{loadingError}</p>
      <button type="button" onClick={() => setAttempt(value => value + 1)}>重新读取附件</button>
    </div> : files === null ? <p role="status">正在读取附件…</p> : !files.length
      ? <div className="empty"><Layers size={32} aria-hidden="true" /><b>尚未上传附件</b></div> : null}
    {!!files?.length && <div className="file-list">{files.map(file => <div key={file.id}>
      <FileText size={25} aria-hidden="true" /><div><b>{file.name}</b><small>{Math.round((file.size || file.bytes || 0) / 1024)} KB · {dateText(file.createdAt)}</small></div>
      <a className="button" href={'/api/files/' + encodeURIComponent(file.id)} download aria-label={'下载 ' + file.name}>
        <ArrowDownToLine size={15} aria-hidden="true" />下载
      </a>
      {removeFile && <button type="button" disabled={uploading} onClick={() => remove(file)} aria-label={'移除 ' + file.name}>移除</button>}
    </div>)}</div>}
  </>;
}

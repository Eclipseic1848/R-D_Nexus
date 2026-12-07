import { useEffect, useRef, useState } from 'react';
import { LocateFixed, Maximize, Minimize, Minus, Plus, RotateCcw } from 'lucide-react';
import './ontology-graph.css';

type Props = { zoomIn: () => void; zoomOut: () => void; fit: () => void; reset: () => void };

export default function OntologyGraphControls({ zoomIn, zoomOut, fit, reset }: Props) {
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const page = fullscreenButton.current?.closest('.ontology-graph-page');
    if (!page) return;
    let wasExpanded = false;
    function sync() {
      const isExpanded = document.fullscreenElement === page;
      if (wasExpanded && !isExpanded) fullscreenButton.current?.focus({ preventScroll: true });
      wasExpanded = isExpanded;
      setExpanded(isExpanded);
    }
    function exitOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.fullscreenElement !== page || page?.querySelector('dialog[open]')) return;
      event.preventDefault();
      document.exitFullscreen().catch(() => setError('暂时无法退出全屏。'));
    }
    sync();
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', exitOnEscape);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('keydown', exitOnEscape);
    };
  }, []);

  async function toggleFullscreen() {
    const page = fullscreenButton.current?.closest<HTMLElement>('.ontology-graph-page');
    if (!page) return;
    setError('');
    try {
      if (document.fullscreenElement === page) await document.exitFullscreen();
      else await page.requestFullscreen();
    } catch {
      setError(document.fullscreenElement === page ? '暂时无法退出全屏。' : '当前浏览器无法打开全屏。');
    }
  }

  const fullscreenLabel = expanded ? '退出全屏' : '全屏查看';
  return <div className="ontology-graph-controls" role="group" aria-label="画布操作">
    <button type="button" title="放大" aria-label="放大" onClick={zoomIn}><Plus size={17} aria-hidden="true" /></button>
    <button type="button" title="缩小" aria-label="缩小" onClick={zoomOut}><Minus size={17} aria-hidden="true" /></button>
    <button type="button" title="适应画布" aria-label="适应画布" onClick={fit}><LocateFixed size={17} aria-hidden="true" /></button>
    <button type="button" title="还原画布" aria-label="还原画布" onClick={reset}><RotateCcw size={17} aria-hidden="true" /></button>
    <button type="button" ref={fullscreenButton} title={fullscreenLabel} aria-label={fullscreenLabel} onClick={toggleFullscreen}>
      {expanded ? <Minimize size={17} aria-hidden="true" /> : <Maximize size={17} aria-hidden="true" />}
    </button>
    {error && <span className="ontology-graph-fullscreen-error" role="alert">{error}</span>}
  </div>;
}

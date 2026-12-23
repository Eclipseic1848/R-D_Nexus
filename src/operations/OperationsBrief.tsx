import { lazy, Suspense, useState } from 'react';
import { DetailDialog } from '../components/DetailDialog.tsx';
import { Sparkles } from 'lucide-react';
import { assistantPurposeProps } from '../assistants/assistant-purpose.js';

const IndicatorInquiry = lazy(() => import('./IndicatorInquiry.tsx'));

type Brief = {
  overview: string;
  rows: { text: string; observationId: string | null }[];
  goals: string;
};

export default function OperationsBrief({ brief }: { brief: Brief }) {
  const [selected, setSelected] = useState<{ id: string; title: string } | null>(null);

  return <section className="aw-brief" aria-label="本月经营简报">
    <p>{brief.overview}</p>
    {brief.rows.length ? <ul>{brief.rows.map(({ text, observationId }, index) => <li key={observationId || index}>
      <div className="aw-execution-record"><span>{text}</span>{observationId && <button type="button" {...assistantPurposeProps('indicator-inquiry')} className="aw-execution-link"
        aria-label={`问这个指标：${text}`} aria-haspopup="dialog" onClick={() => setSelected({ id: observationId, title: text })}>
        <Sparkles size={14} aria-hidden="true" />问这个指标</button>}</div>
    </li>)}</ul> : <p>本月暂无指标观测。</p>}
    {brief.goals && <p>{brief.goals}</p>}
    {selected && <DetailDialog label="经营问数" title={selected.title} onDismiss={() => setSelected(null)}>
      <Suspense fallback={<p role="status">正在读取指标…</p>}>
        <IndicatorInquiry embedded contextId={selected.id} />
      </Suspense>
    </DetailDialog>}
  </section>;
}

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import { businessTourSteps } from './businessTours.ts';
import { platformTourSteps } from './platformTours.ts';
import TourOverlay, { getTourTarget } from './TourOverlay.tsx';
import { hasSeenTour, rememberTour, type TourClose } from './progress.ts';
import type { TourContext, TourStep } from './types.ts';
import './tour-replay.css';

function stepsFor(context: TourContext, scope: ParentNode): TourStep[] {
  if (context.modalKind === 'password') return [
    { target: 'input[name=newPassword]', title: '设置新密码', body: '输入 10 至 200 个字符的新密码，再在下方输入一次确认。' },
    { target: 'input[name=currentPassword]', title: '核对账号身份', body: '修改本人的密码时，还要填写当前密码。' },
    { target: 'form .form-footer button[type=submit]', title: '保存密码', body: '核对输入后保存，下次登录时使用新密码。' },
  ];
  const business = businessTourSteps(context, scope);
  return business.length ? business : platformTourSteps(context);
}

type Feature = { key: string; slot: HTMLElement | null; steps: TourStep[] };
const platformNeedsMarker = new Set(['workbench', 'wence', 'knowledge-library', 'personal-memory', 'feedback-admin', 'model-settings',
  'ontology', 'data', 'accounts', 'audit', 'analysis', 'work-report', 'skill-center']);

function readFeature(context: TourContext): Feature | null {
  const dialog = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog:modal:not([data-onboarding-overlay])')).at(-1);
  const scope = dialog ?? document.getElementById('workspace-main');
  if (!scope || (context.modalKind && !dialog)) return null;
  const marker = scope.matches('[data-tour-page]') ? scope : Array.from(scope.querySelectorAll<HTMLElement>('[data-tour-page]'))
    .filter(node => !node.closest('dialog:not([open]), [hidden]')).at(-1);
  const slot = dialog?.querySelector<HTMLElement>('[data-tour-replay-slot]') ?? null;
  if (dialog && !slot) return null;
  if (!marker && !context.modalKind && platformNeedsMarker.has(context.route.split('/')[0])) return null;
  const pageKey = marker?.dataset.tourPage || context.pageKey;
  const tab = marker?.dataset.tourTab || context.tab;
  const candidates = stepsFor({ ...context, pageKey, tab }, scope);
  if (!candidates.length || (!marker && !getTourTarget(candidates[0].target))) return null;
  const steps = candidates.filter(step => getTourTarget(step.target));
  if (!steps.length) return null;
  return { key: pageKey === 'wence' && tab ? pageKey + '/' + tab : pageKey, slot, steps };
}

export default function TourGuide({ user, context }: { user: string; context: TourContext }) {
  const [available, setAvailable] = useState<Feature | null>(null);
  const [playing, setPlaying] = useState<Feature | null>(null);
  const current = useRef<Feature | null>(null);
  const attempted = useRef('');
  useLayoutEffect(() => {
    let frame = 0;
    function sync() {
      const feature = readFeature(context);
      const previous = current.current;
      if (previous?.key !== feature?.key || previous?.slot !== feature?.slot) {
        setAvailable(feature);
        setPlaying(null);
        attempted.current = '';
      }
      current.current = feature;
      if (feature && attempted.current !== feature.key && !hasSeenTour(user, context.role, feature.key)) {
        attempted.current = feature.key;
        setPlaying(feature);
      }
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    }
    schedule();
    const viewSelector = 'dialog, [data-tour-page], [data-tour-ready]';
    const observer = new MutationObserver(changes => {
      if (changes.some(change => {
        if (!(change.target instanceof Element) || change.target.closest('.tour-replay, [data-tour-replay-slot]')) return false;
        if (change.type === 'attributes') return !current.current || change.target.matches(viewSelector)
          || change.attributeName === 'data-tour-page' || change.attributeName === 'data-tour-ready';
        return [...change.addedNodes, ...change.removedNodes].some(node => node instanceof Element
          && (!current.current || node.matches(viewSelector) || node.querySelector(viewSelector)));
      })) schedule();
    });
    const app = document.querySelector('.app-shell');
    if (app) observer.observe(app, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['data-tour-page', 'data-tour-tab', 'data-tour-ready', 'open', 'disabled', 'hidden'] });
    window.addEventListener('resize', schedule);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('resize', schedule); };
  }, [user, context]);

  const close = useCallback((reason: TourClose) => {
    if (playing && (reason !== 'dismiss' || playing.steps.some(step => getTourTarget(step.target)))) {
      rememberTour(user, context.role, playing.key, reason);
    }
    setPlaying(null);
  }, [user, context.role, playing]);

  if (!available) return null;
  const replay = <button type="button" className="tour-replay" title="重播此页新手教程" onClick={() => {
    const feature = readFeature(context);
    if (feature) setPlaying(feature);
  }}><CircleHelp size={17} aria-hidden="true" /><span>新手教程</span></button>;
  return <>{available.slot ? createPortal(replay, available.slot) : replay}
    {playing && createPortal(<TourOverlay key={playing.key} steps={playing.steps} onClose={close} />, document.body)}</>;
}

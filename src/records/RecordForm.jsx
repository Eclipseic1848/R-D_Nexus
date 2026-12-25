import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatMappingStatus, isA, newRequestId, shanghaiDateTime, shanghaiInstant, titleOf } from '../api/api';
import { formProfiles } from '../management/management';
import { testRequestMaterials } from '../../shared/quality/test-request.ts';
import { valueCalculationOutputs } from '../../shared/finance/value-calculation.ts';
import { formatTrackingInterval, parseTrackingInterval } from '../sales/quote-duration.ts';

const hidden = new Set(['entityId', 'isSynthetic', 'currentStatus']);
const kindOf = spec => (Array.isArray(spec?.type) ? spec.type.find(t => t !== 'null') : spec?.type) || 'string';
const longFields = new Set(['description', 'acceptanceCriteria', 'testScope', 'entryCriteria', 'exitCriteria', 'formulaText', 'populationDefinition', 'questionText', 'answerText', 'certificateScope']);
const hasValue = value => value !== undefined && value !== null && value !== '' && (!Array.isArray(value) || value.length > 0);
const effortUnitNames = { 'person-hour': '人时', hour: '小时', 'person-day': '人日' };

export function Field({ name, spec = {}, definition, relation, value, onChange, records, catalog, required, disabled, help, workLogUnit }) {
  const [query, setQuery] = useState('');
  const [focusedOption, setFocusedOption] = useState('');
  const searchInput = useRef(null), candidates = useRef(null);
  const label = definition?.name || name, kind = kindOf(spec), id = `field-${name}`;
  const options = relation ? records.filter(r => !r.deleted && !r.archived && relation.to.some(t => isA(catalog, r.type, t))) : [];
  const multiple = relation && kind === 'array';
  const selected = multiple && Array.isArray(value) ? value : [];
  const matched = options.filter(item => `${titleOf(item)} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  const tabOption = matched.some(item => item.id === focusedOption) ? focusedOption : matched[0]?.id;
  const Container = multiple ? 'div' : 'label';
  const hint = help || (name === 'effectiveTo' ? '填写结束边界日期，适用期间不含该日。' : name === 'currency' ? '使用三位币种代码，例如 CNY。' : name === 'effortUnit' && !workLogUnit ? '例如 person-hour（人时）或 person-day（人日）。' : '');
  const inputProps = { id, name, required, disabled, ...(hint ? { 'aria-describedby': `${id}-help` } : {}) };
  useEffect(() => {
    searchInput.current?.setCustomValidity(required && selected.length === 0 ? `请至少选择一项${label}。` : '');
  }, [label, required, selected.length]);
  const focusCandidate = (event, index) => {
    const input = candidates.current?.querySelectorAll('input[type=checkbox]')[index];
    if (input) { event.preventDefault(); input.focus(); }
  };
  const moveCandidate = (event, index) => {
    if (event.key === 'ArrowDown') focusCandidate(event, Math.min(index + 1, matched.length - 1));
    else if (event.key === 'ArrowUp') focusCandidate(event, Math.max(index - 1, 0));
    else if (event.key === 'Home') focusCandidate(event, 0);
    else if (event.key === 'End') focusCandidate(event, matched.length - 1);
  };
  return <Container className={`field ${kind === 'array' || longFields.has(name) ? 'wide-field' : ''}`}>
    <span id={`${id}-label`}>{label}{required && <b className="required"> *</b>}</span>
    {multiple ? <div className="relation-picker" id={id} role="group" aria-labelledby={`${id}-label`} aria-required={required || undefined} aria-describedby={hint ? `${id}-help` : undefined}>
      <input ref={searchInput} className="relation-picker-search" type="search" aria-label={`搜索${label}`} placeholder="搜索名称或编号" value={query} onChange={e => setQuery(e.target.value)} disabled={disabled}
        onKeyDown={event => { if (event.key === 'ArrowDown') focusCandidate(event, 0); }} />
      <div className="relation-picker-count" aria-live="polite">已选 {selected.length} 项</div>
      {selected.length > 0 && <div className="relation-picker-selected">{selected.map(selectedId => <button type="button" key={selectedId} disabled={disabled} aria-label={`移除${titleOf(records.find(item => item.id === selectedId) || { id: selectedId })}`} onClick={() => onChange(selected.filter(item => item !== selectedId))}>{titleOf(records.find(item => item.id === selectedId) || { id: selectedId })}<span aria-hidden="true"> ×</span></button>)}</div>}
      <div className="relation-picker-options" ref={candidates} role="group" aria-label={`可选${label}，方向键浏览，空格勾选`}>
        {matched.map((item, index) => <label className="relation-picker-option" key={item.id}><input
          type="checkbox" id={`${id}-${item.id}`} name={name} value={item.id}
          checked={selected.includes(item.id)} disabled={disabled} tabIndex={item.id === tabOption ? 0 : -1}
          onFocus={() => setFocusedOption(item.id)} onKeyDown={event => moveCandidate(event, index)}
          onChange={e => onChange(e.target.checked ? [...selected, item.id] : selected.filter(selectedId => selectedId !== item.id))}
        /><span>{titleOf(item)}<small>{item.id}</small></span></label>)}
        {matched.length === 0 && <div className="relation-picker-empty">{query ? '没有匹配的记录' : '暂无可选记录'}</div>}
      </div>
    </div> : relation ? <select {...inputProps} value={value ?? ''} onChange={e => onChange(e.target.value)}>
      <option value="">请选择{label}</option>
      {options.map(r => <option key={r.id} value={r.id}>{titleOf(r)} · {r.id}</option>)}
    </select> : workLogUnit ? <select {...inputProps} value={value ?? ''} onChange={event => onChange(event.target.value)}>
      <option value="">请选择单位</option>
      {Object.entries(effortUnitNames).map(([unit, display]) => <option key={unit} value={unit}>{display}</option>)}
      {value && !Object.hasOwn(effortUnitNames, value) && <option value={value}>{value}</option>}
    </select> : name === 'trackingInterval' ? <input {...inputProps} value={formatTrackingInterval(value || '')} onChange={event => {
      const input = event.target;
      input.setCustomValidity(parseTrackingInterval(formatTrackingInterval(input.value)) === null ? '请输入数字和周期单位，例如 7天。' : '');
      onChange(input.value);
    }} /> : kind === 'boolean' ? <select {...inputProps} value={value == null ? '' : String(value)} onChange={e => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}><option value="">未填写</option><option value="true">是</option><option value="false">否</option></select>
      : kind === 'array' ? <textarea {...inputProps} rows={3} value={(value || []).join('\n')} placeholder="每行填写一项" onChange={e => onChange(e.target.value.split('\n'))} />
      : longFields.has(name) ? <textarea {...inputProps} rows={3} value={value ?? ''} onChange={e => onChange(e.target.value)} />
      : spec.format === 'date-time' ? <input {...inputProps} type="datetime-local" step="any" value={value ? shanghaiDateTime(value) : ''} onChange={e => onChange(e.target.value ? shanghaiInstant(e.target.value) : '')} />
      : <input {...inputProps} type={['number', 'integer'].includes(kind) ? 'number' : spec.format === 'date' ? 'date' : 'text'} step={kind === 'integer' ? '1' : 'any'} min={spec.minimum} max={spec.maximum} value={value ?? ''} onChange={e => onChange(['number', 'integer'].includes(kind) ? e.target.value === '' ? undefined : Number(e.target.value) : e.target.value)} />}
    {hint && <small id={`${id}-help`}>{hint}</small>}
  </Container>;
}

export function RecordForm({ catalog, records, record, latest, onResolve, initialType, initialData, draft, lockType = false, workDatabase, save, busy, cancel, onDirtyChange }) {
  const [base, setBase] = useState(record);
  const [type, setType] = useState(record?.type || initialType || 'Requirement');
  const [data, setData] = useState(() => draft?.data ?? (record ? { ...record.data } : { nameZh: '', ...formProfiles[initialType || 'Requirement']?.defaults, ...initialData }));
  const [showAll, setShowAll] = useState(draft?.showAll ?? false);
  const initialValues = base?.data ?? { nameZh: '', ...formProfiles[initialType || 'Requirement']?.defaults, ...initialData };
  const dirty = type !== (base?.type || initialType || 'Requirement') || Object.keys({ ...initialValues, ...data }).some(key => JSON.stringify(initialValues[key] ?? '') !== JSON.stringify(data[key] ?? ''));
  useLayoutEffect(() => {
    onDirtyChange?.(dirty, { base, data, showAll });
    return () => onDirtyChange?.(false);
  }, [dirty, base, data, showAll, onDirtyChange]);
  const schema = catalog.schema.$defs[type];
  const required = new Set([...(schema.required || []), 'nameZh']);
  for (const [valueField, unitField] of [['effortValue', 'effortUnit'], ['quantity', 'unitCode']]) {
    if (schema.properties[valueField] && schema.properties[unitField]) {
      if (hasValue(data[valueField])) required.add(unitField);
      if (valueField === 'effortValue' && hasValue(data[unitField])) required.add(valueField);
    }
  }
  const slots = Object.keys(schema.properties).filter(k => !hidden.has(k) && !(workDatabase && k === 'sourcedFrom')
    && !(type === 'ValueCalculation' && valueCalculationOutputs.has(k))
    && !(type === 'ExternalWorkOrder' && k === 'actualEnd'));
  const profile = formProfiles[type] || { label: catalog.classes[type].name, fields: ['nameZh', ...slots.filter(key => !catalog.effectiveSlots.Entity?.includes(key)), 'ownedBy', 'description'], labels: {} };
  const visible = [...new Set([...profile.fields, ...required, ...Object.keys(initialData || {})])].filter(k => slots.includes(k));
  const sections = (profile.sections || [{ id: 'business', label: `${profile.label}信息`, fields: profile.fields }]).map(item => ({ ...item, fields: item.fields.filter(k => visible.includes(k)) }));
  const grouped = new Set(sections.flatMap(item => item.fields));
  const remaining = visible.filter(key => !grouped.has(key));
  if (remaining.length) sections.push({ id: 'related', label: '关联与必填信息', fields: remaining });
  const advanced = slots.filter(key => !visible.includes(key));
  const populated = advanced.filter(key => hasValue(data[key])).length;
  const changed = (left, right, key) => JSON.stringify(left[key]) !== JSON.stringify(right[key]);
  const conflict = latest && latest.version !== base?.version ? latest : null;
  const newerFields = conflict ? slots.filter(key => changed(base.data, conflict.data, key)) : [];
  const displayValue = (key, value) => {
    if (!hasValue(value)) return '未填写';
    if (catalog.relations[key]) return [].concat(value).map(id => titleOf(records.find(item => item.id === id) || { id })).join('、');
    return typeof value === 'boolean' ? value ? '是' : '否' : [].concat(value).join('、');
  };
  const useLatest = keepEdits => {
    const next = { ...conflict.data };
    if (keepEdits) {
      for (const key of slots) if (changed(base.data, data, key)) next[key] = data[key];
    }
    setData(next); setBase(conflict); onResolve?.();
  };
  const changeType = value => { setType(value); setShowAll(false); setData({ ...formProfiles[value]?.defaults, nameZh: data.nameZh || '', description: data.description || '' }); };
  const renderField = key => {
    const mappingStatus = type === 'EntityReference' && key === 'mappingStatus';
    return <Field key={key} name={key} spec={schema.properties[key]} definition={{ ...(catalog.relations[key] || catalog.attributes[key]), name: profile.labels?.[key] || (catalog.relations[key] || catalog.attributes[key])?.name }} relation={catalog.relations[key]} value={mappingStatus ? formatMappingStatus(data[key]) : data[key]} onChange={value => setData(d => ({ ...d, [key]: value }))} records={records} catalog={catalog} required={required.has(key)} disabled={mappingStatus} help={profile.help?.[key]} workLogUnit={type === 'WorkLog' && key === 'effortUnit'} />;
  };
  function submit(event) {
    event.preventDefault();
    if (busy || conflict) return;
    const entries = Object.entries(data).map(([key, value]) => [key, key === 'trackingInterval' && typeof value === 'string' ? parseTrackingInterval(formatTrackingInterval(value)) ?? value : value])
      .filter(([, value]) => value !== '' && value !== undefined);
    save(type, Object.fromEntries(entries.map(([key, value]) => [
      key,
      !catalog.relations[key] && Array.isArray(value) ? value.filter(item => typeof item !== 'string' || item.trim()) : value,
    ])), base);
  }
  return <form onSubmit={submit} aria-busy={busy || undefined}>
    <fieldset className="record-form-controls" disabled={busy}>
    {conflict && <section className="business-form-section" aria-labelledby="record-conflict-title">
      <h3 id="record-conflict-title">核对同事的更新</h3>
      {newerFields.length > 0 && <div className="table-wrap"><table><thead><tr><th scope="col">字段</th><th scope="col">最新内容</th><th scope="col">我的表单</th></tr></thead>
        <tbody>{newerFields.map(key => <tr key={key}><th scope="row">{profile.labels?.[key] || catalog.attributes[key]?.name || catalog.relations[key]?.name || key}</th>
          <td>{displayValue(key, conflict.data[key])}</td><td>{displayValue(key, data[key])}</td></tr>)}</tbody></table></div>}
      {conflict.canEdit ? <div className="button-row">
        <button type="button" onClick={() => useLatest(false)}>采用最新内容</button>
        <button type="button" onClick={() => useLatest(true)}>合并并保留我的修改</button>
      </div> : <p>最新记录当前无法编辑。可以从下方复制已填写的内容。</p>}
    </section>}
    {!record && !(initialType && lockType) && <label className="field"><span>业务类型</span><select aria-label="业务类型" value={type} onChange={e => changeType(e.target.value)}>{Object.values(catalog.classes).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
    {profile.description && <div className="form-intro">{profile.description}</div>}
    {sections.filter(item => item.fields.length).map(item => <fieldset className="business-form-section" key={item.id}><legend>{item.label}</legend><div className="form-grid">{item.fields.map(renderField)}</div></fieldset>)}
    {advanced.length > 0 && <><button className="text-button show-fields" type="button" aria-expanded={showAll} aria-controls="advanced-fields" onClick={() => setShowAll(!showAll)}>{showAll ? '收起高级字段' : `高级字段（${advanced.length}项${populated ? `，已填写${populated}项` : ''}）`}</button>{showAll && <fieldset className="business-form-section" id="advanced-fields"><legend>高级字段</legend><div className="form-grid">{advanced.map(renderField)}</div></fieldset>}</>}
    </fieldset>
    <footer className="form-footer"><span>* 为必填项</span>{cancel && <button type="button" disabled={busy} onClick={cancel}>取消</button>}<button className="primary" type="submit" disabled={busy || !!conflict}>{busy ? '正在保存…' : `保存${profile.label}`}</button></footer>
  </form>;
}

function WorkLogSummary({ data, records }) {
  const name = id => titleOf(records.find(item => item.id === id)) || '未填写';
  return <fieldset className="business-form-section">
    <legend>核对日报</legend>
    <dl className="bd-fields">
      <div className="bd-field"><dt>填报人</dt><dd>{name(data.workAssignee)}</dd></div>
      <div className="bd-field"><dt>工作日期</dt><dd>{data.reportedDate}</dd></div>
      <div className="bd-field"><dt>关联工作</dt><dd>{name(data.workFor)}</dd></div>
      <div className="bd-field"><dt>实际投入</dt><dd>{data.effortValue} {effortUnitNames[data.effortUnit]}</dd></div>
      <div className="bd-field"><dt>工作内容</dt><dd>{data.description || '未填写'}</dd></div>
    </dl>
  </fieldset>;
}

export function ActionForm({ action, catalog, record, records, initialInput, draft, save, busy, onDirtyChange }) {
  const [initial] = useState(() => ({ ...Object.fromEntries((action.fields || []).filter(field => field.default !== undefined).map(field => [field.key || field.name, field.default])), ...initialInput }));
  const [input, setInput] = useState(draft?.input ?? initial);
  const dirty = JSON.stringify(input) !== JSON.stringify(initial);
  const attempt = useRef(draft?.attempt?.current ?? null);
  useLayoutEffect(() => {
    onDirtyChange?.(dirty, { input, attempt });
    return () => onDirtyChange?.(false);
  }, [dirty, input, onDirtyChange]);
  const materials = action.id === 'test.request.submit' && record ? testRequestMaterials(records, record.id, input.planId, input.environmentId) : null;
  const changeField = (key, value) => {
    if (materials && key === 'planId') {
      const environments = records.find(item => item.id === value)?.data.plannedEnvironment || [];
      setInput({ ...input, planId: value, environmentId: environments.length === 1 ? environments[0] : '' });
    } else setInput({ ...input, [key]: value });
  };
  function submit(event) {
    event.preventDefault();
    if (busy) return;
    const payload = Object.fromEntries(Object.entries(input).map(([key, value]) => [
      key, Array.isArray(value) ? value.filter(item => typeof item !== 'string' || item.trim()) : value,
    ]));
    const signature = JSON.stringify(Object.keys(payload).sort().map(key => [key, payload[key]]));
    if (attempt.current?.signature !== signature) attempt.current = { signature, requestId: newRequestId() };
    save(payload, attempt.current.requestId);
  }
  return <form onSubmit={submit} aria-busy={busy || undefined}>
    {record?.type === 'WorkLog' && ['worklog.confirm', 'worklog.return'].includes(action.id) &&
      <WorkLogSummary data={record.data} records={records} />}
    {action.description && action.description !== action.label && <div className="form-intro">{action.description}</div>}
    <fieldset className="form-grid record-form-controls" disabled={busy}>{(action.fields || []).map(field => {
      const key = field.key || field.name, val = input[key] ?? field.default ?? '';
      if (action.id === 'metric.calculate' && key === 'asOf' && input.method !== '工单按时关单率') return null;
      const fieldRecords = field.optionIds ? records.filter(item => field.optionIds.includes(item.id))
        : materials && key === 'planId' ? records.filter(item => item.data.targetsVersion?.includes(record.id))
        : materials && key === 'environmentId' ? records.filter(item => materials.plan?.data.plannedEnvironment?.includes(item.id))
        : records;
      if (key === 'materialIds') return <Field key={key} name={key} definition={{ name: '本次材料版本' }} spec={{ type: 'array' }} help="选择本次需要审核或提交的确定文档版本。" relation={{ to: ['DocumentVersion'] }} value={Array.isArray(val) ? val : val ? val.split(',') : []} onChange={value => setInput({ ...input, [key]: value.join(',') })} records={records} catalog={catalog} required={field.required} />;
      if (field.type === 'select') return <label className="field" key={key}><span>{field.label}{field.required && ' *'}</span><select id={`field-${key}`} name={key} required={field.required} value={val} onChange={e => setInput({ ...input, [key]: e.target.value })}><option value="">请选择</option>{(field.options || []).map(o => <option key={typeof o === 'string' ? o : o.value} value={typeof o === 'string' ? o : o.value}>{typeof o === 'string' ? o : o.label}</option>)}</select><small>{field.description}</small></label>;
      if (field.type === 'textarea') return <label className="field wide-field" key={key}><span>{field.label}{field.required && ' *'}</span><textarea id={`field-${key}`} name={key} rows={4} required={field.required} value={val} onChange={e => setInput({ ...input, [key]: e.target.value })} /><small>{field.description}</small></label>;
      return <Field key={key} name={key} definition={{ name: field.label }} spec={{ type: field.multiple ? 'array' : field.type === 'number' ? 'number' : 'string', format: field.type === 'date' ? 'date' : undefined, minimum: field.min }} help={field.description} relation={field.type === 'reference' ? { to: Array.isArray(field.targetType) ? field.targetType : [field.targetType || 'Entity'] } : null} value={field.multiple && val === '' ? [] : val} onChange={value => changeField(key, value)} records={fieldRecords} catalog={catalog} required={field.required} />;
    })}</fieldset>
    {materials && <fieldset className="business-form-section"><legend>核对提测材料</legend>
      <dl className="bd-fields">
        <div className="bd-field"><dt>提测版本</dt><dd>{titleOf(record)}</dd></div>
        <div className="bd-field"><dt>需求修订</dt><dd>{materials.revisions.map(titleOf).join('、') || '未纳入'}</dd></div>
        <div className="bd-field"><dt>测试用例</dt><dd>{materials.cases.map(titleOf).join('、') || '未纳入'}</dd></div>
      </dl>
      {materials.missing.length > 0 && <ul aria-label="待补提测材料">{materials.missing.map(item => <li key={item}>{item}</li>)}</ul>}
    </fieldset>}
    <footer className="form-footer"><button className="primary" data-submit-action={action.id} disabled={busy || !!materials?.missing.length}>{busy ? '正在办理…' : action.label}</button></footer>
  </form>;
}

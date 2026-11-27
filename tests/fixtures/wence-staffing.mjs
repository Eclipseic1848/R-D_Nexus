const row = (id, type, data) => ({ id, type, version: 1, data: { nameZh: id, ...data } });

export function staffingWeek(center) {
  const owner = 'WENCE-STAFF-A';
  return [
    row('WENCE-STAFF-TEAM', 'Team', { nameZh: '排期核对组', orgUnitOf: center }),
    row(owner, 'Person', { nameZh: '周宁', belongsToOrg: 'WENCE-STAFF-TEAM' }),
    row('WENCE-STAFF-B', 'Person', { nameZh: '赵晴', belongsToOrg: 'WENCE-STAFF-TEAM' }),
    ...[owner, 'WENCE-STAFF-B'].map(id => row(id + '-JOB', 'Employment', {
      assignmentAgent: id, employmentUnit: 'WENCE-STAFF-TEAM', effectiveFrom: '2026-01-01',
    })),
    row('WENCE-STAFF-PROJECT', 'Project', { nameZh: '排期核对项目', belongsToOrg: center }),
    row('WENCE-STAFF-TASK', 'Task', { nameZh: '接口联验', taskInProject: 'WENCE-STAFF-PROJECT' }),
    row('WENCE-STAFF-ALLOCATION', 'WorkAllocation', { nameZh: '接口联验排期', workAssignee: owner,
      workFor: 'WENCE-STAFF-TASK', effectiveFrom: '2026-11-23', effectiveTo: '2026-11-26', reportedDate: '2026-10-01',
      effortValue: 24, effortUnit: 'person-hour', currentStatus: '已生效' }),
    row('WENCE-STAFF-LOG', 'WorkLog', { nameZh: '周一联验工时', workFor: 'WENCE-STAFF-TASK', workAssignee: owner,
      reportedDate: '2026-11-23', effortValue: 6.5, effortUnit: 'person-hour', currentStatus: '已提交' }),
    row('WENCE-STAFF-CALENDAR', 'AttendanceSummary', { nameZh: '周宁本周应出勤', aboutEntity: owner, ownedBy: owner,
      effectiveFrom: '2026-11-23', effectiveTo: '2026-11-28', recordBasis: '应出勤工时', isComplete: true,
      effortValue: 40, effortUnit: 'person-hour', currentStatus: '已确认' }),
    row('WENCE-STAFF-TRAINING', 'TrainingActivity', { ownedBy: owner, participatedBy: ['WENCE-STAFF-B'],
      plannedStart: '2026-11-24T09:00:00+08:00', plannedEnd: '2026-11-24T12:00:00+08:00', currentStatus: '已安排' }),
    row('WENCE-STAFF-SUPPORT', 'SupportActivity', { belongsToOrg: center, ownedBy: owner, participatedBy: ['WENCE-STAFF-B'],
      plannedStart: '2026-11-24T11:00:00+08:00', plannedEnd: '2026-11-24T14:00:00+08:00', currentStatus: '已安排' }),
  ];
}

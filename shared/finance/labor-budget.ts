export function isLaborBudget(value: unknown): boolean {
  return typeof value === 'string'
    && /^(?:研发|项目)?(?:人工|人员|人力|工时)(?:成本|投入|费用|费|支出)?(?:预算)?$/u.test(value.trim());
}

export type AcceptanceScenario = { id: number; quote: string };
type CaseEvidence = { scenarioId: number; step: string; expected: string };

export const caseStepLines = (steps: string) => steps.split(/[；;\r\n]+/u).map(line => line.trim()).filter(Boolean);

export function verifiedCaseEvidence(input: unknown, steps: string, expected: string, scenarios: AcceptanceScenario[]) {
  if (!Array.isArray(input)) return [];
  const lines = new Set(caseStepLines(steps));
  const entries = input.filter((entry): entry is CaseEvidence =>
    Number.isInteger(entry?.scenarioId) && scenarios.some(scenario => scenario.id === entry.scenarioId)
    && typeof entry.step === 'string' && lines.has(entry.step.trim())
    && typeof entry.expected === 'string' && entry.expected.trim().length > 0 && expected.includes(entry.expected));
  return entries.filter(entry => !entries.some(other => other.scenarioId !== entry.scenarioId && other.step.trim() === entry.step.trim()))
    .map(({ scenarioId, step, expected }) => ({ scenarioId, step, expected }));
}

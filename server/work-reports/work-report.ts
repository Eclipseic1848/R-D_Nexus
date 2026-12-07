export type WorkReportRow = {
  id: string;
  workId: string | null;
  description: string;
  hours: number | null;
};

export type WorkReportDraft = {
  version: number;
  sourceText: string;
  rows: WorkReportRow[];
  updatedAt: string | null;
};

export type WorkReportSubmissionResult = {
  rowId: string;
  recordId?: string;
  error?: string;
};

export type WorkReportView = {
  date: string;
  person: { id: string; name: string };
  candidates: { id: string; name: string; type: string }[];
  draft: WorkReportDraft;
  submitted: { id: string; workId: string; description: string; hours: number | null; status: string; name: string }[];
  submittedRowIds: string[];
  results?: WorkReportSubmissionResult[];
};

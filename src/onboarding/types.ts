export type TourStep = { target: string; title: string; body: string };

export type TourContext = {
  route: string;
  title: string;
  pageKey: string;
  role: string;
  tab?: string;
  recordType?: string;
  modalKind?: string;
  modalType?: string;
  actionLabel?: string;
  capability?: string;
};

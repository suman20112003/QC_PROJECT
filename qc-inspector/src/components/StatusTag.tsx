const LABELS: Record<string, string> = { PASS: 'Pass', FAIL: 'Fail', DOA: 'DOA', NA: 'N/A', PENDING: 'Pending' };

export function StatusTag({ status }: { status: string }) {
  return <span className={`tag tag-${status.toLowerCase()}`}>{LABELS[status] ?? status}</span>;
}

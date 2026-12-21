const statusMarks = { neutral: '•', waiting: '◷', changes: '!', approved: '✓' };

export function StatusBadge({ tone = 'neutral', children }: { tone?: keyof typeof statusMarks; children: string }) {
  return <span className="status-badge" data-tone={tone}>
    <span aria-hidden="true">{statusMarks[tone]}</span>{children}
  </span>;
}

// [custom] The 5-hour figure by the message box also says when that window resets, as the local time alone: ` T15:20`.
const pad = (value: number) => String(value).padStart(2, '0');

export function hourResetSuffix(
  figure: { label: string; resetsAt: string | null },
  hourLabel: string,
) {
  if (figure.label !== hourLabel || !figure.resetsAt) return '';
  const at = new Date(figure.resetsAt);
  return Number.isNaN(at.getTime()) ? '' : ` T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

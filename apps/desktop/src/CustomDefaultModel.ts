// [custom] What the default model and the default effort stand for: "Default[Opus 5.6](recommended[中])".
import type { Effort, NativeCapabilities, NativeSession } from '@cc-desk-tunnel/protocol';
import { modelName } from './modelNames.ts';

type Model = NativeCapabilities['models'][number];

// The model behind the default row, by the name its own row has; else as the description leads with it.
export function defaultModelName(models: Model[] | undefined) {
  const row = models?.find((model) => model.value === 'default');
  if (!row) return undefined;
  const same = models!.find(
    (model) => model !== row && !!model.resolvedModel && model.resolvedModel === row.resolvedModel,
  );
  if (same) return modelName(same);
  const lead = row.description.split(' · ')[0].trim();
  return /\d/.test(lead) && lead.length <= 40 ? lead : row.resolvedModel;
}

// The model this session's last run used, by the name its row has; before the first run, the default of the list.
export function lastModelName(models: Model[] | undefined, session: NativeSession | null) {
  const ran = session?.model;
  if (!ran || ran === models?.find((model) => model.value === 'default')?.resolvedModel)
    return defaultModelName(models);
  const row = models?.find((model) => model.value !== 'default' && model.resolvedModel === ran);
  return row ? modelName(row) : ran;
}

// The effort this session's last run used, if none was set for it. Unknown before the first run.
export function defaultEffort(
  row: Model | undefined,
  session: NativeSession | null,
): Effort | undefined {
  return row?.value === 'default' && session?.requestedEffort === null
    ? (session.effort ?? undefined)
    : undefined;
}

export const withName = (text: string, name: string | undefined) =>
  name ? `${text}[${name}]` : text;

// Claude Code's own name of the row, "Default (recommended)", with the model and the default effort in it. The note is
// left out when the session has an effort of its own, which is shown beside the name.
export function defaultLabel(
  displayName: string,
  model: string | undefined,
  effort: string | undefined,
  ownEffort: boolean,
) {
  const [, name, note] = /^(.*?)\s*\(([^()]*)\)$/.exec(displayName) ?? [, displayName, ''];
  const label = withName(name!, model);
  if (ownEffort || (!note && !effort)) return label;
  return `${label}(${note ? withName(note, effort) : effort})`;
}

export const shortLabel = (label: string) =>
  label.replace(/^Default\b/, 'Def').replace('(recommended', '(rec');

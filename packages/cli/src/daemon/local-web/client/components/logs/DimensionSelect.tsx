import { useMemo } from 'react';

import { SearchableSelect, type SearchableSelectOption } from '@/components/picker';
import type { LogDimensionsStatus } from '@/hooks/use-daemon-logs';

type Props = {
  label: string;
  options: string[];
  value?: string | undefined;
  onChange: (value: string | undefined) => void;
  disabled?: boolean | undefined;
  allLabel?: string | undefined;
  choicesStatus?: LogDimensionsStatus | undefined;
  noOptionsLabel?: string | undefined;
};
export function DimensionSelect({
  label,
  options,
  value,
  onChange,
  disabled,
  allLabel = 'All',
  choicesStatus = 'ready',
  noOptionsLabel,
}: Props) {
  const menuOptions = useMemo<SearchableSelectOption[]>(() => {
    const windowOptions = options.map((o) => ({ value: o, label: o }));
    if (!value || options.includes(value)) return windowOptions;
    return [
      {
        value,
        label: value,
        hint: choicesStatus === 'ready' ? 'no logs in this time range' : undefined,
      },
      ...windowOptions,
    ];
  }, [options, value, choicesStatus]);
  const labelLower = label.toLowerCase();
  const labelPlural = labelLower.endsWith('s') ? `${labelLower}es` : `${labelLower}s`;
  const emptyLabel =
    choicesStatus === 'pending'
      ? 'Loading choices…'
      : choicesStatus === 'failed'
        ? 'Filter choices did not refresh'
        : choicesStatus === 'idle'
          ? 'Select a chatroom first'
          : (noOptionsLabel ?? `No ${labelPlural} in this time range`);
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="text-chatroom-text-muted">{label}</span>
      <SearchableSelect
        options={menuOptions}
        value={value}
        onChange={onChange}
        disabled={disabled}
        placeholder={allLabel}
        allLabel={allLabel}
        searchPlaceholder={`Search ${label.toLowerCase()}…`}
        ariaLabel={label}
        emptyLabel="No results"
        noOptionsLabel={emptyLabel}
        contentClassName="w-72"
      />
    </label>
  );
}

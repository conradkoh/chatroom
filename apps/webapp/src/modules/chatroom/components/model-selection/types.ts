export interface ModelOption {
  value: string;
  label: string;
}

export interface ModelGroup {
  providerKey: string;
  providerLabel: string;
  options: ModelOption[];
}

export type ModelSelectTriggerVariant = 'chatroom' | 'harness';

export interface ModelTriggerLabel {
  /** Label shown in the trigger. It may be a shortened or reordered form. */
  label: string;
  /** Full label for the trigger title and accessible name. Defaults to `label`. */
  fullLabel?: string;
}

export interface ModelFilterState {
  hiddenModels: string[];
  hiddenProviders: string[];
}

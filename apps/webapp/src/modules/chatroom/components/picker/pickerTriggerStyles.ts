import { chatroomLabelClassName } from '@/modules/chatroom/components/shared/industrialDialogStyles';

/** Industrial chatroom picker trigger — matches AgentControls / TeamSelectorDropdown. */
export const pickerTriggerClassName = `w-full bg-chatroom-bg-tertiary border border-chatroom-border ${chatroomLabelClassName} text-chatroom-text-primary px-2 py-1.5 h-auto cursor-pointer hover:border-chatroom-border-strong focus:outline-none focus:border-chatroom-accent disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between`;

export const pickerTriggerChevronClassName = 'ml-1 flex-shrink-0 text-chatroom-text-muted';

export const PICKER_TRIGGER_CHEVRON_SIZE = 10;

/**
 * EmptyOutputState — placeholder shown in the detail pane when no command is selected.
 */

export function EmptyOutputState() {
  return (
    <div className="flex-1 flex items-center justify-center pt-6 text-xs text-chatroom-text-muted">
      Select a command to view output
    </div>
  );
}

# Setup steps

The shared standard for setup steps: the machine, workspace, and agent steps used by the new
chatroom wizard and by the setup checklist modal. The code is in this folder unless a link says
otherwise.

## Shell and footer

- Every step renders `SetupStepLayout` (`SetupStepLayout.tsx`), directly or through its form. The
  layout is a scrolling body with the footer pinned below it. The workspace step has no layout of its
  own: its Clone and Existing folder forms each render one.
- A step with actions passes a `SetupStepFooter` as `footer`. A step with no action passes none.
  `SetupAgentTeamStep.tsx` omits the footer once every agent has joined and no secondary action is
  given.
- `SetupStepFooter` puts the secondary action on the left and the primary action on the right. On
  mobile the two share the width.
- Use the exported classes for every action. `setupPrimaryButtonClassName` is the primary action,
  and `setupSecondaryButtonClassName` is Back, Cancel, or the secondary action. Do not write button
  classes inline.

## Focus

`SetupStepLayout` takes `autoFocusFirstControl`, which is required. When it is `true`, the layout
focuses the first enabled input or button in the body on mount. Callers that want focus pass `true`:
`NewChatroomMachineStep`, `ExistingFolderForm`, `CloneRepoForm`, and the agent step rendered by
`NewChatroomAgentsStep`. The workspace step and the checklist modal's agent step pass `false`, since
neither focused before.

## Loading, empty, offline and error states

| State                 | How it is shown                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Loading               | `SetupWorkspaceLoadingPanel`. Used by the machine step, the workspace step, and the agents step.                                 |
| No prerequisites met  | `SetupWorkspacePrerequisitesPanel`, inside `SetupMachineSection`. The workspace step also shows it while machines are connected. |
| No machine registered | The "No machines are registered yet" line in `SetupMachineSection`.                                                              |
| Offline machine       | `SetupMachinePicker` lists it dimmed, with an "Offline" label, and it cannot be picked.                                          |
| Error                 | An inline paragraph in the step with the status error style. These are not a shared panel.                                       |

## Offline-selectable machines

Some flows may target a machine whose daemon is offline: the backend only needs ownership to bind
a workspace, and the daemon may start later. Those flows pass `offlineSelectable` to
`SetupMachineSection`:

- `SetupMachineSection` treats every machine outside `connectedMachineIds` as offline and passes it
  as `offlineMachineIds` to `SetupMachinePicker`. The prerequisites panel then appears only when no
  machine is registered, instead of whenever nothing is connected.
- `SetupMachinePicker`'s `offlineMachineIds` rows show the "Offline" label but stay enabled and are
  not dimmed. `disabledMachineIds` keeps the old behaviour: label, dim, and refuse selection.
- The typeahead path field still needs the daemon for Browse. Callers disable Browse for an offline
  machine while leaving the text input editable.

`features/switch-workspace/` consumes these pieces (`SetupMachineSection`, `SetupFolderPickerField`,
`useSetupWorkspaceFolderPicker`, `SetupStepLayout`) and is the one user of `offlineSelectable` today.

## Machine rules

- A machine counts as connected through `useConnectedMachines`
  (`apps/webapp/src/hooks/useConnectedMachines.ts`). Use it, rather than filtering connectivity by
  hand.
- `pickDefaultMachineId.ts` is the one default rule: a chosen machine wins, otherwise the only
  connected machine is chosen. The workspace step keeps a chosen machine once it is set, even when
  another machine connects.

## Folder field

`SetupFolderPickerField.tsx` is the one folder-path field. It takes these props:

| Prop                | Meaning                                                                  |
| ------------------- | ------------------------------------------------------------------------ |
| `variant`           | `'setup'` or `'clone'`. Chooses the heading style only.                  |
| `heading`           | The visible heading.                                                     |
| `inputAriaLabel`    | The text input's accessible name.                                        |
| `waitingText`       | The caption the browser shows while its first listing loads.             |
| `value`, `onChange` | The path text.                                                           |
| `placeholder`       | The input placeholder.                                                   |
| `inputDisabled`     | Disables only the text input.                                            |
| `browseDisabled`    | Disables only the Browse button. A typed path stays editable.            |
| `picker`            | The `FolderPickerState` from `useSetupWorkspaceFolderPicker.ts`.         |
| `hint`              | Optional content under the input row, for example the clone target hint. |

Five optional props extend the field without changing the defaults above:

| Prop                  | Meaning                                                                                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `actions`             | Extra control rendered after Browse in the input row, for example an "Add root" submit button.                                                                    |
| `invalid`             | Marks the input invalid: `aria-invalid` plus the error border, instead of the normal and accent-focus border.                                                     |
| `inputRef`            | Ref to the text input, for callers that restore focus after a mutation.                                                                                           |
| `stackOnMobile`       | Below `sm`, stacks input, Browse and `actions` vertically and makes Browse full width; from `sm` the row is horizontal again.                                     |
| `browserPresentation` | `'inline'` (default) renders the browser under the input row. `'dialog'` renders it in the chatroom `Dialog`. Only the new-chatroom wizard uses `'dialog'` today. |

Browse opens the remote browser under the field by default, or in the chatroom `Dialog` when the
field is given `browserPresentation="dialog"`. It is never a native dialog. The typed input is disabled
only by the caller's `inputDisabled`. Browsing never changes it, and typing while the browser is open
neither navigates nor closes it. `waitingText` is the browser's first-load caption. `picker.error` is
the only field-level status line: a browser error shows inside the browser panel.

- `variant: 'setup'` uses the wizard heading style.
- `variant: 'clone'` uses the clone form's smaller heading.
- Both variants render the browser the same way: inline under the input row, or in the dialog. The
  error line stays under the input row in both.

## Remote folder browser

`RemoteFolderBrowser.tsx` and its parts (`RemoteFolderBrowserNav`, `RemoteFolderBrowserToolbar`,
`RemoteFolderBrowserSearch`, `RemoteFolderBrowserSearchResults`, `RemoteFolderBrowserList`,
`RemoteFolderBrowserNotice`) render the selected machine's directories under the field. That
rendering goes inside `FolderPickerDialog` when the field is in dialog presentation. The pure copy
and derivations live in `remoteFolderBrowserCopy.ts`.

- `picker.browser` is `null` while closed and a `RemoteFolderBrowserState` while open. Only
  `useSetupWorkspaceFolderPicker` (through `useRemoteFolderBrowser`) owns it.
- Browse toggles: closed → `picker.onBrowse(value)`; open → `picker.onCloseBrowser()`.
- Select calls `browser.select()` (the hook reports `listing.path` and deletes the session) and
  returns focus to the input. Cancel deletes the session and returns focus to Browse.
- The Escape ladder removes one layer per press: clear a non-empty `Filter folders` value; else
  leave an active search mode; else clear a typed search draft; else cancel the session and close
  the dialog. While mounted the panel registers with `pushOverlayDismiss`, so Escape closes the
  panel before the wizard or the switch dialog. In dialog presentation the same handler closes the
  dialog on the last step.
- The toolbar block keeps the `Filter folders` input, the hidden toggle and the counts, and adds the
  search row as its second row. The search input (`aria-label="Search folders"`) shows the
  placeholder `Search in <path>` and renders no `<form>`: Enter and the `Search` button submit the
  trimmed query. Typing sends no request. The button is disabled for an empty draft, while
  searching, when the session ended, and when no listing exists.
- A search asks the daemon to search the subtree of the folder shown in the picker. The picker
  always passes `kind: 'folder'`. The hook adapter keeps only rows with `kind === 'folder'`, so a
  file result never reaches the picker. At most 10 results render, in the backend order, with no
  client-side sorting.
- The scope bar (`[data-slot="remote-folder-browser-search-scope"]`) names the query and the root
  while search mode is active. Its `Clear search` button leaves search mode and requests the
  listing of the current folder again.
- Search states: `searching` keeps the previous view (the result rows for a re-run of the same
  query, else the directory listing) dimmed with the shared progress bar; `ready` shows the result
  rows, or the no-matches body naming the query; `error` shows the error body with `Try again`, or
  keeps the rows and adds an error notice with `Retry`; `no-response` after 15 seconds shows the
  no-response body with `Try again`, or keeps the rows and adds an out-of-date notice. A ready
  result with `complete: false` or `truncated: true` adds a warning notice.
- A result row shows the folder name, the parent folder path, the created time and the last
  modified time. A null created time shows `Created unavailable`. Arrow keys, Home and End move the
  roving focus across the rows. Activating a result leaves search mode, opens that folder and
  focuses its first row.
- Toggling `Show hidden` while a search is active re-requests the same query and root with the new
  value and keeps the rows. It does not navigate. The Refresh control reads `Refresh search` and
  re-runs the query while a search is active, and `Refresh folder` otherwise. Up, Home and a
  breadcrumb leave search mode.
- Inline is the default. `browserPresentation="dialog"` puts the same session and parts in the
  chatroom `Dialog` (`apps/webapp/src/components/ui/dialog.tsx`). The new-chatroom wizard uses it so
  the folder list is not a second scroll region inside the step body. The setup checklist,
  switch-workspace and machine project-root flows stay inline. No sheet, no toast, no stored history,
  no `daemon.pickFolder` and no native picker.

## Folder picker dialog

`FolderPickerDialog.tsx` owns the modal shell and nothing else. It renders the browser with
`layout="fill"`, caps the dialog at `max-h-[min(90dvh,40rem)]`, and keeps the browser body as the only
scroll region. It uses the browser's footer for Cancel/Select. The dialog has no close button; the
footer is the dismiss action. Initial focus is the browser heading (the browser focuses it), and
final focus returns to the input after Select or to Browse after Cancel/escape. The wizard card
height is unchanged.

## Model preset picker (agents step)

`SetupAgentTeamStep.tsx` renders `SetupPresetSection.tsx` between the workspace card and the
Agents heading. The section lists the presets for the locked machine and team only.

- A workspace target is the chatroom workspace row for the locked machine and the normalized
  folder. The latest `registeredAt` row wins. No row means the section shows its unavailable
  state and Start Agents still works from the cards.
- A pick reads the preset plan only. Setup never writes, deletes, or applies a preset, and
  never writes a saved preset selection. The pick configures cards locally.
- `setupPresetApply.ts` partitions the plan entries. An entry applies only when it names a
  shown role, the locked machine reports its harness, and the machine offers its trimmed model.
  Other roles keep their current card setup. The summary names each group.
- A pick reaches a card as a `setupPresetOverride` (harness, model, nonce). `AgentControls`
  applies it once per nonce, so a manual edit after a pick wins. A new pick sends a new nonce
  and reapplies to matched roles only.
- A chatroom, machine, team-roles, or workspace change clears the applied preset, the pending
  plan, the overrides, and the summary. Card values stay as the user set them.
- Start Agents reads the card configs. It does not read the preset.

## Consumers

- `SetupChecklistModal.tsx` renders `SetupWorkspaceStep.tsx` and `SetupAgentTeamStep.tsx`.
- The new chatroom wizard renders its machine, workspace and agent steps from
  `../../features/new-chatroom/`. Its own rules are in
  [the feature README](../../features/new-chatroom/README.md).

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import { InlineEditableTitle } from './InlineEditableTitle';

describe('InlineEditableTitle', () => {
  it('shows pencil button and enters edit mode on click', () => {
    const onStartEdit = vi.fn();

    render(
      <InlineEditableTitle
        value="My title"
        editedValue=""
        onEditedValueChange={vi.fn()}
        isEditing={false}
        onStartEdit={onStartEdit}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        inputAriaLabel="Title"
      />
    );

    expect(screen.getByText('My title')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onStartEdit).toHaveBeenCalled();
  });

  it('default display: clicking the title text does not start editing, only the pencil button does', () => {
    const onStartEdit = vi.fn();
    render(
      <InlineEditableTitle
        value="My title"
        editedValue=""
        onEditedValueChange={vi.fn()}
        isEditing={false}
        onStartEdit={onStartEdit}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        inputAriaLabel="Title"
      />
    );
    fireEvent.click(screen.getByText('My title'));
    expect(onStartEdit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(onStartEdit).toHaveBeenCalledTimes(1);
  });

  it('clickableDisplay: clicking the title text starts editing through the one title button', () => {
    const onStartEdit = vi.fn();
    render(
      <InlineEditableTitle
        value="My title"
        editedValue=""
        onEditedValueChange={vi.fn()}
        isEditing={false}
        onStartEdit={onStartEdit}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Edit sketch name"
        inputAriaLabel="Title"
        clickableDisplay
      />
    );
    const buttons = screen.getAllByRole('button', { name: 'Edit sketch name' });
    expect(buttons).toHaveLength(1);
    const button = buttons[0]!;
    expect(button.className).toContain('cursor-pointer');
    expect(button.className).toContain('w-fit');
    expect(button.className).toContain('max-w-full');
    expect(button.className).toContain('self-start');
    expect(button.className).toContain('gap-1.5');
    expect(button.querySelector('svg')).not.toBeNull();
    const nameSpan = screen.getByText('My title');
    expect(nameSpan.className.split(/\s+/)).not.toContain('flex-1');
    const pencilSlot = nameSpan.nextElementSibling;
    expect(pencilSlot).not.toBeNull();
    expect(button.contains(pencilSlot)).toBe(true);
    expect(pencilSlot?.querySelector('svg')).not.toBeNull();
    fireEvent.click(screen.getByText('My title'));
    expect(onStartEdit).toHaveBeenCalledTimes(1);
  });

  it('default display: no clickable-display shrink-wrap classes on the passive span or pencil button', () => {
    render(
      <InlineEditableTitle
        value="My title"
        editedValue=""
        onEditedValueChange={vi.fn()}
        isEditing={false}
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        inputAriaLabel="Title"
      />
    );
    const pencilButton = screen.getByRole('button', { name: 'Rename' });
    expect(pencilButton.className.split(/\s+/)).not.toContain('w-fit');
    expect(pencilButton.className.split(/\s+/)).not.toContain('max-w-full');
    expect(pencilButton.className.split(/\s+/)).not.toContain('self-start');
    expect(pencilButton.className.split(/\s+/)).not.toContain('hover:bg-chatroom-bg-hover');
    const nameSpan = screen.getByText('My title');
    expect(nameSpan.parentElement?.contains(pencilButton)).toBe(true);
    expect(screen.getAllByRole('button', { name: 'Rename' })).toHaveLength(1);
  });

  it('caret-end: entry focuses the input with the caret at the end and no text selected', () => {
    render(
      <InlineEditableTitle
        value="My title"
        editedValue="My title"
        onEditedValueChange={vi.fn()}
        isEditing
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        inputAriaLabel="Title"
        inputSelection="caret-end"
      />
    );
    const input = screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe('My title'.length);
    expect(input.selectionEnd).toBe('My title'.length);
  });

  it('default selection selects all text on editing entry', () => {
    render(
      <InlineEditableTitle
        value="My title"
        editedValue="My title"
        onEditedValueChange={vi.fn()}
        isEditing
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        inputAriaLabel="Title"
      />
    );
    const input = screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('My title'.length);
  });

  it('returns focus to the edit button when editing turns off', () => {
    const props = {
      value: 'My title',
      editedValue: 'My title',
      onEditedValueChange: vi.fn(),
      onStartEdit: vi.fn(),
      onCancel: vi.fn(),
      onSave: vi.fn(),
      editButtonTitle: 'Edit sketch name',
      inputAriaLabel: 'Title',
      clickableDisplay: true,
    };
    const { rerender } = render(<InlineEditableTitle {...props} isEditing />);
    rerender(<InlineEditableTitle {...props} isEditing={false} />);
    expect(screen.getByRole('button', { name: 'Edit sketch name' })).toHaveFocus();
  });

  it('renders save and cancel controls while editing', () => {
    render(
      <InlineEditableTitle
        value="My title"
        editedValue="Edited"
        onEditedValueChange={vi.fn()}
        isEditing
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        saveButtonTitle="Save title"
        inputAriaLabel="Title"
      />
    );

    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Edited');
    expect(screen.getByTitle('Save title')).toBeInTheDocument();
    expect(screen.getByTitle('Cancel')).toBeInTheDocument();
  });

  it('isSaveDisabled disables Save only, leaving Cancel enabled', () => {
    render(
      <InlineEditableTitle
        value="My title"
        editedValue="Edited"
        onEditedValueChange={vi.fn()}
        isEditing
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        isSaveDisabled
        editButtonTitle="Rename"
        saveButtonTitle="Save title"
        cancelButtonTitle="Cancel"
        inputAriaLabel="Title"
      />
    );
    expect(screen.getByTitle('Save title')).toBeDisabled();
    expect(screen.getByTitle('Cancel')).toBeEnabled();
  });

  it('Save stays enabled by default when isSaveDisabled is omitted', () => {
    render(
      <InlineEditableTitle
        value="My title"
        editedValue="Edited"
        onEditedValueChange={vi.fn()}
        isEditing
        onStartEdit={vi.fn()}
        onCancel={vi.fn()}
        onSave={vi.fn()}
        editButtonTitle="Rename"
        saveButtonTitle="Save title"
        inputAriaLabel="Title"
      />
    );
    expect(screen.getByTitle('Save title')).toBeEnabled();
  });
});

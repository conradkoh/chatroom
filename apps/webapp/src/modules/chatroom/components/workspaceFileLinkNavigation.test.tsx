import { fireEvent, render, screen } from '@testing-library/react';
import Markdown from 'react-markdown';
import { describe, expect, it, vi } from 'vitest';

import { chatroomRemarkPlugins } from './chatroomRemarkPlugins';
import { fullMarkdownComponents } from './markdown-utils';
import { WorkspaceFileLinkProvider } from '../context/WorkspaceFileLinkContext';

describe('workspace file link navigation', () => {
  it('passes FileLocation with line numbers when a citation link is clicked', () => {
    const onOpenFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'See apps/webapp/src/foo.ts:42-48 for auth'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts:42-48' }));

    expect(onOpenFile).toHaveBeenCalledWith({
      filePath: 'apps/webapp/src/foo.ts',
      startLine: 42,
      endLine: 48,
    });
  });

  it('passes path-only FileLocation for plain workspace paths', () => {
    const onOpenFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'Open apps/webapp/src/foo.ts now'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts' }));

    expect(onOpenFile).toHaveBeenCalledWith({
      filePath: 'apps/webapp/src/foo.ts',
    });
  });

  it('passes FileLocation when inline code contains a line citation', () => {
    const onOpenFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'Check `apps/webapp/src/foo.ts:99`'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts:99' }));

    expect(onOpenFile).toHaveBeenCalledWith({
      filePath: 'apps/webapp/src/foo.ts',
      startLine: 99,
      endLine: 99,
    });
  });
  it('opens an On Machine menu with Reveal in Finder on right-click', async () => {
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile} onRevealFile={onRevealFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'Open apps/webapp/src/foo.ts now'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.contextMenu(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts' }));

    const item = await screen.findByRole('menuitem', { name: 'Reveal in Finder' });
    expect(screen.getByText('On Machine')).toBeInTheDocument();

    fireEvent.click(item);

    expect(onRevealFile).toHaveBeenCalledWith({ filePath: 'apps/webapp/src/foo.ts' });
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it('passes the line citation filePath without the line suffix on right-click', async () => {
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile} onRevealFile={onRevealFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'See apps/webapp/src/foo.ts:42 for auth'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.contextMenu(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts:42' }));

    const item = await screen.findByRole('menuitem', { name: 'Reveal in Finder' });
    fireEvent.click(item);

    expect(onRevealFile).toHaveBeenCalledWith({
      filePath: 'apps/webapp/src/foo.ts',
      startLine: 42,
      endLine: 42,
    });
  });

  it('keeps the native menu when onRevealFile is not provided', () => {
    const onOpenFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'Open apps/webapp/src/foo.ts now'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.contextMenu(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts' }));

    expect(screen.queryByRole('menuitem', { name: 'Reveal in Finder' })).toBeNull();
    expect(screen.queryByText('On Machine')).not.toBeInTheDocument();
  });

  it('keeps left-click opening the file without opening the menu', () => {
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();

    render(
      <WorkspaceFileLinkProvider onOpenFile={onOpenFile} onRevealFile={onRevealFile}>
        <Markdown remarkPlugins={chatroomRemarkPlugins} components={fullMarkdownComponents}>
          {'Open apps/webapp/src/foo.ts now'}
        </Markdown>
      </WorkspaceFileLinkProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'apps/webapp/src/foo.ts' }));

    expect(onOpenFile).toHaveBeenCalledWith({ filePath: 'apps/webapp/src/foo.ts' });
    expect(onRevealFile).not.toHaveBeenCalled();
    expect(screen.queryByRole('menuitem', { name: 'Reveal in Finder' })).toBeNull();
  });
});

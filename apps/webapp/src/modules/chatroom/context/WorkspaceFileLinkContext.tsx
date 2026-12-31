'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';

import type { FileLocation } from '../workspace/utils/fileLocation';

interface WorkspaceFileLinkContextValue {
  onOpenFile?: (location: FileLocation) => void;
  /** Reveals a workspace file on the machine that holds the workspace. */
  onRevealFile?: (location: FileLocation) => void;
  /** When set, relative markdown links resolve against this file path. */
  baseFilePath?: string;
}

const WorkspaceFileLinkContext = createContext<WorkspaceFileLinkContextValue>({});

export function WorkspaceFileLinkProvider({
  onOpenFile,
  onRevealFile,
  baseFilePath,
  children,
}: {
  onOpenFile?: (location: FileLocation) => void;
  onRevealFile?: (location: FileLocation) => void;
  baseFilePath?: string;
  children: ReactNode;
}) {
  const parent = useContext(WorkspaceFileLinkContext);
  const value = useMemo(
    () => ({
      onOpenFile: onOpenFile ?? parent.onOpenFile,
      onRevealFile: onRevealFile ?? parent.onRevealFile,
      baseFilePath: baseFilePath ?? parent.baseFilePath,
    }),
    [
      onOpenFile,
      parent.onOpenFile,
      onRevealFile,
      parent.onRevealFile,
      baseFilePath,
      parent.baseFilePath,
    ]
  );
  return (
    <WorkspaceFileLinkContext.Provider value={value}>{children}</WorkspaceFileLinkContext.Provider>
  );
}

export function useWorkspaceFileLink(): WorkspaceFileLinkContextValue {
  return useContext(WorkspaceFileLinkContext);
}

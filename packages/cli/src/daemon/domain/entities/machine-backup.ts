/** Pure machine-backup shapes shared by the backup use case and its filesystem adapter. */

export type BackupRequestId = string;

export interface FileStat {
  isFile: boolean;
  isSymlink: boolean;
  size: number;
  mtimeMs: number;
}

export interface DirFile extends FileStat {
  name: string;
}

/** Metadata for an artifact attached to a message (wire field `attachedArtifacts`). */
export interface ArtifactMeta {
  _id: string;
  filename: string;
  description?: string;
  mimeType?: string;
}

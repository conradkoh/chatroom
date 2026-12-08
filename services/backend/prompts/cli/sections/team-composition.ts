/**
 * Team composition configuration for the shared section builders still in `../sections/`.
 *
 * Section builders accept this config so they contain no runtime derivation logic —
 * the caller (team prompt files) decides the composition. This file is removed when
 * the last section builder moves into its owning team folder.
 */

export interface TeamCompositionConfig {
  hasBuilder: boolean;
  /** Role that receives implementation delegations; default 'builder'. */
  implementationRole?: string | undefined;
}

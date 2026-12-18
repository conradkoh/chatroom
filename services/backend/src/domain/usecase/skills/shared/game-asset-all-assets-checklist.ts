/**
 * The "All assets" checklist shared by the `game-asset-2d-ai`,
 * `game-asset-3d-ai`, and `game-asset-3d-procedural` skills.
 *
 * Lives outside `modules/`, which holds one `<skill-id>/index.ts` per registry
 * skill (see `../registry.ts`). This file is a helper shared by three skills,
 * not a skill itself.
 *
 * Every line the three skills share lives here so the prompts cannot drift.
 * The Lighting line keeps the wording of the 3D checklist's own Lighting item,
 * which marks the same item once.
 */

export function formatAllAssetsChecklist(): string {
  return [
    'Name follows the project convention (type prefix, descriptive name, variant, LOD suffix); ASCII, no spaces; folder matches the asset category.',
    'File format is the one the target engine imports (glTF 2.0/GLB, FBX, PNG, WAV/OGG as named in the request). The file has no unused data (hidden meshes, unused materials, history).',
    'Style matches the named style reference: silhouette, value range, palette, level of detail, and texel density or pixel grid.',
    'Budgets in the request are met; any exceedance is called out with the measured value.',
    "**Lighting**: renders correctly under the brief's `## Lighting contract` (visible, coloured and textured, not near-black). Pass needs the asset-in-rig render under `## Lighting verification`; the rig reference render and Studio mode never support pass.",
  ]
    .map((line) => `- ${line}`)
    .join('\n');
}

// fallow-ignore-file unused-file
// The five template commands import this barrel in the next commit.
/**
 * Runtime template resolution — public exports.
 *
 * Commands import the port, the production adapter, and the warning helper
 * from this barrel so the infrastructure boundary stays one import site.
 */

export {
  CliTemplateInvalidError,
  resolveCliTemplate,
  type CliTemplateBackend,
  type CliTemplateSource,
  type ResolveCliTemplateOptions,
} from './cli-template-resolver.js';
export {
  createConvexTemplateBackend,
  getCliTemplateSource,
  warnBundledTemplateFallback,
} from './convex-template-backend.js';

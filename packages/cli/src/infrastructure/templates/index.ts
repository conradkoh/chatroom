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
} from './cli-template-resolver.js';
export {
  createConvexTemplateBackend,
  getCliTemplateSource,
  warnBundledTemplateFallback,
} from './convex-template-backend.js';

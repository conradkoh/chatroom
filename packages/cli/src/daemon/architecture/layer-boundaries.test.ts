/**
 * Daemon layer boundary guard.
 *
 * Scans every production TypeScript file under `packages/cli/src/daemon` and
 * asserts the north-star dependency table and layer rules. The scanner is a pure
 * function so the guard tests below can prove it reports forbidden imports.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const cliPackageRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const daemonRoot = join(cliPackageRoot, 'src/daemon');

type LayerName =
  | 'domain/entities'
  | 'domain/usecase'
  | 'action-stream'
  | 'inbound'
  | 'infrastructure'
  | 'services'
  | 'entry'
  | 'local-web'
  | 'ai-gateway'
  | 'ephemeral';

type DaemonSource = { path: string; source: string };
type ParsedImport = { specifier: string; typeOnly: boolean };
type Violation = { path: string; message: string };

const CORE_LAYERS: readonly LayerName[] = [
  'domain/entities',
  'domain/usecase',
  'inbound',
  'infrastructure',
  'services',
];

const SLICE_LAYERS: readonly LayerName[] = [
  'local-web',
  'ai-gateway',
  'ephemeral',
  'action-stream',
];

const ALLOWED_DAEMON_LAYER_IMPORTS: Record<LayerName, readonly LayerName[]> = {
  'domain/entities': ['domain/entities'],
  'domain/usecase': ['domain/entities', 'domain/usecase'],
  'action-stream': ['domain/entities', 'inbound', 'infrastructure', 'action-stream'],
  inbound: ['domain/entities', 'inbound'],
  infrastructure: ['domain/entities', 'infrastructure'],
  services: ['domain/entities', 'domain/usecase', 'inbound', 'infrastructure', 'services'],
  entry: [
    'domain/entities',
    'domain/usecase',
    'inbound',
    'infrastructure',
    'services',
    'local-web',
    'ai-gateway',
    'ephemeral',
    'action-stream',
    'entry',
  ],
  'local-web': [
    'domain/entities',
    'infrastructure',
    'services',
    'entry',
    'local-web',
    'ai-gateway',
  ],
  'ai-gateway': ['domain/entities', 'infrastructure', 'ai-gateway'],
  ephemeral: ['ephemeral'],
};

const LAYER_ORDER: readonly LayerName[] = [
  'domain/entities',
  'domain/usecase',
  'action-stream',
  'inbound',
  'infrastructure',
  'services',
  'entry',
  'local-web',
  'ai-gateway',
  'ephemeral',
];

function layerOf(relPath: string): LayerName | null {
  for (const layer of LAYER_ORDER) {
    if (relPath === layer || relPath.startsWith(`${layer}/`)) return layer;
  }
  return null;
}

function isDomainLayer(layer: LayerName): boolean {
  return layer === 'domain/entities' || layer === 'domain/usecase';
}

/** Every production `.ts` file under a directory, with repo-relative POSIX paths. */
function listProductionSources(dir: string, root: string = dir): DaemonSource[] {
  const sources: DaemonSource[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      sources.push(...listProductionSources(full, root));
      continue;
    }
    if (!entry.endsWith('.ts') || entry.endsWith('.test.ts') || entry.endsWith('.spec.ts')) {
      continue;
    }
    sources.push({
      path: posix.relative(root.split(sep).join('/'), full.split(sep).join('/')),
      source: readFileSync(full, 'utf8'),
    });
  }
  return sources;
}

/** True when a named import clause imports only inline type specifiers. */
function onlyTypeSpecifiers(clause: string): boolean {
  const braces = /\{([\s\S]*)\}/.exec(clause);
  if (!braces) return false;
  const items = (braces[1] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 && items.every((item) => item.startsWith('type '));
}

/** Extracts every import and re-export statement with its type-only flag. */
function parseImports(source: string): ParsedImport[] {
  const imports: ParsedImport[] = [];
  const statementRe =
    /(?:^|\n)[ \t]*(?:import|export)\s+(type\s+)?((?:(?!;)[\s\S])*?)\s+from\s+['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = statementRe.exec(source)) !== null) {
    const explicitType = Boolean(match[1]);
    const clause = match[2] ?? '';
    imports.push({
      specifier: match[3] ?? '',
      typeOnly: explicitType || onlyTypeSpecifiers(clause),
    });
  }
  const sideEffectRe = /(?:^|\n)[ \t]*import\s+['"]([^'"]+)['"]/g;
  while ((match = sideEffectRe.exec(source)) !== null) {
    imports.push({ specifier: match[1] ?? '', typeOnly: false });
  }
  return imports;
}

/** Pure CLI helpers the domain use cases may import without leaving the pure layer. */
const ALLOWED_DOMAIN_UTIL_IMPORTS = ['../utils/error-message.js', '../utils/format-timestamp.js'];

function domainExternalViolation(fromLayer: LayerName, specifier: string): string | null {
  if (specifier.startsWith('@workspace/shared/domain/')) return null;
  // `effect` is the one pure functional library allowed in domain use cases.
  if (
    fromLayer === 'domain/usecase' &&
    (specifier === 'effect' || specifier.startsWith('effect/'))
  ) {
    return null;
  }
  if (specifier.startsWith('@workspace/backend')) {
    return `domain layer must not import backend code: ${specifier}`;
  }
  if (specifier.startsWith('node:')) {
    return `domain layer must not import Node built-ins: ${specifier}`;
  }
  if (specifier === 'convex' || specifier.startsWith('convex/')) {
    return `domain layer must not import Convex: ${specifier}`;
  }
  return `${fromLayer} must not import external package: ${specifier}`;
}

/** Asserts the north-star dependency table for one set of daemon sources. */
function scanLayerBoundaries(sources: readonly DaemonSource[]): Violation[] {
  const violations: Violation[] = [];
  for (const { path: filePath, source } of sources) {
    const fromLayer = layerOf(filePath);
    if (!fromLayer) continue;
    for (const imp of parseImports(source)) {
      const { specifier } = imp;
      if (!specifier.startsWith('.')) {
        if (isDomainLayer(fromLayer)) {
          const external = domainExternalViolation(fromLayer, specifier);
          if (external) violations.push({ path: filePath, message: external });
        }
        continue;
      }

      const resolved = posix.normalize(posix.join(posix.dirname(filePath), specifier));
      if (resolved.startsWith('../') || resolved === '..') {
        const allowedUtil =
          fromLayer === 'domain/usecase' && ALLOWED_DOMAIN_UTIL_IMPORTS.includes(resolved);
        if (isDomainLayer(fromLayer) && !allowedUtil) {
          const suffix = fromLayer === 'domain/usecase' ? ' except pure CLI utils' : '';
          violations.push({
            path: filePath,
            message: `${fromLayer} must not import outside the daemon${suffix}: ${specifier}`,
          });
        }
        continue;
      }

      const toLayer = layerOf(resolved);
      if (!toLayer) continue;
      if (!ALLOWED_DAEMON_LAYER_IMPORTS[fromLayer].includes(toLayer)) {
        violations.push({
          path: filePath,
          message: `${fromLayer} must not import ${toLayer}: ${specifier}`,
        });
        continue;
      }
      if (
        (fromLayer === 'infrastructure' || fromLayer === 'inbound') &&
        toLayer === 'domain/entities' &&
        !imp.typeOnly
      ) {
        violations.push({
          path: filePath,
          message: `${fromLayer} may import domain/entities types only: ${specifier}`,
        });
      }
    }
  }
  return violations;
}

/** Finds production call sites of `.onUpdate(` outside inbound/ and slice adapters. */
function findWatchesOutsideInbound(sources: readonly DaemonSource[]): string[] {
  return sources
    .filter(
      ({ path }) => !path.startsWith('inbound/') && !path.startsWith('action-stream/adapters/')
    )
    .filter(({ source }) => /\.onUpdate\s*\(/.test(source))
    .map(({ path }) => path);
}

/** Finds module-level inbound handler registries or module-level handler slots. */
function findModuleLevelHandlerState(sources: readonly DaemonSource[]): string[] {
  const offenders: string[] = [];
  for (const { path, source } of sources) {
    if (/register\w*InboundHandler/.test(source))
      offenders.push(`${path}: register*InboundHandler`);
    if (
      path.startsWith('entry/') &&
      /^[ \t]*(?:export\s+)?(?:let|var)\s+\w*[Hh]andler\b/m.test(source)
    ) {
      offenders.push(`${path}: module-level handler variable`);
    }
  }
  return offenders;
}

/** Finds service-local `domain/` folders. */
function findServiceLocalDomainFolders(dir: string = join(daemonRoot, 'services')): string[] {
  return readdirSync(dir)
    .map((entry) => join(dir, entry))
    .filter((full) => statSync(full).isDirectory())
    .filter((full) => {
      try {
        return statSync(join(full, 'domain')).isDirectory();
      } catch {
        return false;
      }
    })
    .map((full) => posix.relative(daemonRoot.split(sep).join('/'), full.split(sep).join('/')));
}

/** Finds entry files that hold feature logic (handle*, fulfill*, process*). */
function findEntryFeatureFiles(sources: readonly DaemonSource[]): string[] {
  return sources
    .filter(({ path }) => path.startsWith('entry/'))
    .filter(({ path }) => /^(?:handle|fulfill|process)/.test(posix.basename(path)))
    .map(({ path }) => path);
}

describe('daemon layer boundaries', () => {
  const sources = listProductionSources(daemonRoot);

  it('imports only the layers allowed by the dependency table', () => {
    expect(scanLayerBoundaries(sources)).toEqual([]);
  });

  it('keeps core layers free of slice imports', () => {
    const offenders = sources.flatMap(({ path, source }) => {
      const layer = layerOf(path);
      if (!layer || !CORE_LAYERS.includes(layer)) return [];
      return parseImports(source)
        .filter((imp) => imp.specifier.startsWith('.'))
        .map((imp) => ({
          path,
          resolved: posix.normalize(posix.join(posix.dirname(path), imp.specifier)),
        }))
        .filter(({ resolved }) => SLICE_LAYERS.some((slice) => resolved.startsWith(`${slice}/`)))
        .map(({ path: offender, resolved }) => `${offender} -> ${resolved}`);
    });
    expect(offenders).toEqual([]);
  });

  it('keeps core layers free of entry imports', () => {
    const offenders = sources.flatMap(({ path, source }) => {
      const layer = layerOf(path);
      if (!layer || !CORE_LAYERS.includes(layer)) return [];
      return parseImports(source)
        .filter((imp) => imp.specifier.startsWith('.'))
        .map((imp) => ({
          path,
          resolved: posix.normalize(posix.join(posix.dirname(path), imp.specifier)),
        }))
        .filter(({ resolved }) => resolved === 'entry' || resolved.startsWith('entry/'))
        .map(({ path: offender, resolved }) => `${offender} -> ${resolved}`);
    });
    expect(offenders).toEqual([]);
  });

  it('keeps domain imports pure', () => {
    const offenders = sources.flatMap(({ path, source }) => {
      const layer = layerOf(path);
      if (!layer || !isDomainLayer(layer)) return [];
      return parseImports(source)
        .filter(
          (imp) =>
            imp.specifier.startsWith('@workspace/backend') ||
            imp.specifier.startsWith('node:') ||
            imp.specifier.startsWith('convex/') ||
            imp.specifier === 'convex' ||
            imp.specifier.endsWith('api.js') ||
            imp.specifier.endsWith('api.ts')
        )
        .map((imp) => `${path} -> ${imp.specifier}`);
    });
    expect(offenders).toEqual([]);
  });

  it('keeps every Convex watch inside inbound/', () => {
    expect(findWatchesOutsideInbound(sources)).toEqual([]);
  });

  it('keeps handler slots out of module scope', () => {
    expect(findModuleLevelHandlerState(sources)).toEqual([]);
  });

  it('keeps service folders free of a local domain folder', () => {
    expect(findServiceLocalDomainFolders()).toEqual([]);
  });

  it('keeps handle/fulfill/process feature files out of entry/', () => {
    expect(findEntryFeatureFiles(sources)).toEqual([]);
  });
});

describe('layer boundary scanner (guard proof)', () => {
  it('reports a forbidden domain import', () => {
    const violations = scanLayerBoundaries([
      {
        path: 'domain/usecase/fake.ts',
        source: "import { x } from '../../infrastructure/local/x.js';\n",
      },
    ]);
    expect(violations).toEqual([
      {
        path: 'domain/usecase/fake.ts',
        message: 'domain/usecase must not import infrastructure: ../../infrastructure/local/x.js',
      },
    ]);
  });

  it('reports a backend import in the domain', () => {
    const violations = scanLayerBoundaries([
      {
        path: 'domain/usecase/fake.ts',
        source: "import type { X } from '@workspace/backend/src/domain/entities/agent.js';\n",
      },
    ]);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain('backend');
  });

  it('reports a core-to-slice import', () => {
    const violations = scanLayerBoundaries([
      {
        path: 'infrastructure/local/harness/fake.ts',
        source: "import { x } from '../../../ai-gateway/index.js';\n",
      },
    ]);
    expect(violations).toEqual([
      {
        path: 'infrastructure/local/harness/fake.ts',
        message: 'infrastructure must not import ai-gateway: ../../../ai-gateway/index.js',
      },
    ]);
  });

  it('reports a value import of a domain entity from infrastructure', () => {
    const violations = scanLayerBoundaries([
      {
        path: 'infrastructure/local/fake.ts',
        source: "import { helper } from '../../domain/entities/helper.js';\n",
      },
    ]);
    expect(violations).toEqual([
      {
        path: 'infrastructure/local/fake.ts',
        message:
          'infrastructure may import domain/entities types only: ../../domain/entities/helper.js',
      },
    ]);
  });

  it('reports a core layer importing entry', () => {
    const violations = scanLayerBoundaries([
      {
        path: 'services/task-service/fake.ts',
        source: "import { x } from '../../entry/daemon-services.js';\n",
      },
    ]);
    expect(violations).toEqual([
      {
        path: 'services/task-service/fake.ts',
        message: 'services must not import entry: ../../entry/daemon-services.js',
      },
    ]);
  });

  it('reports a watch outside inbound and a module-level handler slot', () => {
    const sources: DaemonSource[] = [
      { path: 'services/task-service/fake.ts', source: 'wsClient.onUpdate(api.x, () => {});' },
      { path: 'entry/fake.ts', source: 'let handler: Handler | undefined;' },
    ];
    expect(findWatchesOutsideInbound(sources)).toEqual(['services/task-service/fake.ts']);
    expect(findModuleLevelHandlerState(sources)).toEqual([
      'entry/fake.ts: module-level handler variable',
    ]);
  });

  it('reports a domain entity importing effect or a CLI util', () => {
    const violations = scanLayerBoundaries([
      { path: 'domain/entities/fake.ts', source: "import { Effect } from 'effect';\n" },
      {
        path: 'domain/entities/fake-util.ts',
        source: "import { formatTimestamp } from '../../../utils/format-timestamp.js';\n",
      },
      {
        path: 'domain/usecase/fake.ts',
        source: "import { getErrorMessage } from '../../../utils/convex-error.js';\n",
      },
    ]);
    expect(violations).toEqual([
      {
        path: 'domain/entities/fake.ts',
        message: 'domain/entities must not import external package: effect',
      },
      {
        path: 'domain/entities/fake-util.ts',
        message:
          'domain/entities must not import outside the daemon: ../../../utils/format-timestamp.js',
      },
      {
        path: 'domain/usecase/fake.ts',
        message:
          'domain/usecase must not import outside the daemon except pure CLI utils: ../../../utils/convex-error.js',
      },
    ]);
  });

  it('reports an entry feature file', () => {
    const sources: DaemonSource[] = [
      { path: 'entry/handle-machine-command.ts', source: '' },
      { path: 'entry/fulfill-write.ts', source: '' },
      { path: 'entry/process-runs.ts', source: '' },
      { path: 'entry/socket-handlers.ts', source: '' },
    ];
    expect(findEntryFeatureFiles(sources)).toEqual([
      'entry/handle-machine-command.ts',
      'entry/fulfill-write.ts',
      'entry/process-runs.ts',
    ]);
  });
});

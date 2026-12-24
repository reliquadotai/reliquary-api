// Writes test/fixtures/platform-v1.openapi.json from the platform's V1_OPENAPI.
// Usage: node scripts/sync-platform-openapi.mjs <platform checkout>   (Node 24 strips the TypeScript types)
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';

const root = resolve(process.argv[2] ?? '');
assert(process.argv[2], 'usage: node scripts/sync-platform-openapi.mjs <platform checkout>');

// The spec module imports its siblings without an extension.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts') && !/\.[a-z]+$/i.test(specifier))
        return next(specifier + '.ts', context);
      throw error;
    }
  },
});
let spec;
try {
  ({ V1_OPENAPI: spec } = await import(pathToFileURL(`${root}/shared/openapi/v1.ts`).href));
} finally {
  hooks.deregister();
}
assert(spec?.paths, 'V1_OPENAPI has no paths');
await writeFile(new URL('../test/fixtures/platform-v1.openapi.json', import.meta.url), JSON.stringify(spec, null, 2) + '\n');
console.log(`wrote ${Object.keys(spec.paths).length} paths`);

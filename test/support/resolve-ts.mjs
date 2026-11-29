// Test-only resolve hook for `npm test`.
//
// Node's type stripping runs the .ts files as they are, and Node does not add
// an extension to a relative import. The app code is written for Next.js
// (moduleResolution "bundler"), so lib/rss-parser.ts imports './error-utils',
// not './error-utils.ts'. This hook retries such a relative specifier with
// '.ts', then '/index.ts', then '.js', so a test can import the real modules
// unchanged. The app build never loads this file.
//
// Two more rules let a test import a route handler as it is:
// - '@/x' is the tsconfig path alias for the repo root ('@/*' -> './*').
// - 'next/server' has no "exports" map, so Node's ESM resolver wants
//   'next/server.js'. A bare 'next/<name>' that fails is retried with '.js'.
import { registerHooks } from 'node:module';

const ROOT = new URL('../../', import.meta.url);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) specifier = new URL(specifier.slice(2), ROOT).href;
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND' || /\.[cm]?[jt]sx?$/.test(specifier)) throw error;
      if (/^next\/[a-z-]+$/.test(specifier)) return nextResolve(specifier + '.js', context);
      const relative = specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('file:');
      if (!relative) throw error;
      for (const suffix of ['.ts', '/index.ts', '.js']) {
        try {
          return nextResolve(specifier + suffix, context);
        } catch {
          // try the next suffix
        }
      }
      throw error;
    }
  },
});

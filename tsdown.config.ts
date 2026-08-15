/** Build the Host ESM plugin and one DSH browser module-table bundle. */

import { builtinModules } from 'node:module'
import type { UserConfig } from 'tsdown'

const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map(id => `node:${id}`)])
const CLIENT_EXTERNALS = [
  'react',
  'react/jsx-runtime',
]

type BuildPlugin = NonNullable<UserConfig['plugins']>

function purityGate(): BuildPlugin {
  return {
    name: 'dsh-playwright-client-purity',
    resolveId(source: string) {
      if (NODE_BUILTINS.has(source)) throw new Error(`browser bundle cannot import Node builtin ${source}`)
      if (source.startsWith('@deepseek-ai/')) {
        throw new Error(`browser bundle may only type-import ${source}; runtime collaboration uses Cordis services`)
      }
      return null
    },
  }
}

export default [
  {
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
  {
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    target: 'node22.19.0',
    dts: false,
    clean: false,
    external: CLIENT_EXTERNALS,
    noExternal: (id: string) => CLIENT_EXTERNALS.includes(id) ? undefined : true,
    plugins: [purityGate()],
    outputOptions: {
      entryFileNames: 'client.cjs',
      banner: 'window.__ModuleLoader__.load({ id: "dsh-playwright", factory: (require) => {',
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      codeSplitting: false,
    },
  },
] satisfies UserConfig[]

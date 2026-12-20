import { build } from 'esbuild'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Keep ESM import.meta.url and native dependencies resolvable beside node_modules.
const temp = await mkdtemp(resolve('node_modules/.chutu-tests-'))
try {
  for (const name of (await readdir('tests')).filter(file => file.endsWith('.test.ts'))) {
    const outfile = join(temp, name + '.mjs')
    await build({ entryPoints: [join('tests', name)], bundle: true, format: 'esm', platform: 'node', packages: 'external', outfile })
    await import(pathToFileURL(outfile).href)
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}

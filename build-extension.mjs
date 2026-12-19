import * as esbuild from 'esbuild'
import fs from "node:fs/promises"
import {copyToAppPlugin, copyManifestPlugin, commonConfig} from "./build.helpers.mjs"
import parseArgs from "minimist"

process.loadEnvFile('.env')

const outDir = `dist/mxlint`
// Path to the Mendix app folder (the one containing the .mpr). Can be overridden with MX_APP_DIR.
const appDir = process.env.MX_APP_DIR ?? ""
const extensionDirectoryName = "extensions"

const entryPoints = [
    {
        in: 'src/main/index.ts',
        out: 'main'
    },
    {
        in: 'src/ui/pane.ts',
        out: 'pane'
    }
]

const args = parseArgs(process.argv.slice(2))
// Chunk names change on every build; start clean so old chunks are not shipped along.
await fs.rm(outDir, { recursive: true, force: true })
const buildContext = await esbuild.context({
  ...commonConfig,
  outdir: outDir,
  plugins: [copyManifestPlugin(outDir), copyToAppPlugin(appDir, outDir, extensionDirectoryName)],
  entryPoints
})

if('watch' in args) {
    await buildContext.watch();
}
else {
    await buildContext.rebuild();
    await buildContext.dispose();
}

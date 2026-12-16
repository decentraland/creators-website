import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { defineConfig, loadEnv, type Plugin, type PluginOption } from 'vite'
import { checks } from '@dcl-regenesislabs/wearable-validator'

const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'))
const pkg = readJson('./package.json') as { version: string }
const validatorVersion = (
  readJson('./node_modules/@dcl-regenesislabs/wearable-validator/package.json') as { version: string }
).version
// The rule book's title for each check id, read here so no page loads the validator just to name a check.
const checkTitles = Object.fromEntries(Object.entries(checks).map(([check, { title }]) => [check, title]))

// Source maps are emitted and uploaded only when the deploy workflow passes a token. Local builds and
// the CI build check keep producing no maps at all, so nothing extra can ever reach the CDN.
const sentryUpload = Boolean(process.env.SENTRY_AUTH_TOKEN)

/**
 * The ONE release identifier: the maps are uploaded under it and the runtime reports it (via the
 * `__SENTRY_RELEASE__` define). Sentry applies a map only when the two strings are identical, so
 * deriving both from here is what keeps them from drifting apart and leaving every stack minified.
 */
const sentryRelease = `creators-website@${pkg.version}`

const UI2_PREVIEW = /decentraland-ui2[\\/]dist[\\/]components[\\/]WearablePreview[\\/]WearablePreview\.js(\?.*)?$/
const UI2_ORIGIN_CHECK = /if \(origin !== baseUrl \|\| !event\.data\?\.type\)\s*return;/

/**
 * decentraland-ui2's WearablePreview acts on READY and LOAD from any preview iframe on the page. A READY from another
 * one makes it post its model before its own iframe is listening, and it never sends it again. This makes its handler
 * drop messages that aren't from its own iframe; it goes away once ui2 checks the sender itself.
 */
function ui2PreviewSenderCheck(mustApply: boolean): Plugin {
  let applied = false
  return {
    // The dev pre-bundle cache keys on this name, not on the rewrite: after changing it, run `vite --force`.
    name: 'ui2-preview-sender-check',
    enforce: 'pre',
    transform(code, id) {
      if (!UI2_PREVIEW.test(id)) return null
      if (!UI2_ORIGIN_CHECK.test(code)) {
        this.error('decentraland-ui2 changed its preview message handler: update or drop ui2PreviewSenderCheck')
      }
      applied = true
      const patched = code.replace(
        UI2_ORIGIN_CHECK,
        // On the same line, so the module's source map still points at the right lines.
        check => `${check} if (event.source !== iframeRef.current?.contentWindow) return;`
      )
      return { code: patched, map: null }
    },
    buildEnd(error) {
      if (mustApply && !error && !applied) this.error('ui2PreviewSenderCheck never saw decentraland-ui2')
    }
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  const envVariables = loadEnv(mode, process.cwd())

  return {
    define: {
      __SENTRY_RELEASE__: JSON.stringify(sentryRelease),
      __VALIDATOR_VERSION__: JSON.stringify(validatorVersion),
      __CHECK_TITLES__: JSON.stringify(checkTitles)
    },
    // ES workers can code-split, so the validation worker loads the rule book as its own chunk.
    worker: { format: 'es' },
    plugins: [
      react(),
      { ...ui2PreviewSenderCheck(true), apply: 'build' },
      ...(sentryUpload
        ? [
            // The plugin is declared `=> any`; pin it to vite's own plugin type so the spread stays typed.
            sentryVitePlugin({
              org: process.env.SENTRY_ORG,
              project: process.env.SENTRY_PROJECT,
              authToken: process.env.SENTRY_AUTH_TOKEN,
              release: { name: sentryRelease },
              // The build machine doesn't need to phone home about itself.
              telemetry: false,
              // Upload, then delete: a .map served from the CDN would publish the whole source.
              sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] }
            }) as PluginOption
          ]
        : [])
    ],
    resolve: {
      alias: [
        { find: '~', replacement: fileURLToPath(new URL('./src', import.meta.url)) },
        // Its `browser` field is a UMD bundle whose default export Vite can't interop; use the ESM build.
        { find: /^lottie-react$/, replacement: 'lottie-react/build/index.es.js' }
      ],
      // decentraland-ui2 nests its own @emotion/styled; two emotion copies means two ThemeContexts,
      // so MUI's theme provider never reaches ui2's styled components.
      dedupe: ['@emotion/react', '@emotion/styled']
    },
    // Vite only appends the trailing slash to relative bases; the CDN URL is absolute, so without it
    // `${BASE_URL}overview/…` glues onto the version segment.
    ...(command === 'build' ? { base: envVariables.VITE_BASE_URL?.replace(/([^/])$/, '$1/') } : undefined),
    // 'hidden': the maps are written for the upload but no `sourceMappingURL` comment is emitted, so
    // the shipped bundles don't point the CDN at files that were deleted right after they went up.
    build: {
      sourcemap: sentryUpload ? 'hidden' : false,
      // Without it every icon ships wherever the `~/components/Icons` barrel lands (the entry chunk), not only
      // in the chunks that render it.
      rolldownOptions: {
        treeshake: {
          moduleSideEffects: [{ test: /[\\/]src[\\/]components[\\/]Icons[\\/].*\.tsx$/, sideEffects: false }]
        }
      }
    },
    // The dev server pre-bundles dependencies apart from the plugins above.
    optimizeDeps: { rolldownOptions: { plugins: [ui2PreviewSenderCheck(false)] } },
    server: {
      // Proxy the auth app so sign-in stays same-origin on localhost (shared identity storage).
      // Vercel previews get the same via the rewrite in vercel.json — keep the two in step. Real
      // deploys (decentraland.<tld>) need neither: /auth is genuinely same-origin there.
      // Regexp key on purpose: a plain '/auth' prefix would also proxy /authorizations.
      proxy: {
        '^/auth(/|$)': {
          target: 'https://decentraland.zone',
          changeOrigin: true,
          secure: false,
          followRedirects: true,
          ws: true
        }
      }
    }
  }
})

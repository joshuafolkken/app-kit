import adapter from '@sveltejs/adapter-cloudflare'
import package_json from './package.json' with { type: 'json' }
import { security_csp } from './src/lib/security/csp.ts'

/** @type {import('@sveltejs/kit').Config} */
const config = {
	compilerOptions: {
		runes: true,
	},
	vitePlugin: {
		// Our `runes: true` above is global and would also force third-party
		// components under node_modules into runes mode. Some still ship legacy
		// syntax (e.g. `export let`), which is illegal in runes mode and breaks
		// compilation. Let Svelte auto-detect the mode for dependencies instead,
		// so each compiles in its own intended mode while our own code stays runes.
		dynamicCompileOptions({ filename, compileOptions }) {
			if (filename.includes('node_modules') && compileOptions.runes) {
				return { runes: undefined }
			}
		},
	},
	kit: {
		adapter: adapter(),

		// The policy and the reasoning behind each directive: src/lib/security/csp.ts. Read from the
		// source file, since this config loads before anything is built.
		csp: security_csp.POLICY,

		// The released version instead of SvelteKit's default build timestamp, so `/_app/version.json`
		// and the footer (`version` from `$app/environment`) both tell which release is running.
		version: { name: package_json.version },
	},
}

export default config

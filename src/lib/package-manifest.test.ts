import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cloudflare_sync } from './cloudflare/sync.js'

const ENCODING = 'utf8'
const MANIFEST = 'package.json'
const SCOPED_NAME = '@joshuafolkken/app-kit'
const REPOSITORY_URL = 'git+https://github.com/joshuafolkken/app-kit.git'
const ESLINT_PRESET_DIR = 'eslint'
const SCOPED_PACKAGE_SEGMENTS = 2

interface Manifest {
	name: string
	publishConfig?: { registry?: string; access?: string }
	repository?: { url?: string }
	dependencies?: Record<string, string>
	peerDependencies?: Record<string, string>
	files?: ReadonlyArray<string>
	types?: string
	svelte?: string
	exports?: Record<string, unknown>
}

function load_manifest(): Manifest {
	return JSON.parse(readFileSync(MANIFEST, ENCODING)) as Manifest
}

// Phase 0 (#30): the whole kit -> app-kit -> consumers program depends on the
// package being published under the @joshuafolkken scope. These lock the published
// identity so a rename revert fails CI.
describe('package publish contract', () => {
	it('is named under the @joshuafolkken scope', () => {
		expect(load_manifest().name).toBe(SCOPED_NAME)
	})

	// #226: the publish job names its own registry. A manifest-level registry would override the
	// job's `--registry` and could send the public publish somewhere else.
	it('publishes with public access and leaves the registry to the publish job', () => {
		const { publishConfig: publish_config } = load_manifest()

		expect(publish_config?.registry).toBeUndefined()
		expect(publish_config?.access).toBe('public')
	})

	// npm trusted publishing checks the provenance against the manifest's repository URL.
	it('names its GitHub repository for npm provenance', () => {
		expect(load_manifest().repository?.url).toBe(REPOSITORY_URL)
	})
})

function is_published_source(template: string, published: ReadonlyArray<string>): boolean {
	return published.some((entry) => template === entry || template.startsWith(`${entry}/`))
}

// `josh-app sync` reads every overlay source out of the INSTALLED package, so a path missing
// from `files` fails only in a consumer — never in this repo, where the file is right there on
// disk. That is how the k6 scenarios could regress silently once they stopped living under the
// already-published templates/, so the coupling gets an explicit guard. Matching is by files-entry
// prefix, not top-level directory: the workflow masters ship as exact-file entries
// (`.github/workflows/dast.yml`) precisely so the rest of `.github` stays unpublished (#156).
describe('published files cover the overlay sources', () => {
	it('publishes every path the sync overlay seeds from', () => {
		const published = load_manifest().files ?? []
		const sources = [...cloudflare_sync.SEED_ENTRIES, ...cloudflare_sync.MANAGED_COPY_ENTRIES]
		const unpublished = sources
			.map((entry) => entry.template)
			.filter((template) => !is_published_source(template, published))

		expect(unpublished).toEqual([])
	})
})

const INTERNAL_MODULES = [
	'check',
	'cloudflare',
	'dast',
	'lint-guards',
	'process',
	'shot',
	'verify',
] as const

// @sveltejs/package 4 (#320) splits its output into dist/src (runtime) and dist/types
// (declarations). A `files` exclusion naming only dist/<module> matches neither, and nothing else
// fails when that happens: the internal modules are silently published.
describe('internal modules stay out of the published output', () => {
	it.each(INTERNAL_MODULES)('excludes %s from both dist/src and dist/types', (module_name) => {
		expect(load_manifest().files).toContain(`!dist/*/${module_name}/**`)
	})
})

// publint checks `exports` but not the legacy top-level `svelte` field, so a stale path there
// survives a green build (#320).
describe('legacy entry fields', () => {
	it('name the same files as the root export', () => {
		const { types, svelte, exports } = load_manifest()

		expect(exports?.['.']).toEqual({ types, svelte })
	})
})

const PRESET_MODULE_EXTENSIONS = ['.js', '.mjs', '.cjs']
// A declaration file's imports are erased before anything runs, so they are resolved through the
// `types` condition and never through a runtime one. Counting them would mean asking a type-only
// import to satisfy a runtime contract it is not subject to.
const DECLARATION_SUFFIX = '.d.ts'

function list_files_by_extension(
	directory: string,
	extensions: ReadonlyArray<string>,
): Array<string> {
	return readdirSync(directory, { recursive: true, encoding: ENCODING })
		.filter((entry) => !entry.endsWith(DECLARATION_SUFFIX))
		.filter((entry) => extensions.some((extension) => entry.endsWith(extension)))
		.map((entry) => path.join(directory, entry))
}

const IMPORT_SPECIFIER_PATTERNS = [
	// `import x from '...'` / `export ... from '...'`
	/from\s+['"]([^'"]+)['"]/gu,
	// side-effect imports: `import '...'`
	/^import\s+['"]([^'"]+)['"]/gmu,
	// dynamic `import('...')` and CJS `require('...')`
	/(?:import|require)\(\s*['"]([^'"]+)['"]\s*\)/gu,
]

function extract_import_specifiers(source: string): Array<string> {
	return IMPORT_SPECIFIER_PATTERNS.flatMap((pattern) =>
		source
			.matchAll(pattern)
			.map((match) => match[1] ?? '')
			.toArray(),
	)
}

/** Every module specifier imported by any file of the given extensions under `directory`. */
function collect_imported_specifiers(
	directory: string,
	extensions: ReadonlyArray<string>,
): Array<string> {
	return list_files_by_extension(directory, extensions).flatMap((file) =>
		extract_import_specifiers(readFileSync(file, ENCODING)),
	)
}

function is_bare_specifier(specifier: string): boolean {
	return specifier !== '' && !specifier.startsWith('.') && !isBuiltin(specifier)
}

function to_package_name(specifier: string): string {
	const segments = specifier.split('/')
	const length = specifier.startsWith('@') ? SCOPED_PACKAGE_SEGMENTS : 1

	return segments.slice(0, length).join('/')
}

function collect_preset_package_imports(): Array<string> {
	const names = collect_imported_specifiers(ESLINT_PRESET_DIR, PRESET_MODULE_EXTENSIONS)
		.filter((specifier) => is_bare_specifier(specifier))
		.map((specifier) => to_package_name(specifier))

	return [...new Set(names)]
}

// Regression guard for #74: the shipped ESLint preset (eslint/**/*.js) is executed
// inside the consumer's node_modules, where app-kit's devDependencies are NOT
// installed. Every package the preset imports must therefore be declared as a
// regular dependency or a peerDependency, or consumers hit ERR_MODULE_NOT_FOUND.
describe('shipped eslint preset dependencies', () => {
	it('declares every package imported by eslint/**/*.js outside devDependencies', () => {
		const manifest = load_manifest()
		const declared = new Set([
			...Object.keys(manifest.dependencies ?? {}),
			...Object.keys(manifest.peerDependencies ?? {}),
		])
		const undeclared = collect_preset_package_imports().filter((name) => !declared.has(name))

		expect(undeclared).toEqual([])
	})

	it('ships eslint-plugin-svelte as a regular dependency', () => {
		expect(load_manifest().dependencies).toHaveProperty('eslint-plugin-svelte')
	})
})

const TEMPLATES_DIR = 'templates'
// Every extension a seeded spec could be authored in, not just the `.ts` used today — a template
// added as plain `.js` tomorrow would otherwise slip past the coverage check below, which is the
// one dimension this whole guard exists to cover.
const TEMPLATE_MODULE_EXTENSIONS = ['.ts', ...PRESET_MODULE_EXTENSIONS]

// #132: each subpath a consumer may import from a plain Node runner, paired with the file it must
// resolve to. `.`, `./theme` and `./i18n` are deliberately absent — their built modules re-export
// runes (`$state`), which plain Node cannot execute at all, so a `default` condition there would
// trade a precise "subpath is not exported" for a baffling "$state is not defined" at load time.
const NODE_RESOLVABLE_SUBPATHS: ReadonlyArray<readonly [string, string]> = [
	['./security', 'dist/src/security/index.js'],
	['./security/e2e', 'dist/src/security/e2e.js'],
]

function subpath_to_specifier(subpath: string): string {
	return `${SCOPED_NAME}${subpath.slice(1)}`
}

function specifier_to_subpath(specifier: string): string {
	return `.${specifier.slice(SCOPED_NAME.length)}`
}

/**
 * Resolve a bare specifier through Node's own algorithm, under the condition set a consumer's
 * Playwright run uses (`["node", "import"]`, no `svelte`). Throws when the subpath is not exported.
 * `import.meta.resolve` performs no I/O, so this holds whether or not `dist/` has been built.
 */
function resolve_from_plain_node(specifier: string): string {
	const script = `process.stdout.write(import.meta.resolve(${JSON.stringify(specifier)}))`

	return execFileSync(process.execPath, ['--input-type=module', '-e', script], {
		encoding: ENCODING,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
}

function collect_template_subpaths(): Array<string> {
	const own = collect_imported_specifiers(TEMPLATES_DIR, TEMPLATE_MODULE_EXTENSIONS)
		.filter((specifier) => to_package_name(specifier) === SCOPED_NAME)
		.map((specifier) => specifier_to_subpath(specifier))

	return [...new Set(own)]
}

// Regression guard for #132: `./security/e2e` shipped with only `types` + `svelte` conditions, so
// Playwright — which transpiles specs and runs them in Node, resolving with ["node", "import"] —
// matched neither and reported the subpath as not exported. The distributed security-headers net
// therefore failed to COLLECT in every consumer: not skipped, not failed, never loaded.
//
// Re-running Playwright HERE would not have caught it. app-kit's own copy of the spec rewrites the
// consumer's `@joshuafolkken/app-kit/security/e2e` import to `$lib/security/e2e.js` (see
// workflow-distribution.test.ts), so this repo's E2E never touches the export map at all — only a
// consumer does. Resolving the subpath the way a consumer's runner does is the guard.
describe('published subpaths resolve for the runner that consumes them (#132)', () => {
	it.each(NODE_RESOLVABLE_SUBPATHS)('resolves %s without the svelte condition', (subpath, file) => {
		const resolved = resolve_from_plain_node(subpath_to_specifier(subpath))

		expect(resolved).toBe(pathToFileURL(path.resolve(file)).href)
	})

	// Ties the contract to what is actually distributed: a template seeded into `src/routes` is run
	// by the consumer's Playwright, so every app-kit subpath it names has to be in the list above.
	it('covers every app-kit subpath the distributed templates import', () => {
		const imported = collect_template_subpaths()
		const contracted = new Set(NODE_RESOLVABLE_SUBPATHS.map(([subpath]) => subpath))

		// A template that imports nothing from app-kit would make the filter below vacuously pass.
		expect(imported).not.toEqual([])
		expect(imported.filter((subpath) => !contracted.has(subpath))).toEqual([])
	})
})

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = process.cwd()
const CLI_PATH = path.join(REPO_ROOT, 'scripts/josh-app.ts')
const CONFIG_FILE = 'josh-app.config.json'
const SCAN_OFF = '{ "verify": { "dast": false } }'
const VITE_CONFIG = 'vite.config.ts'
const CUSTOM_SCENARIO = 'k6/custom.js'
// What `sv create` scaffolds, and what `josh-app init` switches to the Cloudflare adapter.
const ADAPTER_AUTO = '@sveltejs/adapter-auto'
const ADAPTER_STATIC = '@sveltejs/adapter-static'
// `--import tsx` resolves from the working directory, which for the preflight is a project outside
// this repository, so the loader is named by its absolute URL there.
const TSX_LOADER = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href

function tracked_file_state(): Map<string, { mtime_ns: bigint; size: bigint }> {
	const files = execFileSync(
		'/usr/bin/git',
		[
			'-c',
			`safe.directory=${REPO_ROOT}`,
			'ls-files',
			'--cached',
			'--others',
			'--exclude-standard',
			'-z',
		],
		{
			cwd: REPO_ROOT,
		},
	)
	const paths = files.toString().split('\0').filter(Boolean)
	const state = new Map<string, { mtime_ns: bigint; size: bigint }>()

	for (const file of paths) {
		const file_path = path.join(REPO_ROOT, file)
		if (!existsSync(file_path)) continue

		const stats = statSync(file_path, { bigint: true })

		state.set(file, { mtime_ns: stats.mtimeNs, size: stats.size })
	}

	return state
}

describe('josh-app self-sync preflight', () => {
	it.each(['start', 'init', 'sync', 'i', 'sy'])(
		'refuses %s before writing to its own repository',
		(command) => {
			const files_before = tracked_file_state()
			const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, command], {
				cwd: REPO_ROOT,
				encoding: 'utf8',
			})

			expect(result.error).toBeUndefined()
			expect(result.status).toBe(1)
			expect(result.stderr).toContain('Refusing to sync: this is @joshuafolkken/app-kit')
			expect(tracked_file_state()).toEqual(files_before)
		},
	)
})

// Runs the CLI with the throwaway project directory as both cwd and PATH, so only the executables a
// test writes there resolve, then removes the directory.
function run_isolated_cli(
	project_root: string,
	args: ReadonlyArray<string>,
): ReturnType<typeof spawnSync> {
	try {
		return spawnSync(process.execPath, ['--import', TSX_LOADER, CLI_PATH, ...args], {
			cwd: project_root,
			encoding: 'utf8',
			env: { ...process.env, PATH: project_root },
		})
	} finally {
		rmSync(project_root, { recursive: true, force: true })
	}
}

// `adapter` is what the project's vite.config.ts imports; undefined is a project without one.
function run_preflight(
	config: string | undefined,
	adapter: string | undefined,
): ReturnType<typeof spawnSync> {
	const project_root = mkdtempSync(path.join(tmpdir(), 'app-kit-start-'))

	if (config !== undefined) writeFileSync(path.join(project_root, CONFIG_FILE), config)

	if (adapter !== undefined) {
		writeFileSync(path.join(project_root, VITE_CONFIG), `import adapter from '${adapter}'\n`)
	}

	return run_isolated_cli(project_root, ['start:preflight'])
}

// What kit's `josh start` runs before its first step when its plan pushes (#283). The empty project
// directory doubles as PATH, so no `docker` resolves — the same as a machine without a daemon.
describe('josh-app start:preflight', () => {
	it('fails without Docker, naming how to start it and how to turn the scan off', () => {
		const result = run_preflight(undefined, ADAPTER_AUTO)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain('Start Docker')
		expect(result.stderr).toContain('set verify.dast to false in josh-app.config.json')
	})

	it('passes without Docker once the project turned the scan off', () => {
		const result = run_preflight(SCAN_OFF, ADAPTER_AUTO)

		expect(result.status).toBe(0)
		expect(result.stderr).toBe('')
	})

	// #291: the pre-push hook previews the Cloudflare build output, so a project that cannot produce
	// it is refused here — before `gh repo create` — instead of leaving an empty repository behind.
	it.each([{ adapter: ADAPTER_STATIC }, { adapter: undefined }])(
		'fails a project whose config is on $adapter, naming the Cloudflare adapter',
		({ adapter }) => {
			const result = run_preflight(SCAN_OFF, adapter)

			expect(result.status).toBe(1)
			expect(result.stderr).toContain('no SvelteKit config here uses @sveltejs/adapter-cloudflare')
			expect(result.stderr).toContain('https://svelte.dev/docs/kit/adapter-cloudflare')
		},
	)
})

// A stub `k6` passes the install check, so the run stops at the missing scenario — before any build —
// and the message names the scenario the CLI handed over.
describe('josh-app load', () => {
	it.each([
		{ args: ['load', CUSTOM_SCENARIO], scenario: CUSTOM_SCENARIO },
		{ args: ['load:stress'], scenario: 'k6/stress-test.js' },
		{ args: ['load'], scenario: 'k6/load-test.js' },
	])('runs $scenario for $args', ({ args, scenario }) => {
		const project_root = mkdtempSync(path.join(tmpdir(), 'app-kit-load-'))

		writeFileSync(path.join(project_root, 'k6'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

		const result = run_isolated_cli(project_root, args)

		expect(result.status).toBe(1)
		expect(result.stderr).toContain(`could not find the k6 scenario at ${scenario}.`)
	})
})

describe('josh-app command help', () => {
	it.each([
		{ args: [] },
		{ args: ['help'] },
		{ args: ['--help'] },
		{ args: ['-h'] },
		{ args: ['--all'] },
	])('prints help for $args', ({ args }) => {
		const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
			cwd: REPO_ROOT,
			encoding: 'utf8',
		})

		expect(result.status).toBe(0)
		expect(result.stdout).toContain('version [--upgrade]')
		expect(result.stdout).toContain('check:ci')
		expect(result.stdout).toContain('start [options]')
	})

	it.each([
		{ args: ['unknown'] },
		{ args: ['version', '--wrong'] },
		{ args: ['init', '--wrong'] },
		{ args: ['verify', '--wrong'] },
	])('rejects $args before side effects', ({ args }) => {
		const result = spawnSync(process.execPath, ['--import', 'tsx', CLI_PATH, ...args], {
			cwd: REPO_ROOT,
			encoding: 'utf8',
		})

		expect(result.status).toBe(1)
		expect(result.stderr).toMatch(
			/Unknown command|takes no extra arguments|accepts only|does not accept options/u,
		)
	})
})

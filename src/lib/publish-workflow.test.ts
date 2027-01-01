import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { process_runner } from './process/runner.js'

const WORKFLOW = '.github/workflows/publish.yml'
const NPM_JOB = 'publish-npm'
const GITHUB_REGISTRY = 'https://npm.pkg.github.com'
const NPM_REGISTRY = 'https://registry.npmjs.org'
const PUBLISH_TIMEOUT = 30_000
// The whole line: `npm-package-contents` is a separate artifact that shares the prefix.
const ARTIFACT_NAME_RE = /^ +name: npm-package$/mu
// A job header is a two-space-indented key under `jobs:`; its body is every deeper-indented line.
const JOB_RE = /^ {2}(?<name>[\w-]+):\n(?<body>(?:(?: {4}.*)?\n)+)/gmu

function read_jobs(): Map<string, string> {
	const [, jobs_section = ''] = readFileSync(WORKFLOW, 'utf8').split(/^jobs:\n/mu, 2)
	const jobs = [...jobs_section.matchAll(JOB_RE)].map((match): [string, string] => [
		match.groups?.['name'] ?? '',
		match.groups?.['body'] ?? '',
	])

	return new Map(jobs)
}

function job(name: string): string {
	return read_jobs().get(name) ?? ''
}

function prepare_publish_fixture(directory: string): void {
	const repository = path.join(directory, 'repository')

	mkdirSync(repository)
	writeFileSync(
		path.join(repository, 'package.json'),
		JSON.stringify({ name: '@joshuafolkken/publish-fixture', version: '1.0.0' }),
	)
	expect(job(NPM_JOB)).toContain(`registry-url: '${NPM_REGISTRY}'`)
	// The repository maps the scope to another registry, so the job has a config to override.
	writeFileSync(path.join(repository, '.npmrc'), `@joshuafolkken:registry=${GITHUB_REGISTRY}\n`)
	expect(
		process_runner.run_command(
			'npm',
			['pack', '--ignore-scripts', '--pack-destination', directory],
			repository,
		).status,
	).toBe(0)
	writeFileSync(path.join(directory, '.npmrc'), `@joshuafolkken:registry=${NPM_REGISTRY}\n`)
}

function dry_run_publish(directory: string): ReturnType<typeof spawnSync> {
	const command = /^ {8}run: (?<command>cd .*npm publish .+)$/mu.exec(job(NPM_JOB))?.groups?.[
		'command'
	]

	expect(command).toBeDefined()

	return spawnSync('/bin/bash', ['-e', '-c', `${command} --dry-run --ignore-scripts`], {
		encoding: 'utf8',
		timeout: PUBLISH_TIMEOUT,
		cwd: path.join(directory, 'repository'),
		env: {
			...process.env,
			RUNNER_TEMP: directory,
			TARBALL: 'joshuafolkken-publish-fixture-1.0.0.tgz',
			PUBLISH_TAG: 'latest',
			NPM_CONFIG_USERCONFIG: path.join(directory, '.npmrc'),
		},
	})
}

// Releases go to public npm only; GitHub Packages receives no new versions (kit#7492).
describe('publish workflow', () => {
	it('packs once, without publish credentials, before publishing', () => {
		expect(job('pack')).toContain('pnpm pack --out "$RUNNER_TEMP/$TARBALL"')
		expect(job('pack')).toMatch(ARTIFACT_NAME_RE)
		expect(job('pack')).not.toMatch(/(?:packages|id-token): write/u)
	})

	it('publishes the packed artifact without rebuilding it', () => {
		expect(job(NPM_JOB)).toMatch(/^ {4}needs: pack$/mu)
		expect(job(NPM_JOB)).toMatch(ARTIFACT_NAME_RE)
		expect(job(NPM_JOB)).toContain('TARBALL: ${{ needs.pack.outputs.tarball }}')
		expect(job(NPM_JOB)).not.toMatch(/(?:pnpm install|pnpm pack|pnpm run)/u)
	})

	it.each(['pack', NPM_JOB])(
		'runs %s only on a release tag without overriding its checkout',
		(name) => {
			expect(job(name)).toContain("if: startsWith(github.ref, 'refs/tags/v')")
			expect(job(name)).not.toMatch(/^ +ref:/mu)
		},
	)
})

describe('publish permissions', () => {
	it('neither publishes to GitHub Packages nor holds its write permission', () => {
		const source = readFileSync(WORKFLOW, 'utf8')

		expect(source).not.toContain(GITHUB_REGISTRY)
		expect(source).not.toContain('packages: write')
	})

	it('publishes to npm with OIDC and without any user config scope mapping', () => {
		const body = job(NPM_JOB)

		expect(body).toContain('id-token: write')
		expect(body).toContain(
			`npm publish "$TARBALL" --access public --tag "$PUBLISH_TAG" --registry ${NPM_REGISTRY} --userconfig /dev/null`,
		)
	})

	it('never hands the npm job a long-lived npm token', () => {
		expect(job(NPM_JOB)).not.toMatch(/NPM_TOKEN/u)
	})
})

describe('publish registry resolution', () => {
	it(
		'routes publish-npm to its registry despite conflicting scope configuration',
		() => {
			const directory = mkdtempSync(path.join(tmpdir(), 'app-kit-publish-'))

			try {
				prepare_publish_fixture(directory)
				const result = dry_run_publish(directory)

				expect(result.error).toBeUndefined()
				expect(result.status).toBe(0)
				expect(`${String(result.stdout)}${String(result.stderr)}`).toContain(
					`Publishing to ${NPM_REGISTRY}`,
				)
			} finally {
				rmSync(directory, { recursive: true, force: true })
			}
		},
		PUBLISH_TIMEOUT,
	)
})

// #265: kit's distributed github-release.yml waits for the run titled `Publish <tag>` of
// publish.yml before creating the release (joshuafolkken/kit#3138), so the title is a contract.
describe('publish workflow release hand-off', () => {
	it('dispatches on the release tag and titles each run Publish <tag>', () => {
		const source = readFileSync(WORKFLOW, 'utf8')

		expect(source).toMatch(/^run-name: Publish \$\{\{ github\.ref_name \}\}$/mu)
		expect(source).toMatch(/^ {2}workflow_dispatch:$/mu)
		expect(readFileSync('.github/workflows/auto-tag.yml', 'utf8')).toContain(
			'gh workflow run publish.yml --ref "$TAG"',
		)
	})
})

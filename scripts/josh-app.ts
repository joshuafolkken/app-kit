import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app_check } from '#check/check.js'
import { cloudflare_init } from '#cloudflare/init.js'
import { cloudflare_install } from '#cloudflare/install.js'
import { cloudflare_orchestrate } from '#cloudflare/orchestrate.js'
import { cloudflare_scaffold } from '#cloudflare/scaffold.js'
import { app_self_sync } from '#cloudflare/self-sync.js'
import { cloudflare_sync } from '#cloudflare/sync.js'
import { app_dast } from '#dast/dast.js'
import { app_load } from '#load/load.js'
import { command_args } from '#process/command-args.js'
import { EnvironmentError } from '#process/environment-error.js'
import { app_shot } from '#shot/shot.js'
import { app_verify } from '#verify/verify.js'
import { app_version } from '#version/version.js'

// esbuild bundles this to dist/scripts/josh-app.js; SELF_DIR is the running bin's own directory
// (version uses it for running-binary detection). The package root (with templates/) is found by
// walking up to app-kit's own package.json — a fixed `../..` would be wrong when this entry runs
// from source via the repo's `josh-app` script (scripts/ is one level deep, dist/scripts/ two).
const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_NAME = '@joshuafolkken/app-kit'

function resolve_package_root(start: string): string {
	const root = cloudflare_orchestrate.find_package_root(start, PACKAGE_NAME)
	if (root !== undefined) return root

	throw new Error(`Cannot locate ${PACKAGE_NAME} from ${start}`)
}

const PACKAGE_ROOT = resolve_package_root(SELF_DIR)

const INIT_MESSAGE = '✅ josh-app: applied the SvelteKit + Cloudflare layer to this project.'
const SYNC_MESSAGE = '✅ josh-app: re-synced the SvelteKit + Cloudflare overlay.'
const EXIT_USAGE = 1
// A prerequisite the user can fix (e.g. Docker not running) — distinct in intent from a usage
// error, though both are non-zero so CI and the pre-push hook block either way.
const EXIT_ENVIRONMENT = 1

// process.argv[0] is node, [1] is this script, [2] is the first user argument.
const COMMAND_ARG_INDEX = 2
// verify receives the pushed file list (lefthook `{push_files}`) as its remaining arguments, and
// `shot` its route list; both start at the same position.
const FILE_ARGS_START_INDEX = 3

// Orchestrate kit's framework-agnostic base (`josh init`) first, then apply the app-kit overlay —
// one command delivers base + overlay without app-kit duplicating kit's managed file list.
function run_init(): void {
	if (app_self_sync.did_refuse_self_sync(PACKAGE_ROOT, process.cwd())) return

	cloudflare_orchestrate.run_base_init(process.cwd(), process.argv.slice(FILE_ARGS_START_INDEX))
	const changes = cloudflare_init.run_init(process.cwd(), PACKAGE_ROOT)

	console.info(cloudflare_sync.summarize(changes))
	cloudflare_install.install_added_dependencies(changes, process.cwd())
	console.info(INIT_MESSAGE)
}

// Orchestrate kit's base (`josh sync`) first, then apply the app-kit overlay (scripts, seeds, and
// the SvelteKit-line reconciliation in cspell / tsconfig) — base + overlay in one command.
function run_sync(): void {
	if (app_self_sync.did_refuse_self_sync(PACKAGE_ROOT, process.cwd())) return

	cloudflare_orchestrate.run_base_sync(process.cwd())
	const changes = cloudflare_sync.apply_overlay(process.cwd(), PACKAGE_ROOT)

	console.info(cloudflare_sync.summarize(changes))
	cloudflare_install.install_added_dependencies(changes, process.cwd())
	console.info(SYNC_MESSAGE)
}

function exit_on_failure(code: number): void {
	if (code !== 0) process.exit(code)
}

// kit's `josh start` (git, the first commit, the GitHub repository, the setup PR) with `josh-app
// init` as its initialize step, so the overlay lands in the first commit. Refused in app-kit's own
// repository before kit runs, since kit would otherwise commit and publish whatever init left.
function run_start(): void {
	if (app_self_sync.did_refuse_self_sync(PACKAGE_ROOT, process.cwd())) return

	const args = process.argv.slice(FILE_ARGS_START_INDEX)

	exit_on_failure(cloudflare_orchestrate.run_base_start(process.cwd(), args))
}

// `version` shows the installed-vs-latest report; `version:upgrade` upgrades and exits non-zero
// only when a pnpm upgrade fails. Both delegate to kit's shared version library.
function run_version(): void {
	app_version.run_check(SELF_DIR)
}

function run_version_upgrade(): void {
	exit_on_failure(app_version.run_upgrade(SELF_DIR))
}

// SvelteKit type-check commands hosted by app-kit (the receiver for kit#628's removal of kit's
// `check:svelte*`): `check` is the fast incremental dev loop, `check:ci` the strict CI variant.
function run_check(): void {
	exit_on_failure(app_check.run_check(process.cwd()))
}

function run_check_ci(): void {
	exit_on_failure(app_check.run_check_ci(process.cwd()))
}

// A fixable prerequisite (a missing Docker daemon for `dast`/`verify`, a missing k6 binary or
// unseeded scenario for `load`) is reported as a plain actionable line; anything else keeps its
// stack trace, so a real defect is never disguised as an environment problem.
function report_environment_error(error: unknown): never {
	if (!(error instanceof EnvironmentError)) throw error

	console.error(error.message)
	process.exit(EXIT_ENVIRONMENT)
}

// What kit's `josh start` runs before its first step when its plan pushes: the pre-push hook's own
// prerequisites (a Docker daemon, unless the project turned the scan off, and a config that builds
// for Cloudflare), so a push that would be refused is caught before the GitHub repository exists.
function run_start_preflight(): void {
	try {
		app_verify.preflight_push(process.cwd())
		cloudflare_scaffold.assert_deployable(process.cwd())
	} catch (error) {
		report_environment_error(error)
	}
}

// Dynamic baseline security scan against the running preview server — the one layer that probes
// the real HTTP surface, which the static analyzers (CodeQL, Sonar, OSV) structurally cannot see.
async function run_dast(): Promise<void> {
	try {
		const status = await app_dast.run_dast(process.cwd())

		console.info(app_dast.describe_result(status))
		exit_on_failure(status)
	} catch (error) {
		report_environment_error(error)
	}
}

// Manual load test: build, boot the preview, run the k6 scenario against it, tear it down. Not a
// pre-push hook and not scheduled by default — a load test reports numbers that need a baseline to
// interpret, so it is run intentionally rather than gating every push (app-kit#95).
async function execute_load(scenario: string | undefined): Promise<void> {
	try {
		const status = await app_load.run_load(process.cwd(), { scenario })

		console.info(app_load.describe_result(status))
		exit_on_failure(status)
	} catch (error) {
		report_environment_error(error)
	}
}

// `load` runs the seeded baseline; an optional trailing argument runs any scenario of yours
// (`josh-app load path/to/scenario.js`).
async function run_load(): Promise<void> {
	await execute_load(process.argv[FILE_ARGS_START_INDEX])
}

// `load:stress` is a first-class shortcut for the seeded "attacking" throughput-ceiling scenario.
async function run_load_stress(): Promise<void> {
	await execute_load(app_load.STRESS_SCENARIO_FILE)
}

// Build once, boot the preview once, screenshot every requested route against that single server,
// tear it down. The mechanism behind the completion gate's "look at the rendered result" rule
// (app-kit#200): `josh-app shot / /blog` writes PNGs an agent can read back from a fixed directory.
// A usage error (no routes, a relative route) is reported as one — routes.ts raises it before any
// build starts, so there is nothing to tear down.
async function run_shot(): Promise<void> {
	const argv = process.argv.slice(FILE_ARGS_START_INDEX)

	try {
		const result = await app_shot.run_shot(process.cwd(), argv)

		console.info(app_shot.describe_result(result.outcomes))
		exit_on_failure(result.status)
	} catch (error) {
		report_environment_error(error)
	}
}

// Unified pre-push runtime gate: build once, boot the preview once, run E2E and (only when a
// header/cookie-affecting file changed) the ZAP scan against that single server, tear it down.
// The pushed file list arrives as the trailing arguments (lefthook `{push_files}`).
async function run_verify(): Promise<void> {
	const files = command_args.verify_files(process.argv.slice(FILE_ARGS_START_INDEX))

	try {
		exit_on_failure(await app_verify.run_verify(process.cwd(), files))
	} catch (error) {
		report_environment_error(error)
	}
}

const VERSION = 'version'
const VERSION_UPGRADE = 'version:upgrade'

// A Map (not an object literal) so a command name carrying a colon (`version:upgrade`) stays a
// plain string key rather than an object property that the naming-convention rule would reject.
// `dast` is async (it awaits the preview server's readiness), so the handler type admits both.
const COMMAND_HANDLERS = new Map<string, () => void | Promise<void>>([
	['start', run_start],
	['start:preflight', run_start_preflight],
	['init', run_init],
	['sync', run_sync],
	['check', run_check],
	['check:ci', run_check_ci],
	['dast', run_dast],
	['load', run_load],
	['load:stress', run_load_stress],
	['shot', run_shot],
	['verify', run_verify],
	[VERSION, run_version],
	[VERSION_UPGRADE, run_version_upgrade],
])

function fail_usage(message: string): never {
	console.error(message)
	process.exit(EXIT_USAGE)
}

async function run(command: string | undefined): Promise<void> {
	const parsed = command_args.parse(command, process.argv.slice(FILE_ARGS_START_INDEX))

	if (parsed.kind === 'help') {
		console.info(command_args.HELP_MESSAGE)

		return
	}

	if (parsed.kind === 'error') fail_usage(parsed.message)

	const handler = COMMAND_HANDLERS.get(parsed.command)
	if (handler === undefined) fail_usage(`Unknown command: ${parsed.command}`)

	await handler()
}

await run(process.argv[COMMAND_ARG_INDEX])

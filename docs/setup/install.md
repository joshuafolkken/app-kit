# Install app-kit

The detailed version of the [Quick start](../../README.md#quick-start). app-kit runs kit's base setup first and then applies the SvelteKit + Cloudflare overlay, so one command gives a project both. Check the [prerequisites](./prerequisites.md) first.

## 1. Choose the registry

Releases of app-kit are published to [public npm](https://www.npmjs.com/package/@joshuafolkken/app-kit) only. GitHub Packages keeps the versions already there and receives no new ones.

**New users: nothing to set up.** With no `@joshuafolkken:registry` mapping anywhere, pnpm installs app-kit and kit from public npm without a token. Check it with `pnpm config get "@joshuafolkken:registry"`: `undefined` means public npm.

**Existing GitHub Packages users: move to public npm to get new releases.** A machine or project that already routes the `@joshuafolkken` scope to GitHub Packages can still install the versions published there, with the token described below, but newer versions never arrive. See [Move an existing project to public npm](#move-an-existing-project-to-public-npm).

### Authenticate to GitHub Packages

GitHub Packages requires a token even for public packages. Set it up once per machine:

1. Get a token from the `gh` CLI and persist `NODE_AUTH_TOKEN`: kit's [authentication.md §1](https://github.com/joshuafolkken/kit/blob/main/docs/authentication.md#1-get-a-token-from-the-gh-cli).
2. Route the `@joshuafolkken` scope to GitHub Packages in your user-level `~/.npmrc`:

   ```ini
   @joshuafolkken:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
   ```

   `${NODE_AUTH_TOKEN}` stays a literal placeholder: pnpm expands it at install time, so no secret is written to disk. The token needs the `read:packages` scope. Without it, install fails with `ERR_PNPM_FETCH_401`.

On a fresh checkout of a project that already uses app-kit, `pnpm config get "@joshuafolkken:registry"` shows the effective registry, including your user-level mapping.

A deploy builder that installs from GitHub Packages has no `~/.npmrc`, so it needs its own setup: [deploy-authentication.md](../deploy-authentication.md). A project that installs from public npm needs none: `josh-app init` writes no GitHub Packages credential into its `.npmrc`, and Cloudflare Workers Builds needs no `NODE_AUTH_TOKEN` or `PNPM_CONFIG_NPMRC_AUTH_FILE`.

### Move an existing project to public npm

kit's `josh registry:migrate` does the move. app-kit adds no command of its own; `josh-app sync` only tidies up after it.

> **Migrate before you sync.** The `dast.yml` and `load.yml` workflows that `josh-app sync` copies install from public npm and carry no GitHub Packages registry, token or `packages: read` permission. In a project that still installs any package from GitHub Packages, expect their install step to fail authentication after the sync.

1. **Migrate.** From the project root, on a clean working tree:

   ```bash
   pnpm josh registry:migrate
   ```

   It looks up every `@joshuafolkken/*` version in `pnpm-lock.yaml` on public npm, app-kit and kit included. If any of them is not published there, it changes nothing and exits with `Migration blocked: unpublished on npm: …`, naming each one. Upgrade those packages to a version that is on public npm and run it again. Otherwise it points the project `.npmrc` at `@joshuafolkken:registry=https://registry.npmjs.org/`, rewrites the lockfile's tarball and integrity entries to public npm, and confirms the result with a lockfile-only install. If that check fails, it restores the files. It reads `~/.npmrc` but never writes it, keeps every other `.npmrc` line, and a second run reports `Already using public npm; no changes made.`

2. **Sync.** Run `pnpm exec josh-app sync`. It removes the `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` line an earlier sync added. A token you wrote yourself, and a line you commented out, stay as they are. A later sync does not add the line back while the project routes the scope to public npm. The credential is keyed by host, not scope, so while another scope or the default registry in the project `.npmrc` still points at `npm.pkg.github.com`, sync keeps the line: those packages still need it.

3. **Reinstall.** Run `pnpm install` and commit `.npmrc` and `pnpm-lock.yaml`. Then, unless another scope or the default registry in the project `.npmrc` still points at GitHub Packages, remove the GitHub Packages credential from the Cloudflare Workers Builds environment ([deploy-authentication.md](../deploy-authentication.md#after-moving-to-public-npm)).

The project `.npmrc` route takes precedence over a user-level `~/.npmrc` mapping, so other projects on the same machine can stay on GitHub Packages. A global install (`pnpm add -g`) reads only the user-level mapping. To install the global CLI from public npm, remove the `@joshuafolkken:registry` line from `~/.npmrc`.

## 2. Install

```bash
pnpm add -D --allow-build=esbuild @joshuafolkken/app-kit
```

The `--allow-build` flag approves the `esbuild` build script app-kit's dependencies bring in. pnpm 12 refuses to finish an install that ignored a build script, so without it `pnpm add` exits with `ERR_PNPM_IGNORED_BUILDS`. The flag also records the approval under `allowBuilds` in `pnpm-workspace.yaml`, so later installs need no flags.

app-kit has to be one of the project's `devDependencies`: `josh-app init` wires its presets into the scaffolded `eslint.config.js`, `tsconfig.json`, cspell and lefthook config, and those imports resolve only from there. kit comes with it as a peer, and `pnpm exec josh-app` runs the project's copy. A global install (`pnpm add -g @joshuafolkken/app-kit`) is optional; it lets you type `josh-app` without `pnpm exec`.

> **Version-age gotcha.** A supply-chain safety delay (`minimum-release-age`, 24h) can resolve a bare `pnpm add -g @joshuafolkken/app-kit` to an **older** published version. While the version you want is still inside its 24h window, pin it and skip the age gate:
>
> ```bash
> pnpm add -g @joshuafolkken/app-kit@<version> --safe-chain-skip-minimum-package-age
> ```
>
> Once the target version ages past 24h, a bare `pnpm add -g @joshuafolkken/app-kit` resolves to the latest.

## 3. Set up

From the root of a SvelteKit project:

```bash
pnpm exec josh-app start
pnpm josh gate
```

`josh-app start` runs kit's [`josh start`](https://github.com/joshuafolkken/kit/blob/main/docs/init.md) with `josh-app init` as its setup step: it creates the Git repository if there is none, sets the project up, makes the first commit, creates the GitHub repository and its labels, and — when `main` already has history — opens a pull request with the setup instead. It always uses kit's full profile, which the SvelteKit + Cloudflare overlay needs. Its other options are kit's, passed through unchanged: `--yes` (no prompts), `--github` (consent to the GitHub steps when unattended) and `--public`. It needs `gh` signed in, kit 1.1387.0 or later and [a running Docker daemon](./prerequisites.md#4-start-docker-or-turn-the-pre-push-scan-off): the first push runs the ZAP scan in the pre-push hook, so when the run is going to push, `josh-app start` checks for the daemon first and stops before it creates anything when there is none. A project that [turned the pre-push scan off](../dast.md#turn-the-pre-push-scan-off) is not asked for Docker.

The same check reads the adapter: the pre-push hook previews the Cloudflare build output, so a project whose `vite.config.ts` (`svelte.config.js` before SvelteKit 3) imports neither `@sveltejs/adapter-cloudflare` nor `@sveltejs/adapter-auto` is stopped before anything is created, with the adapter to switch to. A project on `adapter-auto` passes, because the setup step switches it.

To set up the files only, without Git or GitHub, run `pnpm exec josh-app init` instead. `josh-app init` runs kit's framework-agnostic `josh init` first, then applies the SvelteKit + Cloudflare overlay on top: the managed `package.json` scripts, the SvelteKit config lines, the Cloudflare `wrangler.jsonc` worker name and the seeded files (`_headers`, `zap-baseline.conf`, `josh-app.config.json`, the security-headers E2E spec and the k6 scenarios). What kit's base creates is described in kit's [init.md](https://github.com/joshuafolkken/kit/blob/main/docs/init.md).

### What init completes in a fresh `sv create` project

`sv create` leaves a project that cannot pass the pre-push `josh-app verify` yet. `josh-app init` fills the three gaps once, and the result is yours — `josh-app sync` never rewrites any of them:

| Gap                                                                                     | What init does                                                                                                                                              | Left alone when                                                                               |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The scaffold uses `@sveltejs/adapter-auto`, which builds nothing for Cloudflare locally | Switches the import to `@sveltejs/adapter-cloudflare`, drops `adapter-auto` from `package.json` and runs `pnpm add --save-dev @sveltejs/adapter-cloudflare` | The config imports any other adapter                                                          |
| No server hook applies the header baseline to SSR pages                                 | Seeds `src/hooks.server.ts`                                                                                                                                 | Any `src/hooks.server.*` exists                                                               |
| No Content-Security-Policy is configured                                                | Adds `csp: security_csp.POLICY` beside the adapter, imported from `@joshuafolkken/app-kit/security`                                                         | The config already sets `csp`, or its adapter line is not the scaffold's `adapter: adapter()` |

The adapter range is pnpm's choice, not app-kit's. app-kit names at most a major: a SvelteKit 2 project gets `@sveltejs/adapter-cloudflare@7`, because the adapter's `latest` is built for SvelteKit 3. A project that keeps its own hook or config adds the baseline and the policy by hand: [security-headers.md](../security-headers.md).

## Next

- Keep it current: [Update app-kit](../how-to/update-app-kit.md).
- Every command: [cli.md](../cli.md).
- Import the runtime features and presets: [package-api.md](../package-api.md).
- Apply the security-header baseline in your server hook: [security-headers.md](../security-headers.md).

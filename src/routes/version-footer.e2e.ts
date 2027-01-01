import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { security_headers_e2e } from '$lib/security/e2e.js'

const package_json = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const PAGES = ['/', '/demo', '/demo/playwright']

for (const path of PAGES) {
	test(`shows the package version in the footer of ${path}`, async ({ page }) => {
		await page.goto(path)
		await expect(page.locator('footer')).toHaveText(`v${package_json.version}`)
	})
}

test('publishes the package version in /_app/version.json', async ({
	request,
	baseURL: base_url,
}) => {
	// The file is a build output, so the dev server has none; CI runs this against the preview.
	test.skip(
		await security_headers_e2e.is_development_server(request, base_url),
		'/_app/version.json exists only in a build',
	)

	const response = await request.get('/_app/version.json')

	expect(await response.json()).toStrictEqual({ version: package_json.version })
})

<script lang="ts">
	import { version } from '$app/environment'
	import './layout.css'

	const { children } = $props()
</script>

<!-- eslint-disable-next-line @typescript-eslint/no-unsafe-call -->
{@render children()}

<footer class="text-sm text-gray-500">v{version}</footer>

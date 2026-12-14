<script lang="ts">
	import HomeChoosePath from '$lib/components/HomeChoosePath.svelte';
	import HomeDetailPanel from '$lib/components/HomeDetailPanel.svelte';
	import HomeHero from '$lib/components/HomeHero.svelte';
	import HomeMetrics from '$lib/components/HomeMetrics.svelte';
	import HomeWorksWith from '$lib/components/HomeWorksWith.svelte';
	import { homeDefaults } from '$lib/config/home';
</script>

<HomeHero title={homeDefaults['home.hero.title']} subtitle={homeDefaults['home.hero.subtitle']} />
<HomeMetrics />
<HomeWorksWith />
<HomeDetailPanel />
<HomeChoosePath />

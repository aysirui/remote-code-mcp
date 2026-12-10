<script setup lang="ts">
defineProps<{ title: string; description: string }>()
</script>

<template>
  <section class="runtime-page">
    <header class="runtime-page-heading">
      <div class="runtime-heading-copy">
        <h1>{{ title }}</h1>
        <p>{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="runtime-actions runtime-page-actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="runtime-page-body">
      <slot />
    </div>
  </section>
</template>

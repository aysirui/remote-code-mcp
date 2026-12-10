<script setup lang="ts">
defineProps<{ title?: string; description?: string }>()
</script>

<template>
  <section class="runtime-panel">
    <header v-if="title || description || $slots.actions" class="runtime-panel-heading">
      <div class="runtime-heading-copy">
        <h2 v-if="title">{{ title }}</h2>
        <p v-if="description">{{ description }}</p>
      </div>
      <div v-if="$slots.actions" class="runtime-actions">
        <slot name="actions" />
      </div>
    </header>
    <div class="runtime-panel-body">
      <slot />
    </div>
  </section>
</template>

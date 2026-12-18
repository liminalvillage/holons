<!--
SPDX-License-Identifier: AGPL-3.0-or-later
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

A key, drawn: six rings, each an arc whose start and sweep are read from the
key's own bytes. The same key always draws the same seal, and two keys almost
never the same one, so a person can learn to recognise theirs at a glance —
which a row of 64 hex characters never allows. With no key it is the plain
mark of the service: rings within rings.
-->
<script lang="ts">
  let { pubkey = "", size = 56, title = "" }: { pubkey?: string; size?: number; title?: string } = $props();

  const RINGS = 6;

  function arc(r: number, start: number, sweep: number): string {
    const a = (deg: number) => ((deg - 90) * Math.PI) / 180;
    const x1 = 50 + r * Math.cos(a(start));
    const y1 = 50 + r * Math.sin(a(start));
    const x2 = 50 + r * Math.cos(a(start + sweep));
    const y2 = 50 + r * Math.sin(a(start + sweep));
    return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${sweep > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  }

  const rings = $derived.by(() => {
    const hex = /^[0-9a-f]{64}$/.test(pubkey) ? pubkey : "";
    return Array.from({ length: RINGS }, (_, i) => {
      const r = 46 - i * 7.2;
      if (!hex) return { r, d: "", w: 3 };
      // Two bytes a ring: where it starts, how far it runs (never a full turn).
      const start = (parseInt(hex.slice(i * 4, i * 4 + 2), 16) / 256) * 360;
      const sweep = 96 + (parseInt(hex.slice(i * 4 + 2, i * 4 + 4), 16) / 255) * 216;
      return { r, d: arc(r, start, sweep), w: 3.6 };
    });
  });
  const dot = $derived(/^[0-9a-f]{64}$/.test(pubkey) ? (parseInt(pubkey.slice(60, 62), 16) / 256) * 360 : 0);
</script>

<svg viewBox="0 0 100 100" width={size} height={size} role={title ? "img" : "presentation"} aria-label={title || undefined} aria-hidden={title ? undefined : "true"}>
  {#each rings as ring, i}
    {#if ring.d}
      <path d={ring.d} fill="none" stroke="var(--ink)" stroke-width={ring.w} stroke-linecap="round" />
    {:else if i % 2 === 0}
      <circle cx="50" cy="50" r={ring.r} fill="none" stroke="var(--ink)" stroke-width={pubkey ? 0 : 5} />
    {/if}
  {/each}
  {#if pubkey}
    <circle cx={50 + 3.4 * Math.cos((dot * Math.PI) / 180)} cy={50 + 3.4 * Math.sin((dot * Math.PI) / 180)} r="3.4" fill="var(--go)" />
  {:else}
    <circle cx="50" cy="50" r="6" fill="var(--go)" />
  {/if}
</svg>

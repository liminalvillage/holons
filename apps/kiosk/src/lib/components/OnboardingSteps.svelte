<script lang="ts">
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // A holon's onboarding steps as a newcomer sees them, drawn as a strand:
  // each step is a segment of it in its own hue (`stepHue`), the ones behind
  // them ticked, the one they are on open with its cards hanging off it, the
  // rest waiting, and at its end the link they are walking towards. What a
  // card lets them do (Done, the profile form, a hint) is the slot's, so the
  // newcomer's screen and an ambassador's preview draw the same list.
  import {
    stepHue,
    type OnboardingCardView,
    type OnboardingStepView,
  } from "$lib/onboarding";
  import type { IconName } from "$lib/icons";
  import { t } from "$lib/i18n";
  import Icon from "./Icon.svelte";

  export let steps: OnboardingStepView[];

  // Only here so the slot's `let:card` is typed.
  const asCard = (c: OnboardingCardView) => c;

  /** Who ticks a card, as its mark. */
  const MARK: Record<OnboardingCardView["confirm"], IconName> = {
    self: "disc",
    admin: "handshake",
    profile: "user-circle",
  };

  const num = (i: number) => String(i + 1).padStart(2, "0");
  /** A link as it reads: without its scheme or a trailing slash. */
  const shown = (href: string) =>
    href.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
</script>

<ol class="strand">
  {#each steps as step, i (step.id)}
    <li
      class="step {step.state}"
      style:--g={stepHue(i)}
      aria-current={step.state === "current" ? "step" : undefined}
    >
      <span class="node" aria-hidden="true">
        {#if step.state === "done"}<Icon name="check" />{/if}
      </span>
      <div class="content">
        <p class="num">
          <span>{$t("onb.stepN", { n: num(i) })}</span>
          {#if step.state === "done"}
            <span class="ticked"><Icon name="check" />{$t("onb.tick")}</span>
          {/if}
        </p>
        <h2 class="stitle">{step.title}</h2>
        {#if step.state === "current"}
          <ul class="cards">
            {#each step.cards as card (card.id)}
              <li class="card" class:done={card.done}>
                <span class="ico" aria-hidden="true"
                  ><Icon
                    name={card.done ? "check" : MARK[card.confirm]}
                  /></span
                >
                <h3 class="ctitle">
                  {card.title}{#if card.done}<span class="sr"
                      >: {$t("onb.tick")}</span
                    >{/if}
                </h3>
                {#if card.description || card.link || !card.done}
                  <div class="more">
                    {#if card.description}<p class="desc">
                        {card.description}
                      </p>{/if}
                    {#if card.link}
                      <a
                        class="link"
                        href={card.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        ><Icon name="arrow-up-right" /><span
                          >{shown(card.link)}</span
                        ></a
                      >
                    {/if}
                    {#if !card.done}<slot card={asCard(card)} />{/if}
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </li>
  {/each}
  {#if steps.length}
    <li class="step end">
      <span class="node" aria-hidden="true"><Icon name="link" /></span>
      <div class="content">
        <p class="num"><span>{$t("front.howLinked")}</span></p>
      </div>
    </li>
  {/if}
</ol>

<style>
  .strand {
    list-style: none;
    margin: 0;
    padding: 0;
    container-type: inline-size;
  }

  /* ── A step: its node on the strand, its words beside it ── */
  .step {
    /* The step's hue arrives as --g (a ground, never text as is). */
    --node: 2.4rem;
    --g-ink: color-mix(in srgb, var(--g, var(--teal)) 34%, var(--ink));
    position: relative;
    display: grid;
    grid-template-columns: var(--node) minmax(0, 1fr);
    column-gap: 1rem;
    padding-bottom: 1.9rem;
  }
  /* The strand itself: a double helix in the step's hue, from this node
     down to the next. */
  .step:not(.end)::before {
    content: "";
    position: absolute;
    left: calc(var(--node) / 2 - 0.75rem);
    top: calc(var(--node) + 0.35rem);
    bottom: 0.35rem;
    width: 1.5rem;
    background: var(--g, var(--teal));
    opacity: 0.8;
    -webkit-mask: var(--helix) repeat-y center top / 1.5rem 4.5rem;
    mask: var(--helix) repeat-y center top / 1.5rem 4.5rem;
    --helix: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='72' viewBox='0 0 24 72' fill='none' stroke='black' stroke-linecap='round'%3E%3Cpath stroke-width='1.7' d='M5 0C5 18 19 18 19 36S5 54 5 72M19 0C19 18 5 18 5 36s14 18 14 36'/%3E%3Cpath stroke-width='1.1' d='M6.5 9h11M6.5 27h11M6.5 45h11M6.5 63h11'/%3E%3C/svg%3E");
  }
  .step.later::before {
    opacity: 0.35;
  }
  .step.end {
    padding-bottom: 0;
    align-items: center;
  }

  .node {
    width: var(--node);
    height: var(--node);
    box-sizing: border-box;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.1rem;
    background: var(--card);
    border: 2px solid color-mix(in srgb, var(--g, var(--teal)) 40%, var(--line));
    color: var(--ink-soft);
  }
  .step.done .node {
    border-color: transparent;
    background: color-mix(in srgb, var(--g, var(--teal)) 78%, var(--ink));
    color: var(--card);
  }
  /* Where they are: the node lit, a halo around it. */
  .step.current .node {
    border-color: var(--g, var(--teal));
    box-shadow: 0 0 0 0.35rem
      color-mix(in srgb, var(--g, var(--teal)) 20%, transparent);
  }
  .step.current .node::after {
    content: "";
    width: 0.8rem;
    height: 0.8rem;
    border-radius: 50%;
    background: color-mix(in srgb, var(--g, var(--teal)) 78%, var(--ink));
  }
  .step.end .node {
    border-style: dashed;
    border-color: var(--line);
    font-size: 1rem;
  }

  .content {
    min-width: 0;
    padding-top: 0.2rem;
  }
  .num {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem 0.6rem;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: var(--g-ink);
  }
  .step.later .num,
  .step.end .num {
    color: color-mix(in srgb, var(--g, var(--ink-soft)) 22%, var(--ink-soft));
  }
  .ticked {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    padding: 0.12rem 0.55rem;
    border-radius: 999px;
    background: color-mix(in srgb, var(--g, var(--teal)) 15%, var(--card));
    color: var(--ink);
    font-size: 0.74rem;
    font-weight: 600;
    letter-spacing: 0.02em;
    text-transform: none;
  }
  .stitle {
    margin: 0.25rem 0 0;
    font-family: var(--font-serif);
    font-weight: 500;
    font-size: 1.3rem;
    line-height: 1.15;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .step.current .stitle {
    font-size: clamp(1.6rem, 1.25rem + 1.3vw, 2.2rem);
    line-height: 1.08;
  }
  .step.later .stitle {
    color: var(--ink-soft);
  }

  /* ── The cards of the step they are on ── */
  .cards {
    list-style: none;
    margin: 1rem 0 0.3rem;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
  }
  .card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 0.55rem 0.9rem;
    padding: 1rem 1.1rem 1.05rem;
    border-radius: 16px;
    border: 1px solid var(--line);
    background: var(--card);
    box-shadow: var(--shadow-soft);
    transition: border-color 0.25s ease;
  }
  .card:hover,
  .card:focus-within {
    border-color: color-mix(in srgb, var(--g, var(--teal)) 55%, var(--line));
  }
  .card.done {
    border-color: transparent;
    background: color-mix(in srgb, var(--g, var(--teal)) 8%, var(--card));
    box-shadow: none;
  }
  .ico {
    width: 2.6rem;
    height: 2.6rem;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 1.15rem;
    background: color-mix(in srgb, var(--g, var(--teal)) 16%, var(--card));
    color: color-mix(in srgb, var(--g, var(--teal)) 62%, var(--ink));
  }
  .card.done .ico {
    background: color-mix(in srgb, var(--g, var(--teal)) 78%, var(--ink));
    color: var(--card);
  }
  .ctitle {
    margin: 0;
    font-family: var(--font-serif);
    font-size: 1.22rem;
    font-weight: 500;
    line-height: 1.2;
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .card.done .ctitle {
    color: var(--ink-soft);
  }
  .more {
    grid-column: 2;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.6rem;
  }
  .desc {
    margin: 0;
    font-size: 0.92rem;
    line-height: 1.55;
    color: var(--ink-soft);
    white-space: pre-line;
    overflow-wrap: anywhere;
  }
  .link {
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
    max-width: 100%;
    min-height: 44px;
    box-sizing: border-box;
    padding: 0 0.95rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--card);
    color: var(--ink);
    font-size: 0.86rem;
    text-decoration: none;
    transition: border-color 0.2s ease;
  }
  .link :global(.icon) {
    color: var(--g-ink);
  }
  .link span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .link:hover {
    border-color: color-mix(in srgb, var(--g, var(--teal)) 55%, var(--line));
  }
  .link:focus-visible {
    outline: 2px solid var(--teal-ink);
    outline-offset: 2px;
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }

  /* A narrow column (a phone, the editor's preview): the strand tightens
     and what a card asks takes the card's full width. */
  @container (max-width: 30rem) {
    .step {
      --node: 2rem;
      column-gap: 0.7rem;
    }
    .card {
      padding: 0.9rem 0.9rem 0.95rem;
      column-gap: 0.7rem;
    }
    .ico {
      width: 2.2rem;
      height: 2.2rem;
      font-size: 1rem;
    }
    .more {
      grid-column: 1 / -1;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .card,
    .link {
      transition: none;
    }
  }
</style>

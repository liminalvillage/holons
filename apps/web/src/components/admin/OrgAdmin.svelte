<script lang="ts">
  // SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
  // SPDX-License-Identifier: AGPL-3.0-or-later
  //
  // The organization admin area: members and roles, the team tree, invites,
  // and module switches. Every rule — who may seat whom, which roles an
  // inviter may offer, which modules an admin may flip — is
  // `@holons/core/org`'s; this only renders it and hands the clicks back.
  // Opening it as a steward (or a team manager) also seats any redeemed
  // invites the key may seat (`acceptRedemptions`).
	import { apiFetch, publicOrigin } from '$lib/native/api';
  import { getContext, onMount } from "svelte";
  import { goto } from "$app/navigation";
  import type { HoloSphere } from "holosphere";
  import { nameMap, resolvedName } from "$lib/stores/nameResolver";
  import { applyHolonEdition } from "$lib/stores/edition";
  import TitleBar from "../shared/TitleBar.svelte";
  import PillSwitch from "../flows/PillSwitch.svelte";
  import Divisions from "../org/Divisions.svelte";
  import {
    acceptRedemptions,
    buildTeamTree,
    createInvite,
    createOrganization,
    createTeam,
    flattenTeamTree,
    grantableRoles,
    isSteward,
    listInvites,
    listOrgMembers,
    myRank,
    orgModules,
    readOrganization,
    readSettings,
    readTeams,
    removeFromOrg,
    revokeInvite,
    setOrgModules,
    setOrgRole,
    teamRank,
    updateOrganization,
    updateTeam,
    type Invite,
    type InviteStatus,
    type OrgMember,
    type OrgModuleRow,
    type Organization,
    type RbacRole,
    type Team,
    type TeamKind,
  } from "@holons/core/org";
  import type { TenantPublicInfo } from "@holons/core/tenant";

  interface Props {
    holonId: string;
  }
  let { holonId }: Props = $props();

  const holosphere = getContext("holosphere") as HoloSphere;

  type Tab = "members" | "teams" | "divisions" | "invites" | "modules";
  const TABS: { id: Tab; label: string }[] = [
    { id: "members", label: "Members" },
    { id: "teams", label: "Teams" },
    { id: "divisions", label: "Divisions" },
    { id: "invites", label: "Invites" },
    { id: "modules", label: "Modules" },
  ];
  const KINDS: TeamKind[] = ["team", "department", "circle"];

  let tab = $state<Tab>("members");
  let loading = $state(true);
  let error = $state("");
  let notice = $state("");
  let busy = $state(false);

  // The relay tier (from /api/auth/config). On the shared tier the admin is
  // told, in plain words, what is encrypted and what the relay can see.
  let tenant = $state<TenantPublicInfo | null>(null);
  async function loadTenant() {
    try {
      const res = await apiFetch("/api/auth/config");
      if (res.ok) tenant = ((await res.json()) as { tenant?: TenantPublicInfo | null }).tenant ?? null;
    } catch {
      tenant = null;
    }
  }

  // The disclosure sits behind an info button in the header; it closes on
  // Escape or a press outside it.
  let relayOpen = $state(false);
  let relayEl = $state<HTMLElement | null>(null);
  $effect(() => {
    if (!relayOpen) return;
    const onDown = (e: PointerEvent) => {
      if (relayEl && !relayEl.contains(e.target as Node)) relayOpen = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") relayOpen = false;
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  });

  let org = $state<Organization | null>(null);
  let rank = $state<RbacRole | null>(null);
  let members = $state<OrgMember[]>([]);
  let teams = $state<Team[]>([]);
  let invites = $state<Array<Invite & { state: InviteStatus }>>([]);
  let modules = $state<OrgModuleRow[]>([]);
  let waiting = $state<Array<{ inviteId: string; pubkey: string; reason: string }>>([]);

  const steward = $derived(isSteward(rank));
  const grantable = $derived(grantableRoles(rank));
  const tree = $derived(flattenTeamTree(buildTeamTree(teams)));
  const teamName = (id: string | null) => (id ? (teams.find((t) => t.id === id)?.name ?? id) : "Organization");
  const who = (key: string | null | undefined) => (key ? resolvedName(key, $nameMap) : "—");

  // forms
  let newOrgName = $state("");
  let orgName = $state("");
  let teamForm = $state({ name: "", kind: "team" as TeamKind, parentId: "", lead: "" });
  let inviteForm = $state({ email: "", role: "member" as RbacRole, team: "", message: "" });
  let lastLink = $state("");

  const me = () => String(holosphere?.currentPubkey ?? "").toLowerCase();
  const mySeatIn = (team: string) => members.find((m) => m.pubkey === me())?.teams.find((t) => t.team === team)?.rank ?? null;
  // Which seats this key may offer in the scope the invite names: a team's
  // manager invites into their team, a steward anywhere.
  const inviteRoles = $derived(grantableRoles(inviteForm.team ? teamRank(rank, mySeatIn(inviteForm.team)) : rank));
  const mayManage = (team: string) => grantableRoles(teamRank(rank, mySeatIn(team))).length > 0;
  const inviteTeams = $derived(teams.filter((t) => !t.archived && (steward || mayManage(t.id))));


  async function load() {
    error = "";
    try {
      org = await readOrganization(holosphere, holonId);
      if (!org) return;
      orgName = org.name;
      rank = await myRank(holosphere, holonId);
      try {
        const res = await acceptRedemptions(holosphere, holonId);
        waiting = res.waiting;
        if (res.accepted.length) notice = `${res.accepted.length} invitation(s) accepted and seated.`;
      } catch {
        waiting = [];
      }
      [members, teams, invites] = await Promise.all([
        listOrgMembers(holosphere, holonId),
        readTeams(holosphere, holonId),
        listInvites(holosphere, holonId),
      ]);
      const settings = await readSettings(holosphere, holonId);
      modules = orgModules(settings);
      applyHolonEdition(settings);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  async function act(fn: () => Promise<unknown>, done?: string) {
    busy = true;
    error = "";
    notice = "";
    try {
      await fn();
      if (done) notice = done;
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    loadTenant();
    return load();
  });

  const found = () =>
    act(async () => {
      const created = await createOrganization(holosphere, { name: newOrgName });
      await goto(`/${created.id}/admin`);
    });

  const rename = () => act(() => updateOrganization(holosphere, holonId, { name: orgName }), "Saved.");

  const changeRole = (key: string, role: string) =>
    act(() => setOrgRole(holosphere, holonId, key, role as RbacRole), "Role changed.");

  const remove = (key: string) => {
    if (!confirm(`Remove ${who(key)} from the organization and all its teams?`)) return;
    act(async () => {
      const left = await removeFromOrg(holosphere, holonId, key);
      if (left.length) throw new Error(`Removed, except from: ${left.map(teamName).join(", ")}`);
      // Shared relay: no relay-side removal reaches the signer, so ask it
      // here to stop this key (the server re-checks our rank and the seat).
      if (tenant?.tier === "shared") {
        const res = await apiFetch("/api/auth/signer/offboard", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ org: holonId, pubkey: key }),
        });
        if (!res.ok) {
          const why = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.status;
          throw new Error(`Removed from the organization, but the signer could not stop their key: ${why}`);
        }
      }
    }, "Removed.");
  };

  const addTeam = () =>
    act(async () => {
      await createTeam(holosphere, holonId, {
        name: teamForm.name,
        kind: teamForm.kind,
        parentId: teamForm.parentId || null,
        lead: teamForm.lead || null,
      });
      teamForm = { name: "", kind: "team", parentId: "", lead: "" };
    }, "Team created.");

  const moveTeam = (id: string, parentId: string) =>
    act(() => updateTeam(holosphere, holonId, id, { parentId: parentId || null }), "Team moved.");
  const leadTeam = (id: string, lead: string) =>
    act(() => updateTeam(holosphere, holonId, id, { lead: lead || null }), "Lead changed.");
  const archiveTeam = (t: Team) =>
    act(() => updateTeam(holosphere, holonId, t.id, { archived: !t.archived }), t.archived ? "Restored." : "Archived.");

  const sendInvite = () =>
    act(async () => {
      const { link } = await createInvite(holosphere, holonId, {
        email: inviteForm.email,
        role: inviteForm.role,
        team: inviteForm.team || null,
        message: inviteForm.message || undefined,
        baseUrl: publicOrigin(),
      });
      lastLink = link ?? "";
      inviteForm = { ...inviteForm, email: "", message: "" };
    }, "Invitation created. Send the link below to the invitee (it is shown once).");

  const revoke = (id: string) => act(() => revokeInvite(holosphere, holonId, id), "Invitation withdrawn.");

  const toggleModule = (m: OrgModuleRow) =>
    act(() => setOrgModules(holosphere, holonId, { [m.id]: !m.enabled }), "Modules updated.");

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notice = "Link copied.";
    } catch {
      /* the link stays selectable */
    }
  };
</script>

<div class="admin">
  <TitleBar title="Admin" />
  {#if loading}
    <p class="muted">Loading…</p>
  {:else if !org}
    <section class="card">
      <h2>Not an organization</h2>
      <p class="muted">
        This space is not set up as an organization yet. An organization is a new space your key founds and owns; its members,
        teams and invitations are managed here.
      </p>
      <form class="row" onsubmit={(e) => { e.preventDefault(); found(); }}>
        <input placeholder="Organization name" bind:value={newOrgName} required />
        <button disabled={busy || !newOrgName.trim()}>Create organization</button>
      </form>
    </section>
  {:else}
    <header class="head card">
      <div>
        <h2>{org.name}</h2>
        <div class="muted meta">
          /{org.slug} · plan {org.plan} · your role: <strong>{rank ?? "none"}</strong>
          {#if tenant?.disclosure}
            <span class="relay" bind:this={relayEl}>
              ·
              <button
                type="button"
                class="relay-btn"
                aria-expanded={relayOpen}
                aria-controls="relay-info"
                onclick={() => (relayOpen = !relayOpen)}
              >
                Shared relay
                <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
                  <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" stroke-width="1.5" />
                  <path d="M10 9v5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                  <circle cx="10" cy="6.2" r="1" fill="currentColor" />
                </svg>
              </button>
              {#if relayOpen}
                <div id="relay-info" class="relay-pop" role="region" aria-label="Shared relay: what is encrypted, what is public">
                  <h3>Shared relay: what is encrypted, what is public</h3>
                  <p>{tenant.disclosure.summary}</p>
                  <h4>Encrypted</h4>
                  <ul>{#each tenant.disclosure.encrypted as line (line)}<li>{line}</li>{/each}</ul>
                  <h4>Visible on the shared relay</h4>
                  <ul>{#each tenant.disclosure.visible as line (line)}<li>{line}</li>{/each}</ul>
                </div>
              {/if}
            </span>
          {/if}
        </div>
      </div>
      {#if steward}
        <form class="row" onsubmit={(e) => { e.preventDefault(); rename(); }}>
          <input aria-label="Organization name" bind:value={orgName} />
          <button disabled={busy || !orgName.trim() || orgName === org.name}>Rename</button>
        </form>
      {/if}
    </header>

    <nav class="tabs" aria-label="Admin sections">
      <PillSwitch options={TABS} value={tab} onChange={(id) => (tab = id as Tab)} label="Admin sections" stretch />
    </nav>

    {#if error}<p class="error" role="alert">{error}</p>{/if}
    {#if notice}<p class="notice" role="status">{notice}</p>{/if}

    {#if tab === "members"}
      <section class="card">
        <table>
          <thead><tr><th>Person</th><th>Role</th><th>Teams</th><th></th></tr></thead>
          <tbody>
            {#each members as m (m.pubkey)}
              <tr>
                <td title={m.pubkey}>{who(m.pubkey)}</td>
                <td>
                  {#if m.rank && grantable.length && grantable.includes(m.rank)}
                    <select value={m.rank} disabled={busy} onchange={(e) => changeRole(m.pubkey, e.currentTarget.value)}>
                      {#each grantable as r}<option value={r}>{r}</option>{/each}
                    </select>
                  {:else}
                    {m.rank ?? "—"}
                  {/if}
                </td>
                <td>{m.teams.map((t) => `${teamName(t.team)} (${t.rank})`).join(", ") || "—"}</td>
                <td>
                  {#if steward && m.rank && grantable.includes(m.rank)}
                    <button class="ghost" disabled={busy} onclick={() => remove(m.pubkey)}>Remove</button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {:else if tab === "teams"}
      <section class="card">
        {#if tree.length === 0}<p class="muted">No teams yet.</p>{/if}
        <ul class="tree">
          {#each tree as n (n.team.id)}
            <li style={`--depth:${n.depth}`}>
              <span class="team-name">{n.team.name}</span>
              <span class="muted">{n.team.kind} · lead {who(n.team.lead)}</span>
              {#if steward}
                <select aria-label="Reports to" disabled={busy} value={n.team.parentId ?? ""} onchange={(e) => moveTeam(n.team.id, e.currentTarget.value)}>
                  <option value="">Reports to the organization</option>
                  {#each teams.filter((t) => t.id !== n.team.id) as p (p.id)}<option value={p.id}>Reports to {p.name}</option>{/each}
                </select>
                <select aria-label="Lead" disabled={busy} value={n.team.lead ?? ""} onchange={(e) => leadTeam(n.team.id, e.currentTarget.value)}>
                  <option value="">No lead</option>
                  {#each members as m (m.pubkey)}<option value={m.pubkey}>{who(m.pubkey)}</option>{/each}
                </select>
                <button class="ghost" disabled={busy} onclick={() => archiveTeam(n.team)}>Archive</button>
              {/if}
            </li>
          {/each}
        </ul>
      </section>
      {#if steward}
        <section class="card">
          <h2>New team</h2>
          <form class="grid" onsubmit={(e) => { e.preventDefault(); addTeam(); }}>
            <input placeholder="Name" bind:value={teamForm.name} required />
            <select bind:value={teamForm.kind}>{#each KINDS as k}<option value={k}>{k}</option>{/each}</select>
            <select bind:value={teamForm.parentId}>
              <option value="">Reports to the organization</option>
              {#each teams as t (t.id)}<option value={t.id}>Reports to {t.name}</option>{/each}
            </select>
            <select bind:value={teamForm.lead}>
              <option value="">No lead</option>
              {#each members as m (m.pubkey)}<option value={m.pubkey}>{who(m.pubkey)}</option>{/each}
            </select>
            <button disabled={busy || !teamForm.name.trim()}>Create team</button>
          </form>
        </section>
      {/if}
    {:else if tab === "invites"}
      <section class="card">
        <h2>Invite someone</h2>
        <form class="grid" onsubmit={(e) => { e.preventDefault(); sendInvite(); }}>
          <input type="email" placeholder="email@company.com" bind:value={inviteForm.email} required />
          <select bind:value={inviteForm.role}>{#each inviteRoles as r}<option value={r}>{r}</option>{/each}</select>
          <select bind:value={inviteForm.team}>
            <option value="">Organization seat</option>
            {#each inviteTeams as t (t.id)}<option value={t.id}>Team: {t.name}</option>{/each}
          </select>
          <input placeholder="Note (optional)" bind:value={inviteForm.message} />
          <button disabled={busy || !inviteForm.email.trim()}>Create invitation</button>
        </form>
        {#if lastLink}
          <div class="link">
            <input readonly value={lastLink} aria-label="Invitation link" onfocus={(e) => e.currentTarget.select()} />
            <button onclick={() => copy(lastLink)}>Copy</button>
          </div>
        {/if}
        {#if waiting.length}
          <p class="muted">
            {waiting.length} redeemed invitation(s) need an admin to finish seating: {waiting.map((w) => who(w.pubkey)).join(", ")}.
          </p>
        {/if}
      </section>
      <section class="card">
        <table>
          <thead><tr><th>Email</th><th>Seat</th><th>Status</th><th>Expires</th><th></th></tr></thead>
          <tbody>
            {#each invites as i (i.id)}
              <tr>
                <td>{i.email}</td>
                <td>{i.role} · {teamName(i.team)}</td>
                <td>{i.state}{i.acceptedBy ? ` by ${who(i.acceptedBy)}` : ""}</td>
                <td>{new Date(i.expiresAt).toLocaleDateString()}</td>
                <td>{#if i.state === "pending"}<button class="ghost" disabled={busy} onclick={() => revoke(i.id)}>Withdraw</button>{/if}</td>
              </tr>
            {:else}
              <tr><td colspan="5" class="muted">No invitations.</td></tr>
            {/each}
          </tbody>
        </table>
      </section>
    {:else if tab === "divisions"}
      <Divisions holonId={holonId} orgName={org.name} />
    {:else if tab === "modules"}
      <section class="card">
        <ul class="modules">
          {#each modules as m (m.id)}
            <li>
              <label>
                <input type="checkbox" checked={m.enabled} disabled={busy || !steward || !m.toggleable} onchange={() => toggleModule(m)} />
                {m.id}
              </label>
              {#if !m.toggleable}<span class="muted">{m.enabled ? "always on" : "not in this edition"}</span>{/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}
  {/if}
</div>

<style>
  /* Same recipe as the other boards (Stock, Shared Purchases, Vouchers):
     one column, the shared header, cards on the theme's tokens. */
  .admin { max-width: 52rem; margin: 0 auto; padding: 1.2rem 1.5rem 1rem; color: var(--color-text-primary); display: grid; gap: 1rem; }
  .head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 1rem; align-items: end; }
  h2 { font-size: 1.15rem; font-weight: 600; margin: 0 0 0.5rem; }
  .head h2 { margin: 0; }
  .muted { color: var(--color-text-secondary); opacity: 0.8; font-size: 0.875rem; }
  .card { background: var(--color-bg-secondary); border: 1px solid var(--color-border); border-radius: var(--radius-xl, 0.75rem); padding: 1rem 1.1rem; overflow-x: auto; }
  .tabs { position: sticky; top: 0; z-index: 10; padding: 0.35rem 0; background: var(--color-bg-primary); }
  .row, .link { display: flex; gap: 0.5rem; flex-wrap: wrap; }
  .grid { display: grid; gap: 0.5rem; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); }
  input, select { background: var(--color-bg-primary); border: 1px solid var(--color-border-light); border-radius: var(--radius-lg, 0.5rem); padding: 0.45rem 0.65rem; color: inherit; min-height: 44px; }
  input:focus, select:focus { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  .row input { flex: 1 1 12rem; }
  .link input { flex: 1; min-width: 12rem; }
  button { background: var(--color-accent); color: #fff; border-radius: var(--radius-lg, 0.5rem); padding: 0.45rem 0.95rem; min-height: 44px; font-weight: 600; font-size: 0.9rem; }
  button:hover:not(:disabled) { background: var(--color-accent-hover); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button.ghost { background: transparent; border: 1px solid var(--color-border-light); color: var(--color-text-primary); }
  button.ghost:hover:not(:disabled) { background: var(--color-bg-tertiary); }
  table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
  th, td { text-align: left; padding: 0.5rem; border-bottom: 1px solid var(--color-border); vertical-align: middle; }
  th { font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-text-muted); }
  .tree { display: grid; gap: 0.5rem; }
  .tree li { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; padding-left: calc(var(--depth) * 1.5rem); }
  .team-name { font-weight: 600; }
  .modules { display: grid; gap: 0.5rem; grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); }
  .modules label { display: flex; gap: 0.5rem; align-items: center; min-height: 44px; }
  .head { overflow: visible; position: relative; z-index: 20; }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem; }
  .relay { position: relative; display: inline-flex; align-items: center; gap: 0.25rem; }
  .relay-btn { display: inline-flex; align-items: center; gap: 0.3rem; background: transparent; color: var(--color-text-secondary); border: 1px solid var(--color-border-light); border-radius: 999px; padding: 0.15rem 0.6rem; min-height: 32px; font-size: 0.8rem; font-weight: 500; }
  .relay-btn:hover:not(:disabled), .relay-btn[aria-expanded="true"] { background: var(--color-bg-tertiary); color: var(--color-text-primary); }
  .relay-btn:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 1px; }
  .relay-pop { position: absolute; top: calc(100% + 0.4rem); left: 0; width: min(28rem, calc(100vw - 2rem)); max-height: 70vh; overflow-y: auto; background: var(--color-bg-primary); border: 1px solid var(--color-border); border-radius: var(--radius-xl, 0.75rem); box-shadow: 0 10px 30px rgb(0 0 0 / 0.25); padding: 0.9rem 1rem; color: var(--color-text-primary); font-size: 0.85rem; opacity: 1; text-align: left; }
  .relay-pop h3 { font-size: 0.95rem; font-weight: 600; margin: 0 0 0.4rem; }
  .relay-pop h4 { font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-text-muted); margin: 0.75rem 0 0.3rem; }
  .relay-pop p { margin: 0; color: var(--color-text-secondary); }
  .relay-pop ul { list-style: disc; padding-left: 1.1rem; display: grid; gap: 0.3rem; }
  .error { color: var(--color-error); }
  .notice { color: var(--color-success); }
</style>

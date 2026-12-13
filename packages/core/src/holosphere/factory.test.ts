// The factory is where a UI asks for a lens carried on a standard Nostr kind,
// so no UI has to know the store's wire registry exists.
import { describe, expect, it } from 'vitest';
import { createHoloSphere, DEFAULT_APP_NAME, withDefaults } from './factory.js';
import { DEFAULT_RELAYS } from './relays.js';
import { resolveTenant } from '../tenant/profile.js';

const APP = 'factory-test';

describe('createHoloSphere: standard wires', () => {
  it('consumes the envelope plus every core log by default', () => {
    const hs = createHoloSphere({ appName: APP, store: { adapter: 'memory' } });
    expect(hs.store.wire.kinds()).toEqual([30078, 1808]);
    expect(hs.store.wire.isStandardPrimary('shifts')).toBe(false);
    // No surface keeps its own list: a new domain log is readable everywhere.
    for (const lens of ['_policy', '_checkpoints', 'flow_claims', 'flow_mints', 'flow_rights', 'governance_votes']) {
      expect(hs.isAppendLens(lens), lens).toBe(true);
    }
    expect(hs.isAppendLens('tasks')).toBe(false);
  });

  it("adds an app's own log, or carries none at all", () => {
    const withClaims = createHoloSphere({ appName: APP, store: { adapter: 'memory' }, appendLenses: ['app_log'] });
    expect(withClaims.isAppendLens('app_log')).toBe(true);
    expect(withClaims.isAppendLens('_policy')).toBe(true);
    const none = createHoloSphere({ appName: APP, store: { adapter: 'memory' }, appendLenses: false });
    expect(none.store.wire.kinds()).toEqual([30078]);
  });

  it('carries shifts on its own kinds when asked', () => {
    const hs = createHoloSphere({
      appName: APP,
      store: { adapter: 'memory' },
      standardWires: { shifts: { coordinatorPubkey: 'ab'.repeat(32) } },
    });
    expect(hs.store.wire.isStandardPrimary('shifts')).toBe(true);
    expect(hs.store.wire.kinds()).toEqual(expect.arrayContaining([30078, 31923, 31925]));
    // Kind 5 becomes consumable only once some lens owns a standard kind.
    expect(hs.store.wire.accepts(5)).toBe(true);
  });

  it('keeps the caller\'s other store options', () => {
    const hs = createHoloSphere({
      appName: APP,
      store: { adapter: 'memory', compactAfter: 7 },
      standardWires: { shifts: {} },
    });
    expect(hs.store.compactAfter).toBe(7);
  });

  it('narrows occurrences to the coordinator it was given', () => {
    const hs = createHoloSphere({
      appName: APP,
      store: { adapter: 'memory' },
      standardWires: { shifts: { coordinatorPubkey: 'ab'.repeat(32) } },
    });
    const [occurrences] = hs.store.wire.wiresFor('shifts')[0].filters('-100');
    expect(occurrences).toMatchObject({ kinds: [31923], authors: ['ab'.repeat(32)] });
  });
});

describe('createHoloSphere: tenant profile', () => {
  const ORG = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example' } });
  type Cfg = { relays?: string[]; nostr?: Record<string, unknown>; privacy?: Record<string, unknown>; publication?: unknown; tenant?: unknown };
  const cfgOf = (hs: unknown) => (hs as { config: Cfg }).config;

  it('no tenant: the config carries nothing new (community behaviour unchanged)', () => {
    const cfg = cfgOf(createHoloSphere({ appName: APP, store: { adapter: 'memory' } }));
    expect(cfg.tenant).toBeUndefined();
    expect(cfg.publication).toBeUndefined();
    expect(cfg.privacy?.sealByDefault).toBeUndefined();
    expect(cfg.nostr).toBeUndefined();
  });

  it('an org tenant: AUTH, seal-by-default, no projections, no fan-out — read authority kept', () => {
    // An explicit empty relay list keeps the test local-only.
    const hs = createHoloSphere({ appName: APP, store: { adapter: 'memory' }, relays: [], tenant: ORG, nostr: { projections: [{} as never] } });
    const cfg = cfgOf(hs);
    expect(cfg.relays).toEqual([]);
    expect(cfg.tenant).toBe(ORG);
    expect(cfg.nostr).toMatchObject({ auth: true, projections: [], reverseSync: false });
    expect(cfg.privacy).toMatchObject({ sealByDefault: true, acceptGrantFrom: expect.any(Function), roleOf: expect.any(Function) });
    expect(cfg.publication).toEqual({ federation: false, h3: false });
    expect(hs.privacy.requiresSeal('-1', 'quests')).toBe(true);
  });

  it('shared tier: NIP-43 off, AUTH on, sealing on; private keeps NIP-43 and community leaves it alone', () => {
    const shared = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLONS_TENANT_RELAY: 'shared' } });
    const cfg = cfgOf(createHoloSphere({ appName: APP, store: { adapter: 'memory' }, relays: [], tenant: shared }));
    expect(cfg.nostr?.nip43).toBe(false);
    expect(cfg.nostr?.auth).toBe(true);
    expect(cfg.privacy?.sealByDefault).toBe(true);
    const priv = cfgOf(createHoloSphere({ appName: APP, store: { adapter: 'memory' }, relays: [], tenant: ORG }));
    expect(priv.nostr?.nip43).toBeUndefined();
  });

  it("the tenant's relays are the default; an explicit nostr.auth wins", async () => {
    // A closed local port: the transport starts and fails fast, nothing leaves the machine.
    const local = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'ws://127.0.0.1:9' } });
    const hs = createHoloSphere({ appName: APP, store: { adapter: 'memory' }, tenant: local, nostr: { auth: false } });
    const cfg = cfgOf(hs);
    expect(cfg.relays).toEqual(['ws://127.0.0.1:9']);
    expect(cfg.nostr?.auth).toBe(false);
    await hs.close();
  });

  it("an enabled projections channel keeps the caller's projections", () => {
    const open = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://r.example', HOLONS_PUBLISH: 'projections' } });
    const hook = {} as never;
    const cfg = cfgOf(createHoloSphere({ appName: APP, store: { adapter: 'memory' }, relays: [], tenant: open, nostr: { projections: [hook] } }));
    expect(cfg.nostr?.projections).toEqual([hook]);
  });
});

describe('createHoloSphere: an org tenant seals on first write', () => {
  it('a write to an unsealed holon this key may lock seals the holon first, then goes out sealed', async () => {
    const { bytesToHex } = await import('@noble/hashes/utils');
    const { foundHolon, newHolonId } = await import('../protocol/founding.js');
    const { isHolonSealed } = await import('../privacy/audience.js');
    const { testKey } = await import('../protocol/testing.js');
    const me = testKey();
    const tenant = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example' } });
    const hs = createHoloSphere({ appName: APP, privateKey: bytesToHex(me.sk), store: { adapter: 'memory' }, relays: [], tenant });
    // Founded without createHolon (as the bot does): not sealed yet.
    const H = newHolonId(me.pk);
    await foundHolon(hs, H, { name: 'Acme' });
    expect(await isHolonSealed(hs, H)).toBe(false);
    await hs.put(H, 'quests', { id: 'q1', title: 'Budget' });
    expect(await isHolonSealed(hs, H)).toBe(true);
    expect(hs.privacy.isPrivate(H, 'quests', 'q1')).toBe(true);
    expect(await hs.get(H, 'quests', 'q1')).toMatchObject({ title: 'Budget' });
    // The machinery stays plain (never private) and still writes.
    await hs.put(H, 'users', { id: me.pk, first_name: 'Me' });
    await hs.close();
  });

  it('a key that may not lock the holon is refused, never sent plain', async () => {
    const { bytesToHex } = await import('@noble/hashes/utils');
    const { foundHolon, newHolonId } = await import('../protocol/founding.js');
    const { testKey } = await import('../protocol/testing.js');
    const founder = testKey();
    const stranger = testKey();
    const tenant = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example' } });
    const hs = createHoloSphere({ appName: APP, privateKey: bytesToHex(founder.sk), store: { adapter: 'memory' }, relays: [], tenant });
    const H2 = newHolonId(founder.pk);
    await foundHolon(hs, H2, { name: 'Acme' });
    await hs.login(bytesToHex(stranger.sk));
    await expect(hs.put(H2, 'quests', { id: 'q1', title: 'x' })).rejects.toThrow(/not sealed/);
    await hs.close();
  });
});

describe('createHoloSphere: defaults from the environment', () => {
  // withDefaults is what createHoloSphere applies; testing it builds nothing
  // that could reach the network.
  it('names the app from HOLONS_APP, else Holons', () => {
    expect(withDefaults({ env: { VITEST: 'true' } }).appName).toBe(DEFAULT_APP_NAME);
    expect(withDefaults({ env: { VITEST: 'true', HOLONS_APP: 'HolonsDebug' } }).appName).toBe('HolonsDebug');
    expect(withDefaults({ appName: 'mine', env: { HOLONS_APP: 'HolonsDebug', VITEST: 'true' } }).appName).toBe('mine');
  });

  it('takes the wire from the environment when no relays or tenant are named', () => {
    expect(withDefaults({ env: {} }).relays).toEqual([...DEFAULT_RELAYS]);
    expect(withDefaults({ env: { HOLOSPHERE_RELAYS: 'wss://one.example, wss://two.example' } }).relays).toEqual([
      'wss://one.example',
      'wss://two.example',
    ]);
  });

  it('keeps what the caller named: relays (even none) or a tenant', () => {
    expect(withDefaults({ relays: [], env: {} }).relays).toEqual([]);
    expect(withDefaults({ relays: ['wss://mine.example'], env: { HOLOSPHERE_RELAYS: 'wss://env.example' } }).relays).toEqual([
      'wss://mine.example',
    ]);
    const tenant = resolveTenant({ env: {} });
    expect(withDefaults({ tenant, env: { HOLOSPHERE_RELAYS: 'wss://env.example' } }).relays).toBeUndefined();
  });

  it('stays local-only under a test runner unless relays are named', () => {
    expect(withDefaults({ env: { VITEST: 'true' } }).relays).toBeUndefined();
  });

  it('accepts a bare app name, as the older bots call it', () => {
    const hs = createHoloSphere('factory-string');
    expect(hs.appName ?? (hs as unknown as { config?: { appName?: string } }).config?.appName).toBe('factory-string');
  });
});

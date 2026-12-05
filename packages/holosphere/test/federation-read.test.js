/**
 * Default authorized read = your FEDERATION read-list.
 *
 * You sign everything with your key; reads collapse to the latest claim from a
 * key you trust (your own key + your federation list). Current-list semantics —
 * adding a key surfaces its writes, removing it hides them. The Nostr follow
 * model: truth is relative to whose keys you read.
 */
import HoloSphere from '../holosphere.js';
import { generateSecretKey, getPublicKey, buildEvent } from '../nostr-events.js';

const HOLON = '89283082803ffff';
const LENS = 'tasks';
const ids = (arr) => arr.map((i) => i.id).sort();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('authorized read — federation read-list (default)', () => {
  let sphere, Bsk, Bpub;

  // any key writing into the open graph: signed envelope + raw item
  async function writeAs(sk, item) {
    const evt = buildEvent({ holon: HOLON, lens: LENS, item, sk });
    sphere.store.apply(evt, { origin: 'remote' });
  }

  beforeAll(async () => {
    Bsk = generateSecretKey();
    Bpub = getPublicKey(Bsk);
    sphere = new HoloSphere({
      appName: 'fed-test',
      privateKey: generateSecretKey(),
      store: { adapter: 'memory' },
    });
    await sphere.enableSigning({ relays: [], enforce: true }); // federation mode (default)

    await sphere.put(HOLON, LENS, { id: 't1', title: 'mine' });                       // my key
    await sphere.put(HOLON, LENS, { id: 't-unsigned', title: 'forged' }, null, { _skipSign: true });
    await writeAs(Bsk, { id: 't2', title: 'from B' });                                // a key I do not (yet) trust
    await wait(1500);
  }, 30000);

  afterAll(async () => {
    try { sphere?.disableSigning(); } catch {}
    try { await sphere?.close?.(); } catch {}
  }, 15000);

  test('by default I read only my own signed writes', async () => {
    expect(ids(await sphere.getAll(HOLON, LENS))).toEqual(['t1']);
  });

  test('unsigned + untrusted writes are pending, not lost', async () => {
    expect(ids(await sphere.getPending(HOLON, LENS))).toEqual(['t-unsigned', 't2']);
    // raw store still holds everything (open graph)
    expect(ids(await sphere.getAll(HOLON, LENS, null, { _skipAuthorize: true }))).toEqual(['t-unsigned', 't1', 't2']);
  });

  test('get() resolves single items through signing too', async () => {
    expect((await sphere.get(HOLON, LENS, 't1'))?.id).toBe('t1');     // mine, authorized
    expect(await sphere.get(HOLON, LENS, 't-unsigned')).toBeNull();   // unsigned -> hidden
    expect(await sphere.get(HOLON, LENS, 't2')).toBeNull();           // untrusted -> hidden
    expect((await sphere.get(HOLON, LENS))?.id).toBe('t1');           // 2-arg form resolves too
  });

  test('adding B to my read-list surfaces B\'s signed writes', async () => {
    await sphere.addReadKey(Bpub);
    expect(ids(await sphere.getAll(HOLON, LENS))).toEqual(['t1', 't2']);
  });

  test('removing B hides them again (current-list semantics)', async () => {
    await sphere.removeReadKey(Bpub);
    expect(ids(await sphere.getAll(HOLON, LENS))).toEqual(['t1']);
  });

  test('getReadKeys includes my own key', () => {
    expect(sphere.getReadKeys()).toContain(sphere._signer.pubkey);
  });
});

describe('read-list IS the saved federation list', () => {
  let sphere, ownPub, Bpub;

  beforeAll(async () => {
    Bpub = getPublicKey(generateSecretKey());
    sphere = new HoloSphere({
      appName: 'fedsave-test',
      privateKey: generateSecretKey(),
      store: { adapter: 'memory' },
    });
    await sphere.enableSigning({ relays: [], enforce: true });
    ownPub = sphere._signer.pubkey;
  }, 30000);

  afterAll(async () => {
    try { sphere?.disableSigning(); } catch {}
    try { await sphere?.close?.(); } catch {}
  }, 15000);

  test('addReadKey writes through to the saved federation list', async () => {
    await sphere.addReadKey(Bpub);
    const fed = await sphere.getFederation(ownPub);
    expect(fed.federated).toContain(Bpub);
  });

  test('the read-set rehydrates from the saved federation', async () => {
    sphere._allowedAuthors.clear();                 // wipe the in-memory cache
    expect(sphere.getReadKeys()).not.toContain(Bpub);
    await sphere.refreshReadKeys();                 // reload from saved federation
    expect(sphere.getReadKeys()).toContain(Bpub);
  });

  test('removeReadKey writes through too', async () => {
    await sphere.removeReadKey(Bpub);
    const fed = await sphere.getFederation(ownPub);
    expect(fed.federated || []).not.toContain(Bpub);
  });
});

describe('read keys: removing one is one-sided', () => {
    test('removeReadKey leaves the other key\'s federation record alone', async () => {
        const { default: HoloSphereClass } = await import('../holosphere.js');
        const { generateSecretKey: gen, getPublicKey: pubOf } = await import('../nostr-events.js');
        const aSk = gen(), bSk = gen();
        const a = pubOf(aSk), b = pubOf(bSk);
        const hs = new HoloSphereClass({ appName: 'read-key-one-sided', privateKey: aSk, store: { adapter: 'memory' } });
        await hs.ready();
        await hs.enableSigning({ relays: [] });
        // B's own list (B trusts A), as B's instance would have written it.
        await hs.putGlobal('federation', { id: b, name: b, federated: [a], inbound: [a], outbound: [], lensConfig: {}, partnerNames: {}, timestamp: Date.now() });
        await hs.addReadKey(b);
        expect((await hs.getGlobal('federation', a)).federated).toContain(b);

        await hs.removeReadKey(b);
        expect((await hs.getGlobal('federation', a)).federated).not.toContain(b);
        expect((await hs.getGlobal('federation', b)).federated).toEqual([a]);   // untouched
        await hs.close();
    });
});

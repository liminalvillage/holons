# HoloSphere Federation

HoloSphere's federation system allows different holons (spaces) to share and access data from each other. Federation creates a relationship between spaces that enables data propagation and cross-space access.

## Key Concepts

- **Federation link**: a record per holon naming its partners and, per
  partner, which lenses it receives (`inbound`) and which it sends
  (`outbound`). Nothing flows that a link does not name.
- **Holograms**: by default a propagated record is a pointer `{ id, soul }`
  to the original (single source of truth), resolved on read.
- **Opt-in propagation**: a write is propagated only when the caller asks
  (`autoPropagate: true`, or an explicit `propagate`) — the home-hex placement
  below is the one exception.

## The federation record

```javascript
{
  id, name,
  federated: string[],     // every partner
  inbound:   string[],     // partners this holon receives from
  outbound:  string[],     // partners this holon sends to
  lensConfig: { [partner]: { inbound: string[], outbound: string[], hops?: number, timestamp } },
  partnerNames: { [partner]: string },
  timestamp
}
```

It lives in the global `federation` table, keyed by the holon it describes;
read it with `getFederation(holon)`.

## Creating Federation

```javascript
// space1 sends its `items` lens to space2.
await holoSphere.federate('space1', 'space2', null, null, true, { inbound: [], outbound: ['items'] });
```

`lensConfig` (the sixth argument) is written from the first holon's point of
view. With `bidirectional` (the fifth, default `true`) the mirror image is
written for the second holon, so both records agree. Without a `lensConfig`
the two holons are linked but no lens flows.

## Who may federate

A holon's federation record — its partners, and which lenses flow each way —
is an **ambassador's word**, like every trust decision (`capabilities.js`,
SIGNING.md "Who may do what"). The record lives in the global `federation`
table keyed by the holon it describes; under an authorized read
(`getFederation`, and everything built on it: `subscribeFederated`,
`propagate`, the hex mirror) it resolves to the newest record an ambassador of
that holon signed. A member's or a stranger's newer write is recorded on the
relays and ignored.

- `federate(A, B)` writes both records; each counts on its own side only if
  the signer is an ambassador *there*. A bot founding both chats is; a person
  linking from a screen links their own side, and B's ambassador lets A in from
  B's. A holon nobody speaks for (no log, no anchored records, an H3 cell)
  is open and takes any record.
- `getFederationStanding(holon)` returns `{ record, raw, endorsed }`: what
  counts, the plain last-writer-wins record, and whether an ambassador signed
  what counts. A record no ambassador ever signed (written before the rule
  existed, or by a stranger) is not counted, but the first ambassador write
  starts from it — a legacy link survives the day its ambassador touches
  federation.
- Surfaces ask `may(await writeAcceptance(hs, holon), 'federation')` before
  offering the controls.

## Storing and Propagating Data

Data must be explicitly propagated to federated spaces:

```javascript
const data = {
  id: 'item1',
  title: 'Federation Example',
  value: 42
};

// Store data in space1
await holoSphere.put('space1', 'items', data);

// Propagate to federated spaces
await holoSphere.propagate('space1', 'items', data);
```

You can also enable automatic propagation in the `put()` method:

```javascript
// Store data and automatically propagate
await holoSphere.put('space1', 'items', data, null, {
  autoPropagate: true
});
```

### Retraction — deletes follow the copies

On an **H3-cell holon** a put also fans copies up the whole parent ancestry
(res-1 … res-0), so the record is readable at every coarser scale. `delete`
and `deleteAll` retract those copies automatically — without that, deleting
the original left it visible at every parent hexagon forever, since nothing
else ever removed it.

```javascript
await holoSphere.delete('89283082803ffff', 'items', 'item1');
// … also removes the copies at 8828308281fffff … 8029fffffffffff

await holoSphere.delete(holon, 'items', 'item1', null, { autoPropagate: false }); // opt out
await holoSphere.delete(holon, 'items', 'item1', null, { awaitPropagation: true }); // await it
```

A copy is removed **only when it is provably ours**: propagated records carry
a `_federation` stamp naming their origin holon (full copies keep it via the
internal `preserveFederationMeta` flag; holograms carry a soul pointing home).
Anything else at that key — the parent's own record, or a copy from a
different child holon that happens to share the id — is left untouched, so one
holon's delete can never take out another's data. Deleting a propagated copy
retracts nothing further: only the original walks the ancestry.

Records propagated *before* this existed have no `_federation` stamp and so
can't be identified as copies; retract them by hand with
`holoSphere.propagateDeletion(holon, lens, key)` (pass `key: null` to sweep
every copy from that holon in a lens).

### The home hex — a place as a partner

A holon can federate the H3 cell it calls home (`settings.hex`). The cell is a
partner like any other, with the same per-lens `inbound`/`outbound` directions,
and one thing no peer has: a **reach**. A cell sits inside a nest of coarser
hexagons, and `lensConfig[cell].hops` says how many of them an item climbs.

```javascript
await holoSphere.federateHolon(holon, '89283082803ffff', {
  lensConfig: { inbound: [], outbound: ['quests'], hops: 5 }
});

// From here on, an ORDINARY write places itself — no publish step:
await holoSphere.put(holon, 'quests', { id: 'q1', title: 'Repair the well' });
// … a pointer lands at 89283082803ffff and at its 5 coarser ancestors,
//   so the map lights up at five zoom levels instead of only the deepest.
```

This is the one fan-out that happens without the caller asking for it, and it
is scoped hard to earn that: only partners that are valid H3 cells, only with a
reach above 0, only for lenses in that cell's `outbound`. Ordinary partners are
untouched — propagating copies to every peer on every write is exactly what
`autoPropagate` being opt-in exists to prevent. `hops: 0` (or no `hops`) is a
partner with no automatic placement at all.

Deletes retract the whole placement, cell and ancestors together, through the
same ownership proof described above: the cell's copy is stamped with the
holon's origin, and each ancestor's with the cell's.

Read it back with the ordinary federated read — a cell is a holon, so
`getFederated(cell, lens)` and the map's per-cell subscription both see what
was placed there. Setting a lens `inbound` reads the exact cell only: the
ancestors are deliberately not read, or a village would inherit a continent.

The core wrapper is `@holons/core/federation`
(`readHomeHexLink` / `setHomeHexLink` / `unlinkHomeHex`, plus
`mirrorItemToHomeHex` for backfilling a board that was full before the lens was
opened).

## Accessing Federated Data

### Direct Retrieval

You can access data directly from any space:

```javascript
// Retrieve data from space2 (will resolve hologram if it's a hologram)
const data = await holoSphere.get('space2', 'items', 'item1', null, {
  resolveHolograms: true  // Default is true
});
```

### Aggregate Federated Data

Use `getFederated()` to get data from multiple federated spaces:

```javascript
// Get combined data from the local space and all its federated spaces
const federatedData = await holoSphere.getFederated('space2', 'items', {
  resolveHolograms: true,  // Default: true
  idField: 'id'             // Field to use as the unique identifier
});
```

## Soul Holograms

HoloSphere uses a simplified hologram system based on soul paths:

1. A hologram contains only an `id` and a `soul` property
2. The soul path is in the format: `appname/holon/lens/key`
3. When resolving a hologram, HoloSphere follows the soul path to retrieve the original data

By default, federation propagation uses holograms instead of duplicating data. This can be controlled:

```javascript
// Propagate with full data copy instead of holograms
await holoSphere.propagate('space1', 'items', data, {
  useHolograms: false
});
```

## Removing Federation

```javascript
// Remove federation relationship
await holoSphere.unfederate('space1', 'space2');
```

## Complete Example

Here's a complete example showing the proper way to set up and use federation:

```javascript
import HoloSphere from './holosphere.js';

async function federationExample() {
  const holoSphere = new HoloSphere('example-app');
  
  try {
    const space1 = 'public-space1';
    const space2 = 'public-space2';
    
    // Step 1: Create federation relationship
    await holoSphere.federate(space1, space2);
    
    // Step 2: Verify federation is set up properly
    const fedInfo1 = await holoSphere.getFederation(space1);
    const fedInfo2 = await holoSphere.getFederation(space2);
    
    console.log(`Federation info for ${space1}:`, fedInfo1);
    // Should include: federation: ['space2']
    
    console.log(`Federation info for ${space2}:`, fedInfo2);
    // Should include: notify: ['space1']
    
    // Step 3: Store data in space1
    const item = { 
      id: 'item1', 
      title: 'Federation Test', 
      value: 42 
    };
    
    await holoSphere.put(space1, 'items', item);
    
    // Step 4: Propagate data to federated spaces
    await holoSphere.propagate(space1, 'items', item);
    
    // Allow time for propagation
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    // Step 5: Access data from space2 (resolves hologram)
    const itemFromSpace2 = await holoSphere.get(space2, 'items', 'item1');
    console.log('Item from space2:', itemFromSpace2);
    
    // Step 6: Update item in space1
    const updatedItem = {
      ...item,
      value: 100,
      updated: true
    };
    
    await holoSphere.put(space1, 'items', updatedItem);
    
    // Since we're using soul holograms, the update is immediately visible
    // through the hologram without needing to propagate again
    
    // Verify update is visible through the hologram
    const updatedItemFromSpace2 = await holoSphere.get(space2, 'items', 'item1');
    console.log('Updated item from space2:', updatedItemFromSpace2);
    
    // Step 7: Clean up
    await holoSphere.unfederate(space1, space2);
  } finally {
    // Always close the HoloSphere instance
    await holoSphere.close();
  }
}

federationExample().catch(console.error);
```

## Troubleshooting

### Common Issues

1. **Federation Relationship**: Make sure to check both the federation list and notify list to understand data flow.

2. **Data Propagation**: If data isn't appearing in federated spaces, check:
   - The federation relationship was created correctly
   - The data was propagated explicitly or `autoPropagate` was set to `true`
   - The notify list includes the target space

3. **Reference Resolution**: If you're getting reference objects instead of the actual data:
   - Make sure `resolveHolograms` is set to `true` (it's the default)
   - Check that the original data still exists at the referenced location

4. **Timing Issues**: Data propagation is asynchronous. Add small delays (500-1000ms) between operations to allow propagation to complete.

### Best Practices

1. **Verify Federation Structure**: After creating a federation, check both spaces to ensure:
   - Source space has the target in its federation list
   - Target space has the source in its notify list

2. **Explicit Propagation**: Unless you're using `autoPropagate`, always call `propagate()` explicitly after storing data that should be shared.

3. **Choose the Right Propagation Method**:
   - Use `useHolograms: true` (default) to keep a single source of truth
   - Use `useHolograms: false` only when you need independent copies

4. **Cleanup**: Always close the HoloSphere instance when done to prevent resource leaks. 
# HoloSphere

HoloSphere is a JavaScript library that provides a spatial data management system using H3 geospatial indexing, with signed Nostr events on relays as the wire and a local event-sourced store as the cache (see STORE.md). It enables you to store, validate, and retrieve data organized by geographic location using holonic principles.

## What is a Holon?

A holon (from Greek 'holos' meaning whole, with suffix 'on' meaning part) is simultaneously a whole and a part. In HoloSphere, holons are implemented as hierarchical geographic cells that can:

1. Act as autonomous units (storing their own data)
2. Be part of larger holons (through H3's hierarchical structure)
3. Contain smaller holons (through subdivision)
4. Interact with peer holons (through the distributed network)

### Holonic Architecture

HoloSphere implements holonic architecture in two ways:

#### 1. Spatial Hierarchy
```javascript
// Get holons at different scales for a location
const holon = await sphere.getHolon(lat, lng, 7);  // City level
const parent = h3.cellToParent(holon, 6);          // Region level
const children = h3.cellToChildren(holon, 8);       // Neighborhood level

// Get entire hierarchy
const scales = sphere.getHolonScalespace(holon);    // All containing holons
```

#### 2. Data Organization
```javascript
// Store data in different aspects (lenses) of a holon
await sphere.put(holon, 'environment', {
    id: 'air-001',
    temperature: 22.5,
    humidity: 65
});

await sphere.put(holon, 'social', {
    id: 'event-001',
    type: 'gathering',
    participants: 50
});
```

### Use Cases

1. **Localized Structures**
   - Local environmental monitoring
   - Community event coordination
   - Neighborhood resource sharing
   - Municipal service management

```javascript
// Example: Local air quality monitoring
async function monitorLocalAir(lat, lng) {
    const neighborhood = await sphere.getHolon(lat, lng, 9);
    
    // Store reading
    await sphere.put(neighborhood, 'air-quality', {
        id: `reading-${Date.now()}`,
        pm25: 12.5,
        timestamp: Date.now()
    });
    
    // Get local trends
    const readings = await sphere.getAll(neighborhood, 'air-quality');
}
```

2. **Delocalized Structures**
   - Regional data aggregation
   - Cross-boundary collaboration
   - Distributed decision making
   - Resource flow tracking

```javascript
// Example: Regional resource coordination
async function coordinateResources(region) {
    // Get all sub-holons
    const localities = h3.cellToChildren(region, h3.getResolution(region) + 1);
    
    // Gather resource data from each locality
    const resources = await Promise.all(
        localities.map(async locality => {
            return sphere.getAll(locality, 'resources');
        })
    );
    
    // Roll the localities' totals up into the region: `compute` on any one
    // cell sums that cell and its siblings into their shared parent, as
    // `{ id: '<region>_aggregate', quantity: <total> }`.
    await sphere.compute(localities[0], 'resources', { operation: 'aggregate', fields: ['quantity'] });
}
```

3. **Hybrid Structures**
   - Adaptive governance systems
   - Scalable social networks
   - Emergency response coordination
   - Supply chain management

```javascript
// Example: Emergency response system
async function coordinateEmergency(incident) {
    const epicenter = await sphere.getHolon(incident.lat, incident.lng, 8);
    const region = h3.cellToParent(epicenter, 6);
    
    // Local response
    await sphere.put(epicenter, 'emergencies', {
        id: incident.id,
        type: incident.type,
        severity: incident.severity
    });
    
    // Regional coordination
    const nearbyResources = await sphere.getAll(region, 'resources');
    
    // Subscribe to updates
    sphere.subscribe(epicenter, 'emergencies', (data) => {
        updateResponsePlan(data);
    });
}
```

### Key Benefits

1. **Scalability**: Holons can be nested infinitely, allowing systems to scale organically
2. **Autonomy**: Each holon manages its own data while participating in larger structures
3. **Flexibility**: Systems can be organized both hierarchically and peer-to-peer
4. **Resilience**: Distributed storage ensures no single point of failure
5. **Adaptability**: Structures can evolve based on changing needs

## Installation

```bash
npm install holosphere
```

HoloSphere is the data layer on its own. For the Holons domain rules on top of
it (tasks, flows, federation, membership), install
[`@holons/core`](https://github.com/liminalvillage/holons/tree/dev/packages/core)
instead — `npm install @holons/core` brings the matching HoloSphere with it.

Node 20 or newer. On Node older than 22 also install `ws` (an optional
dependency): those versions have no built-in WebSocket.

## Quick Start

```javascript
import HoloSphere from 'holosphere';
import { generateSecretKey } from 'holosphere/nostr-events';

const sphere = new HoloSphere({
    appName: 'my-app',                        // namespace: instances share data only within one
    privateKey: generateSecretKey(),          // signs every write — keep it, it is your identity
    relays: ['wss://relay.example.org'],      // the wire; leave out for a local-only instance
    store: { adapter: 'file', dir: './holosphere-store' }   // 'memory' | 'indexeddb' | 'file'
});
await sphere.ready();                         // store open, relays connected; rejects if the store cannot open

// Store data at a location
const holon = await sphere.getHolon(40.7128, -74.0060, 7); // NYC at resolution 7
await sphere.put(holon, 'observations', {
    id: 'obs-001',
    temperature: 22.5,
    timestamp: Date.now()
});

await sphere.close();                         // flush the store, close the relays
```

What the constructor's choices mean:

- **No `relays`** — local-only: the store works, nothing is published or
  synced. `new HoloSphere('my-app')` (the examples below) is this form.
- **`relays` but no `privateKey`** — a throwaway key is generated, with a
  warning: writes are signed, but the identity is gone at the next start.
- **`store.adapter`** — defaults to IndexedDB in a browser and to memory
  elsewhere. A Node process that should keep its data passes `'file'`.
- **`signing.enforce`** — off by default: a read returns whatever was written
  last, by anyone. Turn it on (`'membership'`, or `'authority'` with your own
  rule) to read only what a holon's accepted keys signed. See
  [SIGNING.md](./SIGNING.md).

Records are signed Nostr events (kind 30078) on the relays, mirrored into the
local store; reads are local-first and catch up from the relays. More in
[NOSTR-BACKEND.md](./NOSTR-BACKEND.md) and [STORE.md](./STORE.md); sealed
(private) lenses in [PRIVACY.md](./PRIVACY.md).

## Real-World Examples

### Environmental Monitoring System

```javascript
// Define a schema for temperature readings
const tempSchema = {
    type: 'object',
    properties: {
        id: { type: 'string' },
        temperature: { type: 'number' },
        humidity: { type: 'number' },
        timestamp: { type: 'number' }
    },
    required: ['id', 'temperature', 'timestamp']
};

// Set up the system
const sphere = new HoloSphere('env-monitor', true); // strict mode enabled
await sphere.setSchema('temperature', tempSchema);

// Store a reading
async function storeReading(lat, lng, temp, humidity) {
    const holon = await sphere.getHolon(lat, lng, 8);
    const reading = {
        id: `temp-${Date.now()}`,
        temperature: temp,
        humidity: humidity,
        timestamp: Date.now()
    };
    
    return sphere.put(holon, 'temperature', reading);
}

// Get all readings for an area
async function getAreaReadings(lat, lng) {
    const holon = await sphere.getHolon(lat, lng, 8);
    return sphere.getAll(holon, 'temperature');
}

// Monitor an area: the readings already there, then every new one.
// Returns `{ unsubscribe }` — call it when you stop watching.
async function monitorArea(lat, lng, callback) {
    const holon = await sphere.getHolon(lat, lng, 8);
    return sphere.subscribe(holon, 'temperature', callback);   // callback(item, key)
}
```

### Location-Based Content System

```javascript
const sphere = new HoloSphere('local-content');

// Define content schema
const contentSchema = {
    type: 'object',
    properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        content: { type: 'string' },
        author: { type: 'string' },
        timestamp: { type: 'number' }
    },
    required: ['id', 'title', 'content', 'author']
};

await sphere.setSchema('articles', contentSchema);

// Post content for a location
async function postLocalContent(lat, lng, title, content, author) {
    const holon = await sphere.getHolon(lat, lng, 7);
    const article = {
        id: `article-${Date.now()}`,
        title,
        content,
        author,
        timestamp: Date.now()
    };
    
    await sphere.put(holon, 'articles', article);

    // Gather the area's article titles into its parent holon
    await sphere.compute(holon, 'articles', { operation: 'concatenate', fields: ['title'] });
}

// Get content for multiple zoom levels
async function getAreaContent(lat, lng) {
    const holon = await sphere.getHolon(lat, lng, 7);
    const scales = sphere.getHolonScalespace(holon);
    
    const content = {};
    for (const scale of scales) {
        content[scale] = await sphere.getAll(scale, 'articles');
    }
    
    return content;
}
```

### Data Validation Example

```javascript
// Strict validation with custom schema
const sphere = new HoloSphere('validated-data', true);

const measurementSchema = {
    type: 'object',
    properties: {
        id: { type: 'string' },
        value: { type: 'number' },
        unit: { type: 'string' },
        accuracy: { type: 'number' },
        timestamp: { type: 'number' }
    },
    required: ['id', 'value', 'unit'],
    additionalProperties: false
};

await sphere.setSchema('measurements', measurementSchema);

// This will succeed
await sphere.put(holon, 'measurements', {
    id: 'measure-1',
    value: 42.5,
    unit: 'celsius',
    accuracy: 0.1,
    timestamp: Date.now()
});

// This will fail due to schema validation
await sphere.put(holon, 'measurements', {
    id: 'measure-2',
    value: "invalid", // wrong type
    extra: "field"    // not allowed
});
```

## API Reference

### Constructor
```javascript
new HoloSphere({
    appName,       // String: namespace for your application
    privateKey,    // hex / nsec / Uint8Array: signs every write (or `signer`: a NIP-46 remote signer)
    relays,        // String[]: relay URLs; omit for a local-only instance
    store,         // { adapter: 'memory' | 'indexeddb' | 'file', dir }
    signing,       // { enforce, authority, vouch, shadow, perActorLenses } — see SIGNING.md
    nostr,         // relay options (timeouts, NIP-42 auth, projections) — see NOSTR-BACKEND.md
    strict         // Boolean: require a schema for every lens and refuse data that breaks it (default: false)
})

new HoloSphere(appName, strict)   // the short, local-only form
```

The full option and method list, with types, is in `holosphere.d.ts`.

### Core Methods

- `async ready()` - Resolves once the store is open and the relays are up
- `async close()` - Flush the store and close the relay connections
- `async getHolon(lat, lng, resolution)` - Get H3 index for coordinates
- `async put(holon, lens, data)` - Store data
- `async get(holon, lens, key)` - Retrieve specific data
- `async getAll(holon, lens)` - Retrieve all data
- `async delete(holon, lens, key)` - Delete specific data
- `async deleteAll(holon, lens)` - Delete all data
- `async setSchema(lens, schema)` - Set JSON schema for validation
- `async getSchema(lens)` - Get current schema
- `subscribe(holon, lens, callback)` - Replay what is there, then listen for changes; returns `{ unsubscribe }`
- `async login(privateKey)` / `async logout()` - Change or drop the signing identity

## Storage Architecture

Data in HoloSphere is organized by:
- **Holons**: H3 geographic indexes
- **Lenses**: Data categories/types
- **Items**: Individual data entries with unique IDs

## Dependencies

- h3-js: Uber's H3 geospatial indexing
- nostr-tools: relay transport, signing and NIP-44
- ajv: JSON Schema validation

## License

AGPL-3.0-or-later — see [LICENSE](./LICENSE) and the monorepo [LICENSING.md](https://github.com/liminalvillage/holons/blob/dev/LICENSING.md) (commercial license available).

## Federation

Two holons can be linked so that chosen lenses flow from one to the other.
A link names the lenses and the direction; nothing flows that the link does
not name. The full description is in [FEDERATION.md](./FEDERATION.md).

```javascript
// space1 sends its `items` lens to space2 (and space2's record says it receives it).
await sphere.federate('space1', 'space2', null, null, true, { inbound: [], outbound: ['items'] });

// Propagation is opt-in per write. By default it plants a POINTER in the
// partner — a hologram `{ id, soul }` that resolves to the original — so
// there is one source of truth and later edits show through.
await sphere.put('space1', 'items', { id: 'item1', value: 42 }, null, { autoPropagate: true });

const item = await sphere.get('space2', 'items', 'item1');
// → { id: 'item1', value: 42, _hologram: { soul: 'my-app/space1/items/item1', … } }

// Everything a holon holds plus what its partners send it, by id:
const all = await sphere.getFederated('space2', 'items');

// Live: the same view as a subscription.
const sub = sphere.subscribeFederated('space2', 'items', (items) => { /* … */ });

await sphere.unfederate('space1', 'space2');
```

- `federate(a, b, passwordA, passwordB, bidirectional = true, lensConfig)` —
  `lensConfig` is `{ inbound: string[], outbound: string[], hops?: number }`
  from `a`'s point of view; with `bidirectional` the mirror image is written
  for `b`.
- `propagate(holon, lens, data, options)` — send one record to the partners
  whose link names the lens. `options`: `useHolograms` (default `true`; `false`
  writes a detached copy), `targetSpaces`, `propagateToParents`,
  `maxParentLevels`, `federateToPartners`.
- `getFederation(holon)` — the link record: `{ id, name, federated, inbound,
  outbound, lensConfig, partnerNames, timestamp }`.
- On an H3-cell holon a propagated write also climbs to the parent hexagons,
  and `delete` retracts those copies. A holon can federate its home cell with
  a reach (`hops`) so ordinary writes place themselves on the map.
- With `signing.enforce` on, a holon's federation record counts only when one
  of its admins signed it.

### Message federation

For hosts that mirror a chat message into several chats and need to find the
copies again:

```javascript
await sphere.federateMessage('chat1', 'msg1', 'chat2', 'msg2', 'quest');
const messages = await sphere.getFederatedMessages('chat1', 'msg1');
await sphere.updateFederatedMessages('chat1', 'msg1', async (chatId, messageId) => {
    // update the copy in this chat
});
```

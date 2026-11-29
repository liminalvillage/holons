// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// File-backed session revocation store for single-node servers: core's
// in-memory store, loaded from and written back to one JSON file.
// Multi-instance / serverless deployments need a shared store (Redis, a DB
// table) behind the same SessionRevocationStore interface.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  createMemoryRevocationStore,
  type MemoryRevocationStore,
  type RevocationSnapshot,
} from "@holons/core/auth";

export function createFileRevocationStore(path: string): MemoryRevocationStore {
  let initial: Partial<RevocationSnapshot> | undefined;
  try {
    initial = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    initial = undefined; // first run, or unreadable — start empty
  }
  return createMemoryRevocationStore({
    initial,
    onChange(snap) {
      try {
        mkdirSync(dirname(path), { recursive: true });
        const tmp = `${path}.tmp`;
        writeFileSync(tmp, JSON.stringify(snap), { mode: 0o600 });
        renameSync(tmp, path);
      } catch (err) {
        console.error("session revocation store: write failed:", err);
      }
    },
  });
}

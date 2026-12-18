// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/** How long a signer gets to answer a connect, a key proof or a resumed grant. */
export const SIGNER_TIMEOUT_MS = 20_000;

/** `p`, or a rejection saying `what` did not answer within `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error(`${what} did not answer in time`)), ms);
    }),
  ]);
}

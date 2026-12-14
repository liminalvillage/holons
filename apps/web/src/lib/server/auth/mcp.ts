// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// "Sign in with Holons" for the remote MCP server: which return URLs the
// web server will send a bunker URL to.

/** The MCP server's connect-return URL, or null when `raw` points anywhere else. */
export function mcpReturnUrl(
  raw: unknown,
  publicUrl: string | undefined,
): URL | null {
  if (!publicUrl?.trim() || typeof raw !== "string") return null;
  let base: URL, to: URL;
  try {
    base = new URL(publicUrl.trim());
    to = new URL(raw);
  } catch {
    return null;
  }
  if (to.origin !== base.origin) return null;
  if (!/^\/oauth\/connect\/[\w-]+\/bunker$/.test(to.pathname)) return null;
  return new URL(to.origin + to.pathname);
}

/** What the MCP server says about a pending sign-in (its /info route). */
export interface McpPendingInfo {
  clientName: string;
  redirectHost: string;
  clientPubkey: string;
}

/**
 * Ask the MCP server, server to server, who is asking: the consent page shows
 * this and only this, and the key authorized is the one named here. Nothing
 * from the link the person followed is trusted beyond the (checked) return URL.
 */
export async function fetchMcpPending(
  back: URL,
  fetchFn: typeof fetch = fetch,
): Promise<McpPendingInfo | null> {
  const info = new URL(
    back.pathname.replace(/\/bunker$/, "/info"),
    back.origin,
  );
  try {
    const res = await fetchFn(info, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<McpPendingInfo>;
    if (
      typeof body.clientPubkey !== "string" ||
      !/^[0-9a-f]{64}$/.test(body.clientPubkey)
    )
      return null;
    return {
      clientName: String(body.clientName ?? "An MCP client").slice(0, 80),
      redirectHost: String(body.redirectHost ?? "").slice(0, 255),
      clientPubkey: body.clientPubkey,
    };
  } catch {
    return null;
  }
}

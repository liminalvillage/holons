// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from "vitest";
import { fetchMcpPending, mcpReturnUrl } from "./mcp";

describe("mcpReturnUrl", () => {
  const pub = "https://mcp.example";

  it("accepts the MCP server's connect-return path, without query or fragment", () => {
    expect(
      mcpReturnUrl(
        "https://mcp.example/oauth/connect/abc_D-1/bunker?bunker=x#y",
        pub,
      )?.href,
    ).toBe("https://mcp.example/oauth/connect/abc_D-1/bunker");
  });

  it("refuses another origin, another path, or no configured MCP server", () => {
    expect(
      mcpReturnUrl("https://evil.example/oauth/connect/abc/bunker", pub),
    ).toBeNull();
    expect(
      mcpReturnUrl("http://mcp.example/oauth/connect/abc/bunker", pub),
    ).toBeNull();
    expect(
      mcpReturnUrl("https://mcp.example/oauth/connect/abc", pub),
    ).toBeNull();
    expect(mcpReturnUrl("https://mcp.example/other", pub)).toBeNull();
    expect(
      mcpReturnUrl("https://mcp.example/oauth/connect/abc/bunker", undefined),
    ).toBeNull();
    expect(
      mcpReturnUrl("https://mcp.example/oauth/connect/abc/bunker", ""),
    ).toBeNull();
    expect(mcpReturnUrl(42, pub)).toBeNull();
    expect(mcpReturnUrl("not a url", pub)).toBeNull();
  });
});

describe("fetchMcpPending", () => {
  const back = new URL("https://mcp.example/oauth/connect/abc/bunker");
  const pk = "ab".repeat(32);
  const answer = (body: unknown, status = 200) =>
    (async (url: URL | RequestInfo) => {
      expect(String(url)).toBe("https://mcp.example/oauth/connect/abc/info");
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;

  it("takes the client's name, host and key from the MCP server", async () => {
    expect(
      await fetchMcpPending(
        back,
        answer({
          clientName: "Claude",
          redirectHost: "claude.ai",
          clientPubkey: pk,
        }),
      ),
    ).toEqual({
      clientName: "Claude",
      redirectHost: "claude.ai",
      clientPubkey: pk,
    });
  });

  it("is null for an expired sign-in, a bad key or an unreachable server", async () => {
    expect(
      await fetchMcpPending(back, answer({ error: "expired" }, 404)),
    ).toBeNull();
    expect(
      await fetchMcpPending(back, answer({ clientPubkey: "nope" })),
    ).toBeNull();
    expect(
      await fetchMcpPending(back, (async () => {
        throw new Error("down");
      }) as typeof fetch),
    ).toBeNull();
  });
});

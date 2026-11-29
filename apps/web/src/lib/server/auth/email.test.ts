// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect, vi } from "vitest";
import {
  createConsoleEmailTransport,
  createWebhookEmailTransport,
  emailTransportFromEnv,
} from "./email";

const msg = {
  to: "a@b.c",
  subject: "Sign in",
  text: "link",
  html: "<a>link</a>",
};

describe("email transports", () => {
  it("console logs the message", async () => {
    const lines: string[] = [];
    await createConsoleEmailTransport((l) => lines.push(l)).send(msg);
    expect(lines[0]).toContain("to=a@b.c");
  });

  it("webhook POSTs JSON with the bearer token and surfaces failures", async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 202 }));
    await createWebhookEmailTransport({
      url: "https://mail.example/hook",
      token: "t0k",
      fetchFn: fetchFn as unknown as typeof fetch,
    }).send(msg);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://mail.example/hook");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer t0k",
    );
    expect(JSON.parse(init.body as string)).toEqual(msg);

    const failing = createWebhookEmailTransport({
      url: "https://mail.example/hook",
      fetchFn: (async () =>
        new Response(null, { status: 500 })) as typeof fetch,
    });
    await expect(failing.send(msg)).rejects.toThrow(/500/);
  });

  it("is configured from env, refusing insecure or unknown setups", () => {
    expect(
      emailTransportFromEnv({}, { production: true }).transport,
    ).toBeNull();
    expect(
      emailTransportFromEnv(
        { EMAIL_TRANSPORT: "webhook", EMAIL_WEBHOOK_URL: "http://x" },
        { production: true },
      ).error,
    ).toMatch(/https/);
    expect(
      emailTransportFromEnv(
        {
          EMAIL_TRANSPORT: "webhook",
          EMAIL_WEBHOOK_URL: "http://localhost:9000",
        },
        { production: false },
      ).transport,
    ).not.toBeNull();
    // A webhook URL alone implies the webhook transport.
    expect(
      emailTransportFromEnv(
        { EMAIL_WEBHOOK_URL: "https://mail.example/send" },
        { production: true },
      ).transport,
    ).not.toBeNull();
    expect(
      emailTransportFromEnv(
        { EMAIL_TRANSPORT: "carrier-pigeon" },
        { production: true },
      ).error,
    ).toMatch(/unknown/);
  });
});

describe("one email transport", () => {
  it("SMTP_HOST alone selects SMTP for sign-in too", () => {
    const r = emailTransportFromEnv(
      { SMTP_HOST: "smtp.x.test" },
      { production: true },
    );
    expect(r.error).toBeUndefined();
    expect(r.transport).not.toBeNull();
  });
  it("EMAIL_TRANSPORT=smtp without SMTP_HOST is an error", () => {
    const r = emailTransportFromEnv(
      { EMAIL_TRANSPORT: "smtp" },
      { production: false },
    );
    expect(r.transport).toBeNull();
    expect(r.error).toMatch(/SMTP_HOST/);
  });
});

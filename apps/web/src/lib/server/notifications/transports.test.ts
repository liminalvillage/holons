// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it, vi } from "vitest";
import {
  consoleEmailTransport,
  createTransports,
  telegramTransport,
} from "./transports";

const msg = {
  kind: "mention" as const,
  subject: "S",
  text: "T",
  html: "<p>T</p>",
};

describe("notification transports", () => {
  it("falls back to console email without SMTP_HOST", async () => {
    const t = createTransports({});
    expect(t.map((x) => x.channel)).toEqual(["email"]);
    const log = vi.fn();
    await consoleEmailTransport(log).send("a@x.test", msg);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("a@x.test"));
  });

  it("adds telegram only when BOT_TOKEN is set, and SMTP when configured", () => {
    const t = createTransports({
      SMTP_HOST: "smtp.x.test",
      BOT_TOKEN: "1:abc",
    });
    expect(t.map((x) => x.channel)).toEqual(["email", "telegram"]);
  });

  it("telegram posts to sendMessage and surfaces HTTP errors", async () => {
    const ok = vi.fn(async () => new Response("{}", { status: 200 }));
    await telegramTransport("1:abc", ok as unknown as typeof fetch).send(
      "42",
      msg,
    );
    expect(ok).toHaveBeenCalledWith(
      "https://api.telegram.org/bot1:abc/sendMessage",
      expect.objectContaining({ method: "POST" }),
    );
    const bad = vi.fn(async () => new Response("", { status: 403 }));
    await expect(
      telegramTransport("1:abc", bad as unknown as typeof fetch).send(
        "42",
        msg,
      ),
    ).rejects.toThrow("403");
  });
});

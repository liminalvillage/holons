export const ssr = false;
export const prerender = false;

// Authentication is handled by the verified Telegram session (see
// $lib/server/telegramAuth + /api/auth/*). The old `?key=` private-key
// auto-auth was removed — keys are never accepted from the URL.

// A one-shot link to answer a join request (`/<holon>?link=<key>`) belongs
// to the kiosk: an admin who lands here with one is sent on, link intact.
import { redirect } from "@sveltejs/kit";
import { joinLinkHandoff } from "$lib/dna/links";

export function load({ url }: { url: URL }) {
  const kiosk = joinLinkHandoff(url.pathname, url.search);
  if (kiosk) redirect(307, kiosk);
  return {};
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /.well-known/did/nostr/<pubkey>.json — the DID document of a key
// (did:nostr, @holons/core/identity did.ts). It is a function of the key and
// this deployment's relays alone: it does not say whether the key has an
// account here, and never an address or a linked sign-in.

import type { RequestHandler } from "./$types";
import { didDocument, pubkeyOfDidDocumentFile } from "@holons/core/identity";
import { idContext } from "$lib/server/context";

const HEADERS = {
  "Content-Type": "application/did+json",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=3600",
};

export const GET: RequestHandler = ({ params }) => {
  const pubkey = pubkeyOfDidDocumentFile(params.file);
  if (!pubkey)
    return new Response(JSON.stringify({ error: "notFound" }), {
      status: 404,
      headers: HEADERS,
    });
  return new Response(
    JSON.stringify(didDocument(pubkey, { relays: idContext().relays })),
    { headers: HEADERS },
  );
};

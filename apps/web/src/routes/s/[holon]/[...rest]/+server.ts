// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /s/<holon>[/fragment|/holon-site.js|/holons.js|/holon.json|/llms.txt]:
// a holon's public site, for every holon whose ambassadors published one
// ($lib/server/sites).

import { env } from "$env/dynamic/private";
import type { RequestHandler } from "./$types";
import { hostedSites } from "$lib/server/sites";

const answer: RequestHandler = ({ params, request }) =>
  hostedSites(env).handle(params.holon, request);

export const GET = answer;
export const HEAD = answer;

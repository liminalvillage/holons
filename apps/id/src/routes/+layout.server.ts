// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import type { LayoutServerLoad } from "./$types";
import { idContext } from "$lib/server/context";

export const load: LayoutServerLoad = ({ locals }) => ({
  lang: locals.lang,
  service: idContext().name,
});

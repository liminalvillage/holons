// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import type { Lang } from "$lib/i18n";

declare global {
  namespace App {
    interface Locals {
      lang: Lang;
    }
  }
}

export {};

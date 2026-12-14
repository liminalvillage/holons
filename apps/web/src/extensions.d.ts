// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// The modules named in HOLONS_VIEW_EXTENSIONS, served by the build
// (`viewExtensionsPlugin`, @holons/core/extensions). Empty unless the
// deployment names some.
declare module "virtual:holons-view-extensions" {
  export const modules: readonly unknown[];
}

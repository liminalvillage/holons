// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// View extensions: screens that live outside this repository and are added to
// the apps (kiosk tab, dashboard page) when they are built. The deployment
// names them in `HOLONS_VIEW_EXTENSIONS`; with nothing named the apps are
// exactly what this repository holds.
//
// The contract is deliberately small and free of any UI framework: an
// extension says what it is called, and how to load its component. The app
// decides where it shows, and hands the component the holon on screen.

/** What the app hands an extension about the holon on screen. */
export interface ViewContext {
  /** The holon on screen. */
  holon: string;
  /** The app's HoloSphere (identity-aware; the one factory's instance). */
  holosphere: unknown;
}

/**
 * The props an app gives an extension's component: the holon on screen, the
 * app's HoloSphere, the language on screen, and who is signed in on this
 * device (null when nobody is).
 */
export interface ViewProps extends ViewContext {
  lang: string;
  actor: { id: string; name?: string } | null;
}

/** A screen an extension adds. */
export interface ViewExtension {
  /** Path segment and tab id: lowercase letters, digits and dashes. */
  id: string;
  /** What the screen is called — one name, or one per language (`en` is the fallback). */
  label: string | Readonly<Record<string, string>>;
  /** An icon of the app's own catalogue, by name; the app falls back to its default. */
  icon?: string;
  /** Load the component (default export); the app gives it `ViewProps`. */
  load: () => Promise<{ default: unknown }>;
  /**
   * Whether this holon has the screen. Absent = always. A screen that is not
   * available is not offered; it may become so later (the app asks again
   * when the holon changes).
   */
  available?: (ctx: ViewContext) => boolean | Promise<boolean>;
}

/** The module an app imports to get the extensions it was built with. */
export const VIEW_EXTENSIONS_MODULE = 'virtual:holons-view-extensions';

const ID = /^[a-z][a-z0-9-]{1,23}$/;

/** The specifiers named in `HOLONS_VIEW_EXTENSIONS` (comma-separated: packages or absolute paths). */
export function viewExtensionSpecs(
  env: Record<string, string | undefined> = {}
): string[] {
  const seen = new Set<string>();
  for (const raw of String(env.HOLONS_VIEW_EXTENSIONS ?? '').split(',')) {
    const spec = raw.trim();
    if (spec) seen.add(spec);
  }
  return [...seen];
}

/** The source of the module that hands an app its extensions' modules. */
export function viewExtensionsSource(specs: readonly string[]): string {
  const lines = specs.map(
    (spec, i) => `import * as m${i} from ${JSON.stringify(spec)};`
  );
  lines.push(`export const modules = [${specs.map((_, i) => `m${i}`).join(', ')}];`);
  return lines.join('\n') + '\n';
}

/**
 * The build plug-in (Vite/Rollup shape, no dependency on either) that serves
 * `VIEW_EXTENSIONS_MODULE`. Put it in an app's `vite.config`.
 */
export function viewExtensionsPlugin(specs: readonly string[]): {
  name: string;
  resolveId(id: string): string | null;
  load(id: string): string | null;
} {
  const resolved = '\0' + VIEW_EXTENSIONS_MODULE;
  return {
    name: 'holons-view-extensions',
    resolveId: id => (id === VIEW_EXTENSIONS_MODULE ? resolved : null),
    load: id => (id === resolved ? viewExtensionsSource(specs) : null),
  };
}

function isView(v: unknown): v is ViewExtension {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== 'string' || !ID.test(o.id)) return false;
  if (typeof o.load !== 'function') return false;
  if (o.available !== undefined && typeof o.available !== 'function')
    return false;
  if (typeof o.label === 'string') return Boolean(o.label.trim());
  if (!o.label || typeof o.label !== 'object') return false;
  const names = Object.values(o.label as Record<string, unknown>);
  return names.length > 0 && names.every(n => typeof n === 'string' && n.trim());
}

/**
 * The screens the loaded modules add: each module exports `view` (one) or
 * `views` (several). Malformed ones, ids the app already uses (`reserved`)
 * and repeats are dropped, never thrown on — a bad extension must not take
 * the app down.
 */
export function viewExtensionsOf(
  modules: readonly unknown[],
  reserved: Iterable<string> = []
): ViewExtension[] {
  const taken = new Set<string>(reserved);
  const out: ViewExtension[] = [];
  for (const mod of modules) {
    const m = (mod ?? {}) as { view?: unknown; views?: unknown };
    const offered = [m.view, ...(Array.isArray(m.views) ? m.views : [])];
    for (const v of offered) {
      if (!isView(v) || taken.has(v.id)) continue;
      taken.add(v.id);
      out.push(v);
    }
  }
  return out;
}

/** A screen's name in a language (falls back to English, then to any name it has). */
export function viewLabel(view: Pick<ViewExtension, 'label'>, lang = 'en'): string {
  if (typeof view.label === 'string') return view.label;
  return view.label[lang] ?? view.label.en ?? Object.values(view.label)[0] ?? '';
}

/** Whether the holon has the screen; an extension that throws does not have it. */
export async function viewAvailable(
  view: Pick<ViewExtension, 'available'>,
  ctx: ViewContext
): Promise<boolean> {
  if (!view.available) return true;
  try {
    return (await view.available(ctx)) === true;
  } catch {
    return false;
  }
}

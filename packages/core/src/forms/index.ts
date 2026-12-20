// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/forms
 *
 * Forms as data. A holon describes what it asks (an application, an intake,
 * a sign-up) as a definition; every surface renders it its own way (the bot
 * question by question, a website as steps, the kiosk as a card) and every
 * server checks answers against the same definition with these functions.
 *
 * The format is the one packages/telegram-ui/data/booking.json already uses:
 * a flat `sections` list where `type: 'section'` entries start a group and the
 * rest are questions. Answers are keyed by `storageKey` (or `id`); a select
 * stores option values (a list for a multi choice) and an "Other" answer's
 * free text in `<key>_other`.
 */

/** `hidden`: an answer a surface fills in itself (a prefilled event, a video watched); stored, never asked. */
export type FieldType = 'section' | 'text' | 'textarea' | 'single_select' | 'multi_select' | 'date' | 'hidden';
export const FIELD_TYPES: readonly FieldType[] = Object.freeze([
  'section',
  'text',
  'textarea',
  'single_select',
  'multi_select',
  'date',
  'hidden',
]);

export interface FormOption {
  value: string;
  label?: string;
  hint?: string;
}

/**
 * When a question is asked, given the answers so far:
 * - `{ field, in: [...] }`    the answer (or any of a multi choice) is one of these
 * - `{ field, notIn: [...] }` the answer is none of these
 * - `{ field, gte: n }`       the answer is a number at least n
 * - `{ allEmpty: [...] }`     every one of these is unanswered
 * - `{ anyFilled: [...] }`    at least one of these is answered
 * - a list of conditions      all of them hold
 */
export type Condition =
  | { field: string; in: string[] }
  | { field: string; notIn: string[] }
  | { field: string; gte: number }
  | { allEmpty: string[] }
  | { anyFilled: string[] }
  | Condition[];

export interface FormField {
  id: string;
  type: FieldType;
  /** Short name, used in summaries and errors. Sections use `title`. */
  label?: string;
  /** The question as asked. */
  prompt?: string;
  title?: string;
  description?: string;
  hint?: string;
  icon?: string;
  /** `text` only: email, url, number, tel or text. */
  inputType?: string;
  required?: boolean;
  storageKey?: string;
  options?: FormOption[];
  allowOther?: boolean;
  otherPrompt?: string;
  showIf?: Condition;
  validation?: {
    pattern?: string;
    errorMessage?: string;
    min?: number;
    max?: number;
    maxLength?: number;
  };
  [extra: string]: unknown;
}

export interface FormDefinition {
  /** The form's id within its holon, e.g. `apply` or `pilot`. */
  id?: string;
  /** Bumped when questions change, so stored answers know which they answered. */
  revision?: number;
  /** Format version of the file (booking.json says 2.0.0). */
  version?: string;
  metadata?: {
    title?: string;
    description?: string;
    completionTitle?: string;
    completionMessage?: string;
    adminNotification?: {
      enabled?: boolean;
      adminIds?: string[];
      /** A Telegram channel or group (@name or -100… id) told about each submission. */
      channel?: string;
      notifyOnSubmit?: boolean;
      notifyOnStart?: boolean;
    };
    [extra: string]: unknown;
  };
  settings?: Record<string, unknown>;
  sections: FormField[];
}

export type Answers = Record<string, unknown>;
export type FormData = Record<string, string | string[]>;

export const OTHER = 'other';
const MAX_TEXT = 10_000;
const MAX_ITEMS = 50;
const MAX_ITEM = 500;

const isEmpty = (v: unknown) => (Array.isArray(v) ? v.length === 0 : String(v ?? '').trim() === '');

/** Where a question's answer is stored. */
export const keyOf = (f: FormField) => f.storageKey || f.id;

/** The questions, without the section headers. */
export const questionsOf = (def: FormDefinition) => def.sections.filter((f) => f.type !== 'section');

/**
 * Does a condition hold for the answers so far? An unknown condition holds:
 * the question is asked rather than silently lost.
 */
export function conditionHolds(cond: Condition | undefined | null, data: Answers = {}): boolean {
  if (!cond) return true;
  if (Array.isArray(cond)) return cond.every((c) => conditionHolds(c, data));
  const c = cond as Record<string, unknown>;
  if (Array.isArray(c.allEmpty)) return (c.allEmpty as string[]).every((k) => isEmpty(data[k]));
  if (Array.isArray(c.anyFilled)) return (c.anyFilled as string[]).some((k) => !isEmpty(data[k]));
  if (typeof c.field === 'string') {
    const v = data[c.field];
    if (typeof c.gte === 'number') {
      const n = Number(String(v ?? '').trim());
      return !isEmpty(v) && Number.isFinite(n) && n >= c.gte;
    }
    const values = (Array.isArray(v) ? v : [v]).map((x) => String(x ?? ''));
    if (Array.isArray(c.in)) return values.some((x) => (c.in as string[]).includes(x));
    if (Array.isArray(c.notIn)) return !values.some((x) => (c.notIn as string[]).includes(x));
  }
  return true;
}

/** Is this question (or section) asked, given the answers so far? */
export const fieldApplies = (f: FormField, data: Answers = {}) => conditionHolds(f.showIf, data);

/** The questions asked, given the answers so far, in order. */
export const visibleQuestions = (def: FormDefinition, data: Answers = {}) =>
  questionsOf(def).filter((f) => fieldApplies(f, data));

/** Problems with a definition itself: unknown types, duplicate keys, selects without options, conditions on unknown questions. */
export function validateDefinition(def: unknown): string[] {
  const problems: string[] = [];
  const d = def as FormDefinition;
  if (!d || typeof d !== 'object' || !Array.isArray(d.sections)) return ['a form needs a sections list'];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const f of d.sections) {
    if (!f || typeof f.id !== 'string' || !f.id) {
      problems.push('every entry needs an id');
      continue;
    }
    if (ids.has(f.id)) problems.push(`duplicate id ${f.id}`);
    ids.add(f.id);
    if (!FIELD_TYPES.includes(f.type)) problems.push(`${f.id}: unknown type ${String(f.type)}`);
    if (f.type === 'section') continue;
    const key = keyOf(f);
    if (keys.has(key)) problems.push(`duplicate storage key ${key}`);
    keys.add(key);
    if ((f.type === 'single_select' || f.type === 'multi_select') && !(f.options?.length || f.allowOther)) {
      problems.push(`${f.id}: a select needs options`);
    }
    if (f.validation?.pattern) {
      try {
        new RegExp(f.validation.pattern);
      } catch {
        problems.push(`${f.id}: invalid pattern`);
      }
    }
  }
  const refs = (c: unknown): string[] => {
    if (!c) return [];
    if (Array.isArray(c)) return c.flatMap(refs);
    const o = c as Record<string, unknown>;
    return [
      ...(typeof o.field === 'string' ? [o.field] : []),
      ...((o.allEmpty as string[]) ?? []),
      ...((o.anyFilled as string[]) ?? []),
    ];
  };
  for (const f of d.sections) {
    for (const r of refs(f?.showIf)) if (!keys.has(r)) problems.push(`${f.id}: showIf names unknown ${r}`);
  }
  return problems;
}

export interface ParsedAnswers {
  data: FormData;
  /** Answers of the wrong shape: a wrong type, an option the question doesn't offer. */
  errors: { key: string; error: string }[];
}

/**
 * Keep only the answers the form asks for, in their stored shape. Questions
 * not asked (showIf) are dropped with their `_other`; unknown keys are dropped;
 * text is trimmed.
 */
export function parseAnswers(def: FormDefinition, input: unknown): ParsedAnswers {
  const raw = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Answers;
  const data: FormData = {};
  const errors: ParsedAnswers['errors'] = [];

  for (const f of questionsOf(def)) {
    const key = keyOf(f);
    const v = raw[key];
    if (v === undefined || v === null || v === '') continue;
    const allowed = new Set([...(f.options ?? []).map((o) => o.value), ...(f.allowOther ? [OTHER] : [])]);

    if (f.type === 'multi_select') {
      if (!Array.isArray(v) || v.length > MAX_ITEMS || !v.every((x) => typeof x === 'string' && x.length <= MAX_ITEM)) {
        errors.push({ key, error: 'must be a list of choices' });
        continue;
      }
      const bad = v.filter((x) => !allowed.has(x));
      if (bad.length) errors.push({ key, error: `not a choice: ${bad.join(', ')}` });
      else if (v.length) data[key] = [...new Set(v as string[])];
    } else if (f.type === 'single_select') {
      if (typeof v !== 'string') errors.push({ key, error: 'must be one choice' });
      else if (!allowed.has(v)) errors.push({ key, error: `not a choice: ${v}` });
      else data[key] = v;
    } else if (typeof v === 'string' || typeof v === 'number') {
      const s = String(v).trim();
      const max = f.validation?.maxLength ?? MAX_TEXT;
      if (s.length > max) errors.push({ key, error: `at most ${max} characters` });
      else if (s) data[key] = s;
    } else {
      errors.push({ key, error: 'must be text' });
    }

    const other = raw[`${key}_other`];
    if (f.allowOther && typeof other === 'string' && other.trim()) {
      const chosen = data[key];
      if (chosen === OTHER || (Array.isArray(chosen) && chosen.includes(OTHER))) {
        data[`${key}_other`] = other.trim().slice(0, MAX_TEXT);
      }
    }
  }

  // Forget what isn't asked, given the answers (a question can hide another).
  for (const f of questionsOf(def)) {
    if (fieldApplies(f, data)) continue;
    delete data[keyOf(f)];
    delete data[`${keyOf(f)}_other`];
  }
  return { data, errors };
}

/** An answer, without an "Other" that has no text. */
function chosen(f: FormField, data: Answers): unknown {
  const key = keyOf(f);
  const v = data[key];
  const otherText = !isEmpty(data[`${key}_other`]);
  if (Array.isArray(v)) return otherText ? v : v.filter((x) => x !== OTHER);
  if (v === OTHER && !otherText) return '';
  return v;
}

/** Required questions unanswered or invalid, by storage key, in the order they're asked. */
export function missingFields(def: FormDefinition, data: Answers): string[] {
  const out: string[] = [];
  for (const f of visibleQuestions(def, data)) {
    const key = keyOf(f);
    const v = chosen(f, data);
    if (isEmpty(v)) {
      if (f.required) out.push(key);
      continue;
    }
    if (Array.isArray(v)) continue;
    const s = String(v).trim();
    const val = f.validation ?? {};
    if (val.pattern && !new RegExp(val.pattern).test(s)) {
      out.push(key);
      continue;
    }
    if (f.inputType === 'number' || typeof val.min === 'number' || typeof val.max === 'number') {
      const n = Number(s);
      if (
        !Number.isFinite(n) ||
        (typeof val.min === 'number' && n < val.min) ||
        (typeof val.max === 'number' && n > val.max)
      ) {
        out.push(key);
      }
    }
  }
  return out;
}

const labelOf = (f: FormField, value: string) =>
  value === OTHER ? 'Other' : f.options?.find((o) => o.value === value)?.label ?? value;

/** One answer as text, or '' when it was left blank or isn't asked. */
export function answerText(def: FormDefinition, data: Answers, key: string): string {
  const f = questionsOf(def).find((q) => keyOf(q) === key);
  if (!f || !fieldApplies(f, data)) return '';
  const v = chosen(f, data);
  const other = String(data[`${key}_other`] ?? '').trim();
  const values = (Array.isArray(v) ? v : isEmpty(v) ? [] : [v]).map(String);
  return values.map((x) => (x === OTHER && other ? `Other: ${other}` : labelOf(f, x))).join(', ');
}

/** The answers as readable text, a block per section: for notifications and copies. */
export function describeAnswers(def: FormDefinition, data: Answers): string {
  const blocks: string[][] = [[]];
  for (const f of def.sections) {
    if (f.type === 'section') {
      if (blocks[blocks.length - 1].length) blocks.push([]);
      continue;
    }
    const text = answerText(def, data, keyOf(f));
    if (text) blocks[blocks.length - 1].push(`${f.label || f.prompt || f.id}: ${text}`);
  }
  return blocks
    .filter((b) => b.length)
    .map((b) => b.join('\n'))
    .join('\n\n');
}

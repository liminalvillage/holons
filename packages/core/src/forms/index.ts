// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/forms — a holon's forms, as data.
 *
 * Every holon can have forms (a pilot application, a residency application,
 * a sign-up). A form is a definition: its questions in order, with section
 * headings between them, each question's options and rules, and when it is
 * asked at all (`showIf`). The same definition drives every surface: a
 * website renders it, the bot checks answers against it, and the team's
 * summary reads its labels. This module owns what a definition is and what
 * a valid set of answers to it is; `@holons/core/applications` keeps them.
 *
 * Answers (`data`) are keyed by question id: a single choice is its option
 * value, a multi-choice a list of option values (with `other` among them
 * when the question allows it, and the text in `<id>_other`), anything else
 * text. A question that is not shown is not answered.
 */

import type { HoloSphere } from 'holosphere';

/** The lens a holon keeps its form definitions in, one item per form id. */
export const FORMS_LENS = 'forms';

export type QuestionType = 'section' | 'text' | 'textarea' | 'single_select' | 'multi_select' | 'date';

export interface FormOption {
  value: string;
  label: string;
}

/** When a question is asked: every condition in a list must hold. */
export type ShowIf = ShowIfCondition | ShowIfCondition[];
export type ShowIfCondition =
  | { field: string; in: string[] }
  | { field: string; notIn: string[] }
  | { field: string; gte: number }
  | { field: string; lte: number }
  | { allEmpty: string[] };

export interface FormQuestion {
  id: string;
  type: QuestionType;
  /** Headings only. */
  title?: string;
  description?: string;
  /** The short name used in summaries and errors. */
  label?: string;
  prompt?: string;
  hint?: string;
  /** `text` only: email, url, number, text. */
  inputType?: string;
  required?: boolean;
  options?: FormOption[];
  allowOther?: boolean;
  otherPrompt?: string;
  showIf?: ShowIf;
  validation?: { pattern?: string; min?: number; max?: number; errorMessage?: string };
}

export interface AdminNotification {
  enabled?: boolean;
  notifyOnSubmit?: boolean;
  /** Telegram users told in a direct message. */
  adminIds?: string[];
  /** Telegram groups or channels told. */
  chatIds?: string[];
}

export interface FormDefinition {
  id: string;
  revision?: number;
  version?: string;
  metadata?: {
    title?: string;
    description?: string;
    completionTitle?: string;
    completionMessage?: string;
    /** Who hears about a new submission. Never shown to the public. */
    adminNotification?: AdminNotification;
  };
  settings?: Record<string, unknown>;
  sections: FormQuestion[];
}

export type FormAnswers = Record<string, string | string[]>;

/** The value that stands for "something else" in a question that allows it. */
export const OTHER = 'other';
/** The key an "other" answer's text is kept under. */
export const otherKey = (id: string) => `${id}_other`;

const FORM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const QUESTION_ID_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const TYPES: readonly QuestionType[] = ['section', 'text', 'textarea', 'single_select', 'multi_select', 'date'];
const MAX_TEXT = 10_000;
const MAX_ITEMS = 50;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Is `id` usable as a form id (and so as a file name and an item id)? */
export const isFormId = (id: unknown): id is string => typeof id === 'string' && FORM_ID_RE.test(id);

/** Check a definition's shape; unknown question types and duplicate ids are errors. */
export function parseFormDefinition(input: unknown): { ok: true; form: FormDefinition } | { ok: false; error: string } {
  if (!isObject(input)) return { ok: false, error: 'a form is a JSON object' };
  if (!isFormId(input.id)) return { ok: false, error: 'id must be 1–64 characters of a-z 0-9 _ -' };
  if (!Array.isArray(input.sections) || !input.sections.length) return { ok: false, error: 'sections must be a non-empty list' };
  const seen = new Set<string>();
  for (const [i, q] of input.sections.entries()) {
    if (!isObject(q)) return { ok: false, error: `sections[${i}] is not an object` };
    if (typeof q.id !== 'string' || !QUESTION_ID_RE.test(q.id)) return { ok: false, error: `sections[${i}].id is not a valid id` };
    if (seen.has(q.id)) return { ok: false, error: `question id ${q.id} appears twice` };
    seen.add(q.id);
    if (!TYPES.includes(q.type as QuestionType)) return { ok: false, error: `${q.id}: unknown type ${String(q.type)}` };
    if (q.type === 'single_select' || q.type === 'multi_select') {
      const opts = q.options;
      if (!Array.isArray(opts) || !opts.every((o) => isObject(o) && typeof o.value === 'string' && typeof o.label === 'string')) {
        return { ok: false, error: `${q.id}: options must be a list of { value, label }` };
      }
    }
    const pattern = isObject(q.validation) ? q.validation.pattern : undefined;
    if (pattern !== undefined) {
      try {
        new RegExp(String(pattern));
      } catch {
        return { ok: false, error: `${q.id}: validation.pattern is not a regular expression` };
      }
    }
  }
  return { ok: true, form: input as unknown as FormDefinition };
}

/** The questions people answer: every entry that is not a heading. */
export const questionsOf = (form: FormDefinition): FormQuestion[] => form.sections.filter((q) => q.type !== 'section');

const isEmpty = (v: unknown) => (Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim());

function holds(c: ShowIfCondition, data: FormAnswers): boolean {
  if ('allEmpty' in c) return c.allEmpty.every((k) => isEmpty(data[k]));
  const v = data[c.field];
  const values = Array.isArray(v) ? v : isEmpty(v) ? [] : [String(v).trim()];
  if ('in' in c) return values.some((x) => c.in.includes(x));
  if ('notIn' in c) return !values.some((x) => c.notIn.includes(x));
  const n = Number(Array.isArray(v) ? NaN : String(v ?? '').trim() || NaN);
  if ('gte' in c) return Number.isFinite(n) && n >= c.gte;
  if ('lte' in c) return Number.isFinite(n) && n <= c.lte;
  return true;
}

/** Is `question` asked, given the answers so far? */
export function isShown(question: FormQuestion, data: FormAnswers): boolean {
  if (!question.showIf) return true;
  const all = Array.isArray(question.showIf) ? question.showIf : [question.showIf];
  return all.every((c) => holds(c, data));
}

export interface AnswerError {
  id: string;
  message: string;
}

const labelOf = (q: FormQuestion) => q.label ?? q.prompt ?? q.id;

/**
 * Check answers against a form. Unknown keys and answers to questions that
 * are not shown are dropped; a wrong type, an unknown option, a missing
 * required answer or a failed pattern is an error. Text is trimmed.
 */
export function checkAnswers(
  form: FormDefinition,
  input: unknown,
): { ok: true; data: FormAnswers } | { ok: false; errors: AnswerError[] } {
  if (!isObject(input)) return { ok: false, errors: [{ id: '', message: 'the answers must be an object' }] };
  const errors: AnswerError[] = [];
  const data: FormAnswers = {};
  const fail = (q: FormQuestion, message: string) => errors.push({ id: q.id, message: `${labelOf(q)}: ${message}` });

  // Shape first, so showIf reads cleaned values.
  for (const q of questionsOf(form)) {
    const v = input[q.id];
    if (v === undefined || v === null) continue;
    if (q.type === 'multi_select') {
      if (!Array.isArray(v) || v.length > MAX_ITEMS || !v.every((x) => typeof x === 'string')) {
        fail(q, 'must be a list of choices');
        continue;
      }
      const allowed = new Set((q.options ?? []).map((o) => o.value));
      if (q.allowOther) allowed.add(OTHER);
      const unknown = v.filter((x) => !allowed.has(x));
      if (unknown.length) {
        fail(q, `not a choice: ${unknown.join(', ')}`);
        continue;
      }
      const list = [...new Set(v as string[])];
      if (list.length) data[q.id] = list;
      if (q.allowOther && list.includes(OTHER)) {
        const text = input[otherKey(q.id)];
        if (typeof text !== 'string' || !text.trim()) fail(q, 'describe the other choice');
        else data[otherKey(q.id)] = text.trim().slice(0, MAX_TEXT);
      }
      continue;
    }
    if (typeof v !== 'string' && typeof v !== 'number') {
      fail(q, 'must be text');
      continue;
    }
    const text = String(v).trim();
    if (!text) continue;
    if (text.length > MAX_TEXT) {
      fail(q, `at most ${MAX_TEXT} characters`);
      continue;
    }
    if (q.type === 'single_select') {
      const ok = (q.options ?? []).some((o) => o.value === text) || (q.allowOther && text === OTHER);
      if (!ok) {
        fail(q, `not a choice: ${text}`);
        continue;
      }
      if (q.allowOther && text === OTHER) {
        const other = input[otherKey(q.id)];
        if (typeof other !== 'string' || !other.trim()) {
          fail(q, 'describe the other choice');
          continue;
        }
        data[otherKey(q.id)] = other.trim().slice(0, MAX_TEXT);
      }
    }
    if (q.type === 'date' && Number.isNaN(Date.parse(text))) {
      fail(q, 'must be a date');
      continue;
    }
    data[q.id] = text;
  }

  // Then what is asked: drop answers to hidden questions, require the rest.
  for (const q of questionsOf(form)) {
    if (!isShown(q, data)) {
      delete data[q.id];
      delete data[otherKey(q.id)];
      continue;
    }
    if (errors.some((e) => e.id === q.id)) continue;
    const v = data[q.id];
    if (v === undefined) {
      if (q.required) fail(q, 'required');
      continue;
    }
    const rule = q.validation;
    if (rule && typeof v === 'string') {
      const bad = () => fail(q, rule.errorMessage ?? 'not valid');
      if (rule.pattern && !new RegExp(rule.pattern).test(v)) {
        bad();
        continue;
      }
      const n = Number(v);
      if ((rule.min !== undefined && !(n >= rule.min)) || (rule.max !== undefined && !(n <= rule.max))) bad();
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, data };
}

/** The definition as anyone may see it: who is notified stays private. */
export function publicForm(form: FormDefinition): FormDefinition {
  if (!form.metadata?.adminNotification) return form;
  const { adminNotification: _private, ...metadata } = form.metadata;
  return { ...form, metadata };
}

/** The Telegram chats told about a new submission (groups/channels first). */
export function notifyTargets(form: FormDefinition): string[] {
  const n = form.metadata?.adminNotification;
  if (!n || n.enabled === false || n.notifyOnSubmit === false) return [];
  return [...new Set([...(n.chatIds ?? []), ...(n.adminIds ?? [])].map(String).filter(Boolean))];
}

/** An answer as people read it: option labels, lists joined, "other" text inline. */
export function answerText(q: FormQuestion, data: FormAnswers): string {
  const v = data[q.id];
  if (v === undefined) return '';
  const label = (x: string) => (x === OTHER && q.allowOther ? `Other: ${data[otherKey(q.id)] ?? ''}` : (q.options?.find((o) => o.value === x)?.label ?? x));
  return Array.isArray(v) ? v.map(label).join(', ') : q.options ? label(v) : v;
}

/** The answers as text, section by section: `Label: answer` lines, headings as titles. */
export function describeAnswers(form: FormDefinition, data: FormAnswers): string {
  const blocks: string[][] = [];
  let current: string[] = [];
  let title = '';
  const flush = () => {
    if (current.length) blocks.push(title ? [title, ...current] : current);
    current = [];
  };
  for (const q of form.sections) {
    if (q.type === 'section') {
      flush();
      title = q.title ?? '';
      continue;
    }
    const text = answerText(q, data);
    if (text) current.push(`${labelOf(q)}: ${text}`);
  }
  flush();
  return blocks.map((b) => b.join('\n')).join('\n\n');
}

/** A holon's form from its `forms` lens, or null when it has none (or it does not parse). */
export async function readForm(hs: HoloSphere, holon: string, formId: string): Promise<FormDefinition | null> {
  if (!isFormId(formId)) return null;
  try {
    const rec = (await hs.get(String(holon), FORMS_LENS, formId)) as (Record<string, unknown> & { _deleted?: boolean }) | null;
    if (!rec || rec._deleted) return null;
    const parsed = parseFormDefinition(rec);
    return parsed.ok ? parsed.form : null;
  } catch {
    return null;
  }
}

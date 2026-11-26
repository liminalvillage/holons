// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Business-edition overrides. The community catalogs (en/it/es) stay the
// source of truth; the org edition layers these partial overrides on top
// (`makeTranslator(lang, edition)`), so a missing key simply falls through
// to the community string. Vocabulary follows @holons/core/vocabulary's
// business pack: quest→task, flows→budgets, appreciation→kudos,
// hologram→linked item. What a holon is called is NOT overlaid here: the
// catalogs write `{@holon}` tokens and the deployment's noun fills them
// (`VITE_HOLON_NOUN=company` / `org` / `team` on a Business kiosk).

import type { Msg } from "./types";
import type { MessageKey } from "./en";

export type Overlay = Partial<Record<MessageKey, Msg>>;

export const businessEn: Overlay = {
  "tasks.stopped": "This task was stopped.",
  "tasks.appreciate": "Give kudos",
  "tasks.appreciateInstead": "Give kudos instead?",
  "tasks.appreciateLead":
    "You're a participant on “{title}”. Giving kudos removes you from the participants.",
  "swipe.alreadyAppreciated": "Kudos already given ♥",
  "swipe.appreciateFailed": "Couldn't save that kudos — try again.",
  "swipe.appreciateAria": "Give kudos for this task",
  "tabs.flows": "Budgets",
  "status.questRef": "Task #{id}",
  "status.event.questInitiated": "Proposed a task",
  "status.event.questCompleted": "Completed a task",
  "status.event.appreciation": "Kudos",
};

export const businessIt: Overlay = {
  "tasks.stopped": "Questa attività è stata fermata.",
  "tasks.appreciate": "Dai un riconoscimento",
  "tasks.appreciateInstead": "Preferisci dare un riconoscimento?",
  "tasks.appreciateLead":
    "Partecipi a “{title}”. Dando un riconoscimento verrai rimosso dai partecipanti.",
  "swipe.alreadyAppreciated": "Riconoscimento già dato ♥",
  "swipe.appreciateFailed": "Impossibile salvare il riconoscimento — riprova.",
  "swipe.appreciateAria": "Dai un riconoscimento a questa attività",
  "tabs.flows": "Budget",
  "status.event.appreciation": "Riconoscimento",
};

export const businessEs: Overlay = {
  "tasks.stopped": "Esta tarea se detuvo.",
  "tasks.appreciate": "Dar reconocimiento",
  "tasks.appreciateInstead": "¿Dar reconocimiento en su lugar?",
  "tasks.appreciateLead":
    "Participas en “{title}”. Al dar reconocimiento dejarás de ser participante.",
  "swipe.alreadyAppreciated": "Reconocimiento ya dado ♥",
  "swipe.appreciateFailed":
    "No se pudo guardar el reconocimiento — inténtalo de nuevo.",
  "swipe.appreciateAria": "Dar reconocimiento a esta tarea",
  "tabs.flows": "Presupuestos",
  "status.event.appreciation": "Reconocimiento",
};

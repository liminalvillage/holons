// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Business-edition overrides. The community catalogs (en/it/es) stay the
// source of truth; the org edition layers these partial overrides on top
// (`makeTranslator(lang, edition)`), so a missing key simply falls through
// to the community string. Vocabulary follows @holons/core/vocabulary's
// business pack: quest→task, holon→organization, flows→budgets,
// appreciation→kudos, hologram→linked item.

import type { Msg } from "./types";
import type { MessageKey } from "./en";

export type Overlay = Partial<Record<MessageKey, Msg>>;

export const businessEn: Overlay = {
  "tasks.stopped": "This task was stopped.",
  "tasks.linkForeign":
    "This card belongs to another team — link it where it lives.",
  "tasks.appreciate": "Give kudos",
  "tasks.appreciateInstead": "Give kudos instead?",
  "tasks.appreciateLead":
    "You're a participant on “{title}”. Giving kudos removes you from the participants.",
  "swipe.alreadyAppreciated": "Kudos already given ♥",
  "swipe.appreciateFailed": "Couldn't save that kudos — try again.",
  "swipe.appreciateAria": "Give kudos for this task",
  "tabs.flows": "Budgets",
  "settings.holon": "Organization",
  "settings.holonPlaceholder": "organization id",
  "settings.flowsTab": "Budgets board",
  "settings.flowsTabSub": "Where budget comes from, goes, and is shared out.",
  "settings.flowsTabAria": "Show the Budgets board",
  "settings.collectiveSub":
    "The collective whose balance this organization reports.",
  "settings.languageSub": "— Auto follows the organization's language",
  "flows.hub": "Organization",
  "detail.appreciatedLabel": "Kudos given",
  "status.questRef": "Task #{id}",
  "status.event.questInitiated": "Proposed a task",
  "status.event.questCompleted": "Completed a task",
  "status.event.appreciation": "Kudos",
  "home.tool7": "Expenses and budgets",
};

export const businessIt: Overlay = {
  "tasks.stopped": "Questa attività è stata fermata.",
  "tasks.linkForeign":
    "Questa scheda appartiene a un altro team — collegala dove vive.",
  "tasks.appreciate": "Dai un riconoscimento",
  "tasks.appreciateInstead": "Preferisci dare un riconoscimento?",
  "tasks.appreciateLead":
    "Partecipi a “{title}”. Dando un riconoscimento verrai rimosso dai partecipanti.",
  "swipe.alreadyAppreciated": "Riconoscimento già dato ♥",
  "swipe.appreciateFailed": "Impossibile salvare il riconoscimento — riprova.",
  "swipe.appreciateAria": "Dai un riconoscimento a questa attività",
  "tabs.flows": "Budget",
  "settings.holon": "Organizzazione",
  "settings.holonPlaceholder": "id dell'organizzazione",
  "settings.flowsTab": "Pannello Budget",
  "settings.flowsTabSub":
    "Da dove arriva il budget, dove va e come si ripartisce.",
  "settings.flowsTabAria": "Mostra il pannello Budget",
  "settings.collectiveSub":
    "Il collettivo di cui questa organizzazione riporta il saldo.",
  "settings.languageSub": "— Auto segue la lingua dell'organizzazione",
  "flows.hub": "Organizzazione",
  "detail.appreciatedLabel": "Riconoscimento dato",
  "status.event.appreciation": "Riconoscimento",
  "home.tool7": "Spese e budget",
};

export const businessEs: Overlay = {
  "tasks.stopped": "Esta tarea se detuvo.",
  "tasks.linkForeign":
    "Esta tarjeta pertenece a otro equipo — enlázala donde vive.",
  "tasks.appreciate": "Dar reconocimiento",
  "tasks.appreciateInstead": "¿Dar reconocimiento en su lugar?",
  "tasks.appreciateLead":
    "Participas en “{title}”. Al dar reconocimiento dejarás de ser participante.",
  "swipe.alreadyAppreciated": "Reconocimiento ya dado ♥",
  "swipe.appreciateFailed":
    "No se pudo guardar el reconocimiento — inténtalo de nuevo.",
  "swipe.appreciateAria": "Dar reconocimiento a esta tarea",
  "tabs.flows": "Presupuestos",
  "settings.holon": "Organización",
  "settings.holonPlaceholder": "id de la organización",
  "settings.flowsTab": "Panel de Presupuestos",
  "settings.flowsTabSub":
    "De dónde viene el presupuesto, adónde va y cómo se reparte.",
  "settings.flowsTabAria": "Mostrar el panel de Presupuestos",
  "settings.collectiveSub":
    "El colectivo cuyo saldo reporta esta organización.",
  "settings.languageSub": "— Auto sigue el idioma de la organización",
  "flows.hub": "Organización",
  "detail.appreciatedLabel": "Reconocimiento dado",
  "status.event.appreciation": "Reconocimiento",
  "home.tool7": "Gastos y presupuestos",
};

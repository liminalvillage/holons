// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

// A small form with every rule the tests exercise (not exported from the domain).
import type { FormDefinition } from './index.js';

export const FORM: FormDefinition = {
  id: 'pilot',
  revision: 3,
  metadata: {
    title: 'Join the pilot',
    adminNotification: { enabled: true, adminIds: ['235114395'], chatIds: ['-100777'] },
  },
  sections: [
    { id: 'section_you', type: 'section', title: 'You' },
    { id: 'name', type: 'text', label: 'Name', required: true },
    { id: 'email', type: 'text', inputType: 'email', label: 'Email', required: true, validation: { pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$', errorMessage: 'Enter an email address.' } },
    { id: 'section_org', type: 'section', title: 'Organization' },
    {
      id: 'org_type',
      type: 'single_select',
      label: 'Kind',
      required: true,
      options: [
        { value: 'company', label: 'Company' },
        { value: 'forming', label: 'Still forming' },
      ],
    },
    { id: 'members', type: 'text', inputType: 'number', label: 'People', required: true, validation: { pattern: '^\\d{1,6}$', min: 1, errorMessage: 'At least 1.' } },
    { id: 'teams', type: 'text', inputType: 'number', label: 'Teams', showIf: { field: 'org_type', notIn: ['forming'] } },
    {
      id: 'challenges',
      type: 'multi_select',
      label: 'Slows them down',
      required: true,
      allowOther: true,
      options: [
        { value: 'tools', label: 'Too many tools' },
        { value: 'decisions', label: 'Slow decisions' },
      ],
    },
    { id: 'partners', type: 'text', label: 'Partners' },
    { id: 'partner_names', type: 'textarea', label: 'Who', showIf: { field: 'partners', gte: 1 } },
    { id: 'consent', type: 'single_select', label: 'Consent', required: true, options: [{ value: 'yes', label: 'Yes' }] },
  ],
};

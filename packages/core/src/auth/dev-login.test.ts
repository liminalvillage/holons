// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { parseDevTelegramUser } from './dev-login.js';

describe('parseDevTelegramUser', () => {
  it('is null when unset or incomplete', () => {
    expect(parseDevTelegramUser(undefined)).toBeNull();
    expect(parseDevTelegramUser('')).toBeNull();
    expect(parseDevTelegramUser('123')).toBeNull();
    expect(parseDevTelegramUser('abc:Ada')).toBeNull();
  });

  it('reads id and first name, optional last name and username', () => {
    expect(parseDevTelegramUser('123:Ada')).toEqual({ id: '123', first_name: 'Ada' });
    expect(parseDevTelegramUser(' 123 : Ada : Lovelace : @ada ')).toEqual({
      id: '123',
      first_name: 'Ada',
      last_name: 'Lovelace',
      username: 'ada',
    });
    expect(parseDevTelegramUser('123:Ada::ada')).toEqual({ id: '123', first_name: 'Ada', username: 'ada' });
  });
});

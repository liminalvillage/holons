// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// A holon's website, in Telegram: the same `settings.site` the kiosk and the
// web settings edit (@holons/core/site).
//
//   /website                      in a group: the site's state; for the
//                                 chat's admins, Publish / Stop publishing
//   /website address <url>        the website's address (once published)
//   /website chat <link|off>      the group chat people are sent to
//   /website meeting <name|off>   the meeting place it shows itself at
//
// Publishing sets `settings.site.url` to the page the deploy at SITE_ORIGIN
// (default https://hubs.network) serves at /s/<holon>. `settings.site` is a
// guarded field: the bot writes it with its own key, which counts only where
// it is an ambassador (`may(…, 'settings.guarded')`), and only for a chat
// admin who asked.

import { Markup } from 'telegraf';
import {
  hostedSiteUrl,
  normalizeSiteSettings,
  saveSiteSettings,
  siteEmbed,
  siteOrigin,
} from '@holons/core/site';
import { readHolonSettings } from '@holons/core/settings';
import { may, writeAcceptance } from '@holons/core/holosphere';
import { createNameResolver } from '@holons/core/identity';
import { isAdmin as isChatAdmin } from './utilities.js';
import { isTelegramGroup } from './JoinRequests.js';
import { translated } from './federationLinks.js';

const SITE_ACTION = { publish: 'sitepub', unpublish: 'siteunpub' };

/** Each sub-command's `settings.site` field, and what to say when core refuses its value. */
const FIELDS = {
  address: {
    field: 'url',
    key: 'siteUrlRule',
    rule: 'The address must be an http or https URL, like https://example.org',
  },
  chat: {
    field: 'chat',
    key: 'siteChatRule',
    rule: "Use a group's invite link, like https://t.me/+AbCd…, or a public chat address.",
  },
  meeting: {
    field: 'meeting',
    key: 'siteMeetingRule',
    rule: 'A meeting place has 3 to 64 lowercase letters, digits and dashes.',
  },
};

const esc = s =>
  String(s ?? '').replace(
    /[&<>]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]
  );

/** The words after `/website`, as `{ verb, value }`. */
export function parseWebsiteArgs(text) {
  const rest = String(text ?? '')
    .replace(/^\/website(@\w+)?/i, '')
    .trim();
  if (!rest) return { verb: '', value: '' };
  const [verb, ...more] = rest.split(/\s+/);
  const value = more.join(' ').trim();
  return {
    verb: verb.toLowerCase(),
    value: ['off', 'none', '-'].includes(value.toLowerCase()) ? '' : value,
  };
}

export default class Website {
  constructor(bot, db, settings = null, options = {}) {
    this.bot = bot;
    this.db = db;
    this.settings = settings;
    this.isAdmin = options.isAdmin ?? isChatAdmin;
    this.origin = siteOrigin({
      SITE_ORIGIN: options.origin ?? process.env.SITE_ORIGIN,
    });

    if (bot) {
      bot.command('website', ctx => this.command(ctx));
      bot.action(new RegExp(`^${SITE_ACTION.publish}$`), ctx =>
        this.toggle(ctx, true)
      );
      bot.action(new RegExp(`^${SITE_ACTION.unpublish}$`), ctx =>
        this.toggle(ctx, false)
      );
    }
  }

  async language(holon) {
    try {
      return (await this.settings?.getLanguage?.(holon)) || 'en';
    } catch {
      return 'en';
    }
  }

  t(language, key, fallback, vars = {}) {
    return translated(language, key, fallback, {
      ...vars,
      interpolation: { escapeValue: false },
    });
  }

  /** Whether the bot's word counts for this holon's site. */
  async canWrite(holon) {
    try {
      return may(await writeAcceptance(this.db, holon), 'settings.guarded');
    } catch {
      return false;
    }
  }

  async site(holon) {
    return normalizeSiteSettings(await readHolonSettings(this.db, holon));
  }

  hosted(holon) {
    return siteEmbed(hostedSiteUrl(this.origin, holon));
  }

  /** The message that says where the site stands, in HTML (`site` when already read). */
  async describe(holon, language, site) {
    site ??= await this.site(holon);
    const lines = [`🌐 <b>${this.t(language, 'siteTitle', 'Website')}</b>`];
    if (site.url) {
      lines.push(
        this.t(
          language,
          'sitePublished',
          'Published: anyone can see this group’s events, needs and offers at {{url}}',
          { url: esc(site.url) }
        )
      );
      lines.push(
        this.t(
          language,
          'siteEmbed',
          'To show it on another website, paste: {{snippet}}',
          {
            snippet: `<pre>${esc(this.hosted(holon).snippet)}</pre>`,
          }
        )
      );
    } else {
      lines.push(
        this.t(
          language,
          'siteUnpublished',
          'Not published. Publishing gives this group a public page with its events, needs and offers.'
        )
      );
    }
    lines.push(
      this.t(language, 'siteChat', 'Group chat: {{chat}}', {
        chat: site.chat ? esc(site.chat) : this.t(language, 'siteNone', 'none'),
      })
    );
    lines.push(
      this.t(language, 'siteMeeting', 'Meeting place: {{meeting}}', {
        meeting: site.meeting
          ? esc(site.meeting)
          : this.t(language, 'siteNone', 'none'),
      })
    );
    if (site.agent) {
      const names = await createNameResolver(this.db, {})
        .resolve([site.agent])
        .catch(() => null);
      const name = names?.get?.(site.agent) || site.agent.slice(0, 8);
      lines.push(
        this.t(
          language,
          'siteAgent',
          'Messages from other websites: answered by {{name}}.',
          {
            name: esc(name),
          }
        )
      );
    }
    lines.push(
      this.t(
        language,
        'siteHelp',
        'Admins: /website address &lt;url&gt;, /website chat &lt;link|off&gt;, /website meeting &lt;name|off&gt;'
      )
    );
    return { text: lines.join('\n\n'), site };
  }

  buttons(site, language) {
    return Markup.inlineKeyboard([
      site.url
        ? Markup.button.callback(
            this.t(language, 'siteUnpublishButton', 'Stop publishing'),
            SITE_ACTION.unpublish
          )
        : Markup.button.callback(
            this.t(language, 'sitePublishButton', 'Publish the site'),
            SITE_ACTION.publish
          ),
    ]);
  }

  async command(ctx) {
    const holon = String(ctx.chat?.id ?? '');
    const language = await this.language(holon);
    if (!isTelegramGroup(holon)) {
      await ctx.reply(
        this.t(
          language,
          'siteGroupOnly',
          'Use /website in the group whose website it is.'
        )
      );
      return;
    }
    const { verb, value } = parseWebsiteArgs(ctx.message?.text);
    if (!verb) {
      const [{ text, site }, admin] = await Promise.all([
        this.describe(holon, language),
        this.isAdmin(ctx),
      ]);
      await ctx.replyWithHTML(text, {
        disable_web_page_preview: true,
        ...(admin && (await this.canWrite(holon))
          ? this.buttons(site, language)
          : {}),
      });
      return;
    }
    const patch = await this.patchOf(verb, value, language, ctx);
    if (!patch) return;
    await this.save(ctx, holon, language, patch);
  }

  /** The change a sub-command asks for, or null after saying why not. */
  async patchOf(verb, value, language, ctx) {
    const spec = FIELDS[verb];
    if (!spec) {
      await ctx.reply(
        this.t(
          language,
          'siteUnknown',
          'Try /website, /website address <url>, /website chat <link|off> or /website meeting <name|off>.'
        )
      );
      return null;
    }
    // Core's rule, not a copy: a value it would drop is refused here, in words.
    // The address is cleared with Stop publishing, never with "off".
    const kept = normalizeSiteSettings({ site: { [spec.field]: value } });
    if ((value || verb === 'address') && !kept[spec.field]) {
      await ctx.reply(this.t(language, spec.key, spec.rule));
      return null;
    }
    return { [spec.field]: value };
  }

  /** Write a change for a chat admin: the saved site, or null (after saying why) when it cannot. */
  async save(ctx, holon, language, patch, answer = m => ctx.reply(m)) {
    if (!(await this.isAdmin(ctx))) {
      await answer(
        this.t(
          language,
          'siteAdminsOnly',
          'Only admins of this group can change its website.'
        )
      );
      return null;
    }
    if (!(await this.canWrite(holon))) {
      await answer(
        this.t(
          language,
          'siteCannotSpeak',
          'The bot cannot speak for this group’s website. Change it from the group’s settings on the web.'
        )
      );
      return null;
    }
    let site;
    try {
      site = await saveSiteSettings(
        this.db,
        holon,
        patch,
        await readHolonSettings(this.db, holon)
      );
    } catch (e) {
      console.warn(`[website] ${holon}: could not save:`, e?.message);
      await answer(this.t(language, 'siteFailed', "Couldn't save. Try again."));
      return null;
    }
    await answer(this.t(language, 'siteSaved', 'Saved.'));
    return site;
  }

  /** Publish / Stop publishing, pressed under the /website message. */
  async toggle(ctx, publish) {
    const holon = String(ctx.chat?.id ?? '');
    const language = await this.language(holon);
    const site = await this.save(
      ctx,
      holon,
      language,
      { url: publish ? this.hosted(holon).page : '' },
      m => ctx.answerCbQuery(m)
    );
    if (!site) return;
    const { text } = await this.describe(holon, language, site);
    await ctx
      .editMessageText(text, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...this.buttons(site, language),
      })
      .catch(() => {});
  }
}

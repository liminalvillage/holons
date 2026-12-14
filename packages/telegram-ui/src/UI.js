/**
 * @fileoverview User Interface components for HolonsBot.
 * @module src/UI
 */
import puppeteer from 'puppeteer';
import i18next from 'i18next';
import * as utils from './utilities.js';
import { fileLink } from './FileBots.js';
import fs from 'fs';
import { Markup } from 'telegraf';
import {
  getDisplayName,
  getHolonName,
  createPaddedCaption,
  getQuestHolon,
} from './utilities.js';
import QRCode from 'qrcode';
import { agendaEntries, hostsOf, taskWallPlacement } from '@holons/core/tasks';
import { boardWhen } from '@holons/core/sandbox';
import { normalizeOffer, remainingSupply } from '@holons/core/offers';
import { miniAppButton } from './MiniApps.js';
import {
  avatar,
  boardElement,
  cardPage,
  chip,
  html,
  icon,
  imageText,
  leadIcon,
  PALETTES,
  personChip,
  questCardElement,
  QUEST_CARD_SELECTOR,
  tick,
} from '@holons/chat-ui/images';

/** How far ahead /eventboard looks — a lunation and change. */
const AGENDA_DAYS = 60;

const DASHBOARD_ADDRESS =
  process.env.DASHBOARD_ADDRESS || 'https://dashboard.holons.io';

let browser = null;
// The word-cloud page and its vendored d3 libs live next to the bot, so the
// render never depends on a CDN (rawgit went away and left blank clouds).
const CLOUD_PAGE_URL = new URL('../html/cloud.html', import.meta.url).href;
let browserAvailable = false;

/** A number cell coloured by sign (the image kit's table). */
function signedCell(value, extra = '') {
  const n = Number(value) || 0;
  const tone = n > 0 ? 'pos' : n < 0 ? 'neg' : 'zero';
  return `<td class="${tone}${extra ? ' ' + extra : ''}">${n.toFixed(2)}</td>`;
}

// Page pool: pages are partitioned by viewport class so each stays warm for
// similar work. One page per class (max=1) bounds memory and serializes
// concurrent screenshot calls of the same class — no two callers ever drive
// the same page at the same time. Different classes run in parallel.
const pagePools = new Map(); // class -> { page, busy, queue: [resolve...] }

function getPool(klass) {
  let pool = pagePools.get(klass);
  if (!pool) {
    pool = { page: null, busy: false, queue: [] };
    pagePools.set(klass, pool);
  }
  return pool;
}

async function acquirePage(klass) {
  const pool = getPool(klass);
  if (pool.busy) {
    // Same-class request in flight — queue and wait.
    return new Promise(resolve => pool.queue.push(resolve));
  }
  pool.busy = true;
  if (pool.page && !pool.page.isClosed()) {
    return pool.page;
  }
  pool.page = await browser.newPage();
  return pool.page;
}

function releasePage(klass, { discard = false } = {}) {
  const pool = pagePools.get(klass);
  if (!pool) return;
  if (discard && pool.page) {
    const dead = pool.page;
    pool.page = null;
    dead.close().catch(() => {});
  }
  if (pool.queue.length > 0) {
    const next = pool.queue.shift();
    // Pool stays busy — handing off ownership to the next waiter.
    Promise.resolve().then(async () => {
      if (!pool.page || pool.page.isClosed()) {
        try {
          pool.page = await browser.newPage();
        } catch (e) {
          pool.busy = false;
          // Reject by resolving with null so caller can fail soft.
          next(null);
          return;
        }
      }
      next(pool.page);
    });
  } else {
    pool.busy = false;
  }
}

async function closePagePool() {
  for (const pool of pagePools.values()) {
    if (pool.page) {
      try {
        await pool.page.close();
      } catch {}
    }
    pool.page = null;
    pool.queue = [];
    pool.busy = false;
  }
  pagePools.clear();
}

function viewportClassFor(onElement) {
  if (onElement.includes('quest-card')) return 'quest-card';
  if (
    onElement.includes('table-container') ||
    onElement.includes('quest-list') ||
    onElement.includes('status-table') ||
    onElement === 'table' ||
    onElement.includes('modern-table') ||
    onElement.includes('chart-container')
  ) {
    return 'table';
  }
  return 'default';
}

/**
 * User Interface class for generating visual outputs and display commands.
 *
 * @class UI
 * @description Handles all visual output generation including leaderboards, dashboards,
 * quest images, QR codes, and various board displays. Uses Puppeteer for HTML-to-image
 * rendering when available.
 *
 * @property {Telegraf} bot - The Telegraf bot instance
 * @property {DB} db - Database instance
 * @property {Settings} settings - Settings module instance
 * @property {Expenses|null} expensesInstance - Expenses module reference
 * @property {Map<string, {name: string, timestamp: number}>} holonNameCache - Cache for holon names
 * @property {number} holonNameCacheExpiry - Cache TTL in milliseconds
 *
 * @example
 * const ui = new UI(bot, db, settings);
 * ui.expensesInstance = expensesModule;
 * // UI commands are now available: /leaderboard, /dashboard, etc.
 */
class UI {
  /**
   * Creates a new UI instance and registers display commands.
   * @constructor
   * @param {Telegraf} bot - The Telegraf bot instance
   * @param {DB} db - The database instance
   * @param {Settings} settings - The settings module instance
   */
  constructor(bot, db, settings) {
    this.bot = bot;
    this.db = db;
    this.settings = settings;
    this.expensesInstance = null;

    this.holonNameCache = new Map();
    this.holonNameCacheExpiry = 10 * 60 * 1000;
    this.cacheCleanupInterval = setInterval(
      () => this.cleanupHolonNameCache(),
      5 * 60 * 1000
    );
    //=========== UI COMMANDS ===============

    //Set up a command to display the appreciation score for each user
    this.bot.command(
      [
        'leaderboard',
        'appreciation',
        'credits',
        'scores',
        'score',
        'points',
        'rank',
        'status',
      ],
      async ctx => this.leaderboard(ctx)
    );
    this.bot.command(
      [
        'fiorini',
        'apprezzamento',
        'crediti',
        'punti',
        'punteggio',
        'punteggi',
        'classifica',
        'stato',
      ],
      async ctx => this.leaderboard(ctx)
    );

    // Set up a command to display the quests
    this.bot.command(['tasks', 'todos'], ctx => this.questboard(ctx));
    this.bot.command(['compiti', 'missioni'], ctx => this.questboard(ctx));

    // Set up a command to display the requests
    this.bot.command(['requests', 'wishes'], ctx => this.requestsboard(ctx));
    this.bot.command('offers', ctx => this.offersboard(ctx));

    this.bot.command(['richieste', 'sogni', 'bisogni'], ctx =>
      this.requestsboard(ctx)
    );
    this.bot.command('offerte', ctx => this.offersboard(ctx));

    this.bot.command(['bulletin', 'billboard', 'board'], ctx =>
      this.bulletinboard(ctx)
    );
    this.bot.command(['bacheca', 'lavagna'], ctx => this.bulletinboard(ctx));

    // Event board command
    this.bot.command(['eventboard', 'calendario'], ctx => this.eventboard(ctx));

    this.bot.command('values', ctx => this.valuescloud(ctx));
    this.bot.command('needs', ctx => this.needscloud(ctx));
    this.bot.command('cloud', ctx => this.valuescloud(ctx));

    this.bot.command('dashboard', async ctx => {
      const holonId = ctx.message.chat.id;
      const userId = ctx.from?.id;
      const language = await this.settings.getLanguage(holonId);

      // Get public key from keyManager if available
      let dashboardHolonId = holonId;
      const keyManager = this.db.keyManager;
      if (keyManager) {
        try {
          dashboardHolonId = await keyManager.getPublicKey(holonId);
        } catch (err) {
          console.warn('Failed to get public key for dashboard:', err.message);
        }
      }

      const dashboardUrl = `${DASHBOARD_ADDRESS}/${dashboardHolonId}/?user=${userId}`;

      try {
        // Generate QR code
        const qrCodePath = `./temp/qr_dashboard_${holonId}.png`;

        // Ensure temp directory exists
        if (!fs.existsSync('./temp')) {
          fs.mkdirSync('./temp', { recursive: true });
        }

        // Generate QR code as PNG
        await QRCode.toFile(qrCodePath, dashboardUrl, {
          width: 300,
          margin: 2,
          color: {
            dark: '#000000',
            light: '#FFFFFF',
          },
        });

        // Send QR code image with caption and button
        await ctx.replyWithPhoto(
          { source: fs.createReadStream(qrCodePath) },
          {
            caption: createPaddedCaption(''),
            reply_markup: Markup.inlineKeyboard([
              Markup.button.url(
                i18next.t('Open Dashboard', { lng: language }),
                dashboardUrl
              ),
            ]).reply_markup,
          }
        );

        // Clean up the temporary QR code file
        fs.unlinkSync(qrCodePath);
      } catch (error) {
        console.error('Error generating QR code:', error);
        // Fallback to original behavior if QR generation fails
        ctx.reply(
          'Holonic Dashboard',
          Markup.inlineKeyboard([
            Markup.button.url(
              i18next.t('Open Dashboard', { lng: language }),
              dashboardUrl
            ),
          ])
        );
      }
    });
  }

  // Get optimized Puppeteer launch options for emoji support
  getPuppeteerLaunchOptions() {
    return {
      headless: 'new',
      // Tall quest boards (1400x3000+) legitimately need >8s to lay out and
      // rasterize on low-RAM hosts, so an aggressive fast-fail kills healthy
      // renders mid-capture. Genuinely stuck commands still hit the recovery
      // path (discard page, relaunch browser), just slower.
      protocolTimeout: 30000,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run',
        // '--disable-images', // Disabled: breaks emoji rendering
        // Emoji and font rendering support
        '--font-render-hinting=none',
        '--disable-font-subpixel-positioning',
        // Enable emoji fonts
        '--enable-features=FontAccess',
        '--disable-web-security', // Allow access to system fonts
        '--allow-running-insecure-content',
        // Force enable color emoji
        '--force-color-profile=srgb',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    };
  }

  async init() {
    // Initialize browser on startup (skip if DISABLE_PUPPETEER is set)
    if (process.env.DISABLE_PUPPETEER === 'true') {
      browserAvailable = false;
      console.log('Puppeteer disabled via env — text-only mode');
      return;
    }
    try {
      if (!browser || !browser.connected) {
        console.log('Initializing Puppeteer browser...');
        browser = await puppeteer.launch(this.getPuppeteerLaunchOptions());
        browserAvailable = true;
        console.log('Browser initialized successfully');
      }
    } catch (error) {
      browserAvailable = false;
      console.warn(
        '⚠️  Browser initialization failed - running in text-only mode'
      );
      console.warn('   Image generation features will be disabled.');
      console.warn('   Reason:', error.message);
    }
  }

  isBrowserAvailable() {
    return browserAvailable && browser && browser.connected;
  }

  setExpensesInstance(expensesInstance) {
    this.expensesInstance = expensesInstance;
  }

  async closeBrowser() {
    await closePagePool();
    if (browser) {
      try {
        console.log('Closing Puppeteer browser...');
        await browser.close();
        browser = null;
        console.log('Browser closed successfully');
      } catch (error) {
        console.error('Error closing browser:', error);
      }
    }
  }

  async leaderboard(ctx) {
    const holonId = ctx.message.chat.id;
    const users = await this.db.holosphere.getAll(holonId.toString(), 'users');
    const language = await this.settings.getLanguage(holonId);

    // Assuming Expenses class instance is available via this.bot.expenses
    // If not, this needs to be instantiated or passed to UI class constructor
    const expensesInstance = this.expensesInstance;
    if (!expensesInstance) {
      console.error(
        'Expenses instance not available in UI.js for leaderboard calculation.'
      );
      ctx.reply(
        'Error calculating leaderboard: Expenses module not accessible.'
      );
      return;
    }

    // Calculate user scores using the Settings class method
    this.getRankTable(users, holonId, expensesInstance)
      .then(path => {
        if (path) {
          ctx
            .replyWithPhoto(
              { source: fs.createReadStream(path) },
              {
                caption: createPaddedCaption(''),
                ...Markup.inlineKeyboard([
                  miniAppButton(ctx, 'status', holonId, language) ??
                    Markup.button.url(
                      i18next.t('Open Dashboard', { lng: language }),
                      `${DASHBOARD_ADDRESS}/${holonId}/status`
                    ),
                ]),
              }
            )
            .catch(err =>
              console.error('Error sending leaderboard photo:', err)
            );
        } else {
          ctx.reply(
            i18next.t('leaderboardgenerror', { lng: language }) ||
              'Could not generate leaderboard image.'
          );
        }
      })
      .catch(err => {
        console.error('Error in getRankTable promise chain:', err);
        ctx.reply(
          i18next.t('leaderboarderror', { lng: language }) ||
            'An error occurred while generating the leaderboard.'
        );
      });
    return;
  }

  async getRankTable(users, holonId, expensesInstance) {
    const { t, kicker } = await this.imageContext(holonId);

    // Get currencies from settings
    const settings = await this.settings.getSettings(holonId);
    const currencies = settings.currencies || [];

    // Scores + normalized shares come from the one shared core pipeline
    // (calculateUserScores → computeHolonUserScores). `percentage` is already
    // strictly positive, monotonic and sums to 100% — identical to the web
    // leaderboard and the flow/splitter distribution. No re-normalizing here.
    const sortedUsers = await this.settings.calculateUserScores(
      users,
      holonId,
      expensesInstance
    );
    const topShare = Math.max(1e-9, ...sortedUsers.map(u => u.percentage ?? 0));

    const rows = [];
    for (let i = 0; i < sortedUsers.length; i++) {
      const user = sortedUsers[i];

      // Get currency balances for this user
      const currencyBalances = [];
      if (currencies.length > 0 && expensesInstance) {
        for (const currency of currencies) {
          try {
            const balance = await expensesInstance.getUserCurrencyBalance(
              holonId,
              user.id,
              currency
            );
            currencyBalances.push(balance);
          } catch (e) {
            console.error(
              `Error getting balance for ${currency} for user ${user.id}:`,
              e
            );
            currencyBalances.push(0);
          }
        }
      }

      const name = getDisplayName(user);
      const share = user.percentage ?? 0;
      const rank = i < 3 ? `hx-rank r${i + 1}` : 'hx-rank';
      rows.push(`<tr${i < 3 ? ' class="top"' : ''}>
        <td class="c"><span class="${rank}">${i + 1}</span></td>
        <td class="l"><span class="who">${avatar(name)}<span>${html(name)}${user.username ? `<small>@${html(user.username)}</small>` : ''}</span></span></td>
        <td>${user.aggregates?.initiated ?? (user.initiated?.length || 0)}</td>
        <td>${user.aggregates?.completed ?? (user.completed?.length || 0)}</td>
        <td>${user.aggregates?.sent ?? (user.sent || 0)}</td>
        <td>${user.aggregates?.received ?? (user.received || 0)}</td>
        ${currencyBalances.map(signedCell).join('')}
        <td class="em">${user.score.toFixed(1)}</td>
        <td>${share.toFixed(1)}%<span class="hx-bar"><i style="width:${Math.round((share / topShare) * 100)}%"></i></span></td>
      </tr>`);
    }

    const table = `<div class="hx-tablewrap"><table class="hx-table">
      <thead><tr>
        <th class="c">#</th>
        <th class="l">${html(t('person'))}</th>
        <th>${html(t('initiated'))}</th>
        <th>${html(t('completed'))}</th>
        <th>${html(t('thanks_sent'))}</th>
        <th>${html(t('thanks_received'))}</th>
        ${currencies.map(c => `<th>${html(String(c).toUpperCase())}</th>`).join('')}
        <th>${html(t('score'))}</th>
        <th>${html(t('share'))}</th>
      </tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table></div>`;

    const element = boardElement({
      rootClass: 'status-table-container',
      kicker,
      ico: 'trophy',
      title: t('leaderboard'),
      count: t('n_people', { n: sortedUsers.length }),
      tone: 'open',
      ...(rows.length ? { body: table } : { empty: '' }),
      width: 900 + currencies.length * 90,
    });

    const path = './images/rank' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.status-table-container'
    );
    return _ssResult !== null ? path : null;
  }

  async bulletinboard(ctx) {
    if (!this.db) return;

    try {
      const holonId = ctx.message.chat.id;
      const language = await this.settings.getLanguage(holonId);
      const isTopic = ctx.message.is_topic_message;
      const threadId = isTopic ? ctx.message.message_thread_id : null;

      const users = await this.db.holosphere.getAll(
        holonId.toString(),
        'users'
      );
      let quests = await this.db.holosphere.getAll(
        holonId.toString(),
        'quests'
      );

      // If in a topic, filter quests by message_thread_id
      if (isTopic && threadId) {
        quests = quests.filter(quest => quest.message_thread_id === threadId);
      }

      // Wait for the table image to be generated
      const path = await this.getBulletinTable(users, quests, holonId);

      if (!path) {
        ctx.reply(
          i18next.t('bulletinboardgenerror', { lng: language }) ||
            'Could not generate bulletin board image.'
        );
        return;
      }

      // Send the image
      await ctx.replyWithPhoto(
        { source: fs.createReadStream(path) },
        {
          caption: createPaddedCaption(''),
          ...Markup.inlineKeyboard([
            miniAppButton(ctx, 'offers', holonId, language) ??
              Markup.button.url(
                i18next.t('Open in Holons', { lng: language }),
                `${DASHBOARD_ADDRESS}/${holonId}/offers`
              ),
          ]),
        }
      );
    } catch (err) {
      console.error('Error in bulletinboard:', err);
      const language = await this.settings
        .getLanguage(ctx.message.chat.id)
        .catch(() => 'en');
      ctx.reply(
        i18next.t('bulletinboardgenerror', { lng: language }) ||
          'Could not generate bulletin board image.'
      );
    }
  }

  async valuescloud(ctx) {
    const holonId = ctx.message.chat.id;
    let values = [];
    const language = await this.settings.getLanguage(holonId);

    const entities = ctx.message.entities;
    let mentions = entities.filter(
      entity => entity.type === 'mention' || entity.type === 'text_mention'
    );
    mentions = mentions.map(entity =>
      ctx.message.text.substring(
        entity.offset + 1,
        entity.offset + entity.length
      )
    );

    let users = await this.db.holosphere.getAll(holonId.toString(), 'users');
    //only select the mentioned users

    if (mentions.length > 0)
      users = users.filter(user => mentions.includes(user.username));

    for (let i = 0; i < users.length; i++) {
      values = values.concat(users[i].values || []);
    }

    if (!this.isBrowserAvailable()) {
      await ctx.reply(
        i18next.t(
          'Image generation is not available. Please try the dashboard.',
          { lng: language }
        )
      );
      return;
    }

    let page = null;
    try {
      page = await browser.newPage();
      const path = './images/valuecloud' + utils.getholonId(ctx) + '.png';
      await page.goto(CLOUD_PAGE_URL, { waitUntil: 'load' });
      await page.addScriptTag({
        content: `
            const words = ${JSON.stringify(values)};
            window.myWordCloud.update(getWords(words));
        `,
      });

      await page.waitForSelector(values.length ? 'svg text' : 'svg');

      // Screenshot the word cloud
      const svgElement = await page.$('svg');
      await svgElement.screenshot({
        path: path,
      });
      await ctx.replyWithPhoto(
        { source: fs.createReadStream(path) },
        {
          caption: createPaddedCaption(''),
          ...Markup.inlineKeyboard([
            Markup.button.url(
              i18next.t('Open Dashboard', { lng: language }),
              `${DASHBOARD_ADDRESS}/${holonId}/values/`
            ),
          ]),
        }
      );
    } catch (error) {
      console.error('Error generating values cloud:', error);
      await ctx.reply(
        i18next.t('Error generating values cloud. Please try again.', {
          lng: language,
        })
      );
    } finally {
      if (page) {
        try {
          await page.close();
        } catch (closeError) {
          console.error('Error closing page:', closeError);
        }
      }
    }
  }
  async needscloud(ctx) {
    let needs = [];
    const holonId = ctx.message.chat.id;
    const language = await this.settings.getLanguage(holonId);
    const entities = ctx.message.entities;
    let mentions = entities.filter(
      entity => entity.type === 'mention' || entity.type === 'text_mention'
    );
    mentions = mentions.map(entity =>
      ctx.message.text.substring(
        entity.offset + 1,
        entity.offset + entity.length
      )
    );

    let users = await this.db.holosphere.getAll(holonId.toString(), 'users');
    //only select the mentioned users

    if (mentions.length > 0)
      users = users.filter(user => mentions.includes(user.username));

    for (let i = 0; i < users.length; i++) {
      needs = needs.concat(users[i].needs || []);
    }

    if (!this.isBrowserAvailable()) {
      await ctx.reply(
        i18next.t(
          'Image generation is not available. Please try the dashboard.',
          { lng: language }
        )
      );
      return;
    }

    let page = null;
    try {
      page = await browser.newPage();
      const path = './images/needscloud' + utils.getholonId(ctx) + '.png';
      await page.goto(CLOUD_PAGE_URL, { waitUntil: 'load' });
      await page.addScriptTag({
        content: `
            const words = ${JSON.stringify(needs)};
            window.myWordCloud.update(getWords(words));
        `,
      });
      await page.waitForSelector(needs.length ? 'svg text' : 'svg');

      // Screenshot the word cloud
      const svgElement = await page.$('svg');
      await svgElement.screenshot({
        path: path,
      });
      await ctx.replyWithPhoto(
        { source: fs.createReadStream(path) },
        {
          caption: createPaddedCaption(''),
          ...Markup.inlineKeyboard([
            miniAppButton(ctx, 'offers', holonId, language) ??
              Markup.button.url(
                i18next.t('Open Dashboard', { lng: language }),
                `${DASHBOARD_ADDRESS}/${holonId}/needs/`
              ),
          ]),
        }
      );
    } catch (error) {
      console.error('Error generating needs cloud:', error);
      await ctx.reply(
        i18next.t('Error generating needs cloud. Please try again.', {
          lng: language,
        })
      );
    } finally {
      if (page) {
        try {
          await page.close();
        } catch (closeError) {
          console.error('Error closing page:', closeError);
        }
      }
    }
  }

  // Set up a command to display the quests
  async questboard(ctx) {
    if (!this.db) return;

    try {
      // Get a list of incomplete quests
      const holonId = ctx.message.chat.id;
      const language = await this.settings.getLanguage(holonId);
      const isTopic = ctx.message.is_topic_message;
      const threadId = isTopic ? ctx.message.message_thread_id : null;

      // holosphere.getAll resolves to Array<T>.
      let quests =
        (await this.db.holosphere.getAll(holonId.toString(), 'quests')) ?? [];

      // What the wall shows is core's rule (taskWallPlacement), the same the
      // kiosk, web and the WhatsApp/Signal boards use: open tasks plus events
      // still to come (today's until the day is over), a recurring series
      // once. Unresolved hologram pointers are kept — they render with the
      // cyan-glow style so they're visually distinct from local tasks.
      const timeZone =
        (await this.settings.getTimezone(holonId).catch(() => null)) ||
        undefined;
      const now = new Date();
      quests = quests.filter(
        quest =>
          quest.type === 'hologram' ||
          taskWallPlacement(quest, now, timeZone) !== null
      );

      // If in a topic, filter further by message_thread_id
      if (isTopic && threadId) {
        quests = quests.filter(quest => quest.message_thread_id === threadId);
      }

      // The tasks Mini App, when this bot has it registered (MiniApps.ts):
      // the board's one way in — and still offered on an empty board, where
      // the first task gets added.
      const openApp = miniAppButton(ctx, 'tasks', holonId, language);
      const appButton = openApp ? [openApp] : null;

      // Check if there are any quests to display
      if (!quests || quests.length === 0) {
        await ctx.reply(
          i18next.t('noquests', { lng: language }) || 'No tasks to display.',
          appButton ? Markup.inlineKeyboard([appButton]) : undefined
        );
        return;
      }

      // Create inline keyboard buttons
      const inline_keyboard_buttons = quests.map(quest => {
        const title =
          typeof quest.title === 'string'
            ? quest.title.substring(0, 50)
            : 'Untitled Quest';
        // Get the source holon: prefer _hologram.sourceHolon for resolved holograms, then quest.holon/chat, fallback to holonId
        const sourceHolon =
          quest._hologram?.sourceHolon || getQuestHolon(quest) || holonId;
        const cbData = 'view_original_quest_' + sourceHolon + '_' + quest.id;
        if (cbData.length > 64)
          return [
            Markup.button.callback(
              title,
              'view_original_quest_' +
                sourceHolon +
                '_' +
                String(quest.id).slice(
                  0,
                  64 - ('view_original_quest_' + sourceHolon + '_').length
                )
            ),
          ];
        return [Markup.button.callback(title, cbData)];
      });

      inline_keyboard_buttons.push(
        appButton ?? [
          Markup.button.url(
            i18next.t('Open Dashboard', { lng: language }),
            `${DASHBOARD_ADDRESS}/${holonId}/tasks`
          ),
        ]
      );

      // Try to generate the table image
      try {
        const path = await this.getQuestsTable(quests, holonId, ctx);

        if (path) {
          // Send the photo with buttons
          await ctx.replyWithPhoto(
            { source: fs.createReadStream(path) },
            {
              caption: createPaddedCaption(''),
              ...Markup.inlineKeyboard(inline_keyboard_buttons),
            }
          );
        } else {
          // Image generation failed, send just the buttons
          await ctx.reply(
            i18next.t('questboard', { lng: language }) || 'Task Board:',
            Markup.inlineKeyboard(inline_keyboard_buttons)
          );
        }
      } catch (imageError) {
        console.error('Error generating quest board image:', imageError);
        // Image generation failed, send just the buttons
        await ctx.reply(
          i18next.t('questboard', { lng: language }) || 'Task Board:',
          Markup.inlineKeyboard(inline_keyboard_buttons)
        );
      }
    } catch (err) {
      console.error('Error in questboard:', err);
      const language = await this.settings
        .getLanguage(ctx.message.chat.id)
        .catch(() => 'en');
      ctx.reply(
        i18next.t('questboardgenerror', { lng: language }) ||
          'Could not generate quest board image.'
      );
    }
  }

  async requestsboard(ctx) {
    if (!this.db) return;

    try {
      // Get a list of requests
      const holonId = ctx.message.chat.id;
      const language = await this.settings.getLanguage(holonId);
      const isTopic = ctx.message.is_topic_message;
      const threadId = isTopic ? ctx.message.message_thread_id : null;

      // Get requests from quests collection using holosphere.getAll with holograms
      const allQuests =
        (await this.db.holosphere.getAll(holonId.toString(), 'quests')) || [];
      let requests = allQuests.filter(quest => quest.type === 'request');

      // If in a topic, filter further by message_thread_id
      if (isTopic && threadId) {
        requests = requests.filter(
          quest => quest.message_thread_id === threadId
        );
      }

      // Wait for the table image to be generated
      const path = await this.getRequestsTable(requests, holonId);

      if (!path) {
        ctx.reply(
          i18next.t('requestsboardgenerror', { lng: language }) ||
            'Could not generate requests board image.'
        );
        return;
      }

      // Send the image
      await ctx.replyWithPhoto(
        { source: fs.createReadStream(path) },
        {
          caption: createPaddedCaption(''),
          ...Markup.inlineKeyboard([
            miniAppButton(ctx, 'offers', holonId, language) ??
              Markup.button.url(
                i18next.t('Open Dashboard', { lng: language }),
                `${DASHBOARD_ADDRESS}/${holonId}/offers`
              ),
          ]),
        }
      );
    } catch (err) {
      console.error('Error in requestsboard:', err);
      const language = await this.settings
        .getLanguage(ctx.message.chat.id)
        .catch(() => 'en');
      ctx.reply(
        i18next.t('requestsboardgenerror', { lng: language }) ||
          'Could not generate requests board image.'
      );
    }
  }

  async offersboard(ctx) {
    if (!this.db) return;

    try {
      // Get a list of offers
      const holonId = ctx.message.chat.id;
      const language = await this.settings.getLanguage(holonId);
      const isTopic = ctx.message.is_topic_message;
      const threadId = isTopic ? ctx.message.message_thread_id : null;

      // Get offers from quests collection using holosphere.getAll with holograms
      const allQuests =
        (await this.db.holosphere.getAll(holonId.toString(), 'quests')) || [];
      // Offers carry a lifecycle now (@holons/core/offers): only what is
      // still on the market, with what is left of it.
      let offers = allQuests
        .map(quest => normalizeOffer(quest))
        .filter(
          offer =>
            offer && (offer.status === 'open' || offer.status === 'reserved')
        )
        .map(offer => ({ ...offer, remaining: remainingSupply(offer) }));

      // If in a topic, filter further by message_thread_id
      if (isTopic && threadId) {
        offers = offers.filter(quest => quest.message_thread_id === threadId);
      }

      // Wait for the table image to be generated
      const path = await this.getOffersTable(offers, holonId);

      if (!path) {
        ctx.reply(
          i18next.t('offersboardgenerror', { lng: language }) ||
            'Could not generate offers board image.'
        );
        return;
      }

      // Send the image
      await ctx.replyWithPhoto(
        { source: fs.createReadStream(path) },
        {
          caption: createPaddedCaption(''),
          ...Markup.inlineKeyboard([
            miniAppButton(ctx, 'offers', holonId, language) ??
              Markup.button.url(
                i18next.t('Open Dashboard', { lng: language }),
                `${DASHBOARD_ADDRESS}/${holonId}/offers/`
              ),
          ]),
        }
      );
    } catch (err) {
      console.error('Error in offersboard:', err);
      const language = await this.settings
        .getLanguage(ctx.message.chat.id)
        .catch(() => 'en');
      ctx.reply(
        i18next.t('offersboardgenerror', { lng: language }) ||
          'Could not generate offers board image.'
      );
    }
  }

  // Fast quest image generation with aggressive optimizations
  async getQuestImage(quest, holonId, isHologram = false) {
    // PERFORMANCE OPTIMIZATION: Skip heavy operations for faster generation
    const useSimplifiedMode =
      process.env.QUEST_IMAGE_FAST_MODE === 'true' || false;

    if (useSimplifiedMode) {
      return this.getSimplifiedQuestImage(quest, holonId, isHologram);
    }

    // Cache frequently used data to avoid repeated database calls
    const cachedLanguage =
      this.languageCache?.get(holonId) ||
      (await this.settings.getLanguage(holonId));
    if (!this.languageCache) this.languageCache = new Map();
    this.languageCache.set(holonId, cachedLanguage);

    // Check if this is a hologram by examining the quest's origin
    const questHolonId = getQuestHolon(quest);
    if (
      !isHologram &&
      questHolonId &&
      questHolonId.toString() !== holonId.toString()
    ) {
      isHologram = true;
    }
    // Also check for meta information indicating it's from another chat
    if (!isHologram && quest._meta && quest._meta.origin_chat_name) {
      isHologram = true;
    }

    // Check if we have an image to determine layout
    let imageDataUrl = null;
    if (quest.picture) {
      try {
        // Telegram photo file_ids vary by DC/version (AgAC, AgAD, AAMC,
        // BAAL, ...). Treat anything that isn't already an http(s) or
        // data: URL as a file_id and resolve it via getFileLink — the
        // browser can't render a raw file_id in <img src>.
        if (
          /^https?:\/\//i.test(quest.picture) ||
          quest.picture.startsWith('data:')
        ) {
          imageDataUrl = quest.picture;
        } else {
          const fileUrl = await fileLink(this.bot.telegram, quest.picture);
          if (!fileUrl) throw new Error('no bot opens this file_id');
          const response = await fetch(fileUrl.href);
          const arrayBuffer = await response.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);
          const base64 = buffer.toString('base64');
          const mimeType = response.headers.get('content-type') || 'image/jpeg';
          imageDataUrl = `data:${mimeType};base64,${base64}`;
        }
      } catch (error) {
        console.log(
          'Failed to convert quest image:',
          error?.message || error,
          'picture prefix:',
          String(quest.picture).slice(0, 16)
        );
        imageDataUrl = null;
      }
    }

    // Dependencies (titles, looked up in the quest's own holon)
    let dependencyTitles = [];
    if (quest.dependencies && quest.dependencies.length > 0) {
      try {
        const depHolonId = getQuestHolon(quest);
        const deps = await Promise.all(
          quest.dependencies.map(async id => {
            const dep = await this.db.holosphere.get(depHolonId, 'quests', id);
            return dep?.title || '';
          })
        );
        dependencyTitles = deps.filter(d => d);
      } catch (error) {
        // Silently skip dependencies if there's an error
      }
    }

    // Get hologram source name with timeout
    let hologramSource = '';
    if (isHologram) {
      // First try meta information
      if (quest._meta && quest._meta.origin_chat_name) {
        hologramSource = quest._meta.origin_chat_name;
      }
      // Then try to get actual holon name with timeout using utility function
      else {
        const holonSrcId = getQuestHolon(quest);
        if (holonSrcId) {
          try {
            // Check cache first for performance
            const cacheKey = `holon_name_${holonSrcId}`;
            const cached = this.holonNameCache.get(cacheKey);

            if (cached && cached.expires > Date.now()) {
              hologramSource = cached.value;
            } else {
              // Add timeout to holon name lookup using the utility function
              const holonNamePromise = getHolonName(this.db, holonSrcId, null);

              const timeoutPromise = new Promise((_, reject) =>
                setTimeout(
                  () => reject(new Error('Holon name lookup timeout')),
                  2000
                )
              );

              // Use the utility function result directly, it has its own fallback logic
              const nameFromUtil = await Promise.race([
                holonNamePromise,
                timeoutPromise,
              ]);
              hologramSource = nameFromUtil || 'Unknown Holon';

              // Cache the result with expiry timestamp (no individual setTimeout)
              this.holonNameCache.set(cacheKey, {
                value: hologramSource,
                expires: Date.now() + this.holonNameCacheExpiry,
              });
            }
          } catch (e) {
            hologramSource = 'External Holon';
          }
        }
      }
    }

    // The card itself is shared with the WhatsApp/Signal bots
    // (@holons/chat-ui/questCard), so a task looks the same everywhere.
    const element = questCardElement(quest, {
      language: cachedLanguage,
      isHologram,
      imageDataUrl,
      dependencyTitles,
      hologramSource,
    });

    // Include source chat/holon ID and hologram status in filename for unique identification
    const sourceIdentifier = holonId ? holonId.toString() : 'unknown';
    const hologramSuffix = isHologram ? '_hologram' : '';
    const path = `./images/quest${quest.id}_from_${sourceIdentifier}${hologramSuffix}.png`;

    // PERFORMANCE: Cache theme data to avoid repeated lookups
    const cachedTheme =
      this.themeCache?.get(holonId) || (await this.settings.getTheme(holonId));
    if (!this.themeCache) this.themeCache = new Map();
    this.themeCache.set(holonId, cachedTheme);

    const html = cardPage(element, cachedTheme);
    const _ssResult = await this.screenshotHtml(
      html,
      path,
      QUEST_CARD_SELECTOR
    );
    return _ssResult !== null ? path : null;
  }

  // Helper function to convert picture file_id to HTML with embedded base64
  async getSimplePictureHtml(picture) {
    try {
      let imageDataUrl;
      if (/^https?:\/\//i.test(picture) || picture.startsWith('data:')) {
        imageDataUrl = picture;
      } else {
        // Telegram file_id — resolve to a fetchable URL and inline as base64.
        const fileUrl = await fileLink(this.bot.telegram, picture);
        if (!fileUrl) throw new Error('no bot opens this file_id');
        const response = await fetch(fileUrl.href);
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const base64 = buffer.toString('base64');
        const mimeType = response.headers.get('content-type') || 'image/jpeg';
        imageDataUrl = `data:${mimeType};base64,${base64}`;
      }

      return `<div class="simple-picture"><img src="${imageDataUrl}" alt="Quest image" class="simple-quest-image" /></div>`;
    } catch (error) {
      console.log(
        'Failed to convert simple quest image:',
        error?.message || error,
        'picture prefix:',
        String(picture).slice(0, 16)
      );
      return '';
    }
  }

  // Ultra-fast simplified quest image for immediate updates
  // Fast quest image: the same card without the picture fetch and the
  // dependency / hologram lookups.
  async getSimplifiedQuestImage(quest, holonId, isHologram = false) {
    const language = await this.settings.getLanguage(holonId);
    const element = questCardElement(quest, { language, isHologram });

    // Include source chat/holon ID and hologram status in filename for unique identification
    const sourceIdentifier = holonId ? holonId.toString() : 'unknown';
    const hologramSuffix = isHologram ? '_hologram' : '';
    const path = `./images/quest_simple_${quest.id}_from_${sourceIdentifier}${hologramSuffix}.png`;

    const page = cardPage(element, await this.settings.getTheme(holonId));
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      QUEST_CARD_SELECTOR
    );
    return _ssResult !== null ? path : null;
  }

  async getBulletinTable(users, quests, holonId) {
    const { t, kicker } = await this.imageContext(holonId);

    // Get quest-based offers and requests
    const questOffers = quests.filter(
      quest => quest.type === 'offer' && quest.status !== 'completed'
    );
    const questRequests = quests.filter(
      quest => quest.type === 'request' && quest.status !== 'completed'
    );

    // Create a map to combine user profile data with quest data
    const userMap = new Map();

    // First, add users from user profiles
    for (const user of users) {
      const userId = user.id;
      userMap.set(userId, {
        user: user,
        // A member's profile "wants" are their declared needs; there is no
        // profile-offers field — offers come from quests (type 'offer').
        profileWants: user.needs || [],
        profileOffers: [],
        questRequests: [],
        questOffers: [],
      });
    }

    // Then, add quest-based offers and requests
    for (const quest of questOffers) {
      if (quest.initiator && quest.initiator.id) {
        const userId = quest.initiator.id;
        if (!userMap.has(userId)) {
          userMap.set(userId, {
            user: quest.initiator,
            profileWants: [],
            profileOffers: [],
            questRequests: [],
            questOffers: [],
          });
        }
        userMap.get(userId).questOffers.push(quest.title);
      }
    }

    for (const quest of questRequests) {
      if (quest.initiator && quest.initiator.id) {
        const userId = quest.initiator.id;
        if (!userMap.has(userId)) {
          userMap.set(userId, {
            user: quest.initiator,
            profileWants: [],
            profileOffers: [],
            questRequests: [],
            questOffers: [],
          });
        }
        userMap.get(userId).questRequests.push(quest.title);
      }
    }

    // Generate rows for users who have any wants or offers
    const rows = [];
    for (const [, userData] of userMap) {
      const wants = [...userData.profileWants, ...userData.questRequests];
      const offers = [...userData.profileOffers, ...userData.questOffers];
      if (wants.length === 0 && offers.length === 0) continue;
      const name = getDisplayName(userData.user);
      rows.push({
        lead: avatar(name),
        title: name,
        groups: [
          {
            label: t('needs'),
            tags: wants.map(w => chip(String(w), { tone: 'open' })),
          },
          {
            label: t('offers'),
            tags: offers.map(o => chip(String(o), { tone: 'done' })),
          },
        ],
      });
    }

    const element = boardElement({
      rootClass: 'status-table-container',
      kicker,
      ico: 'swap',
      title: t('needs_offers'),
      count: t('n_people', { n: rows.length }),
      tone: 'done',
      rows,
      empty: t('no_needs_offers'),
    });

    const path = './images/offersneeds' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.status-table-container'
    );
    return _ssResult !== null ? path : null;
  }

  async getCreditTable(creditMatrix, userArray, holonId) {
    const { t, kicker } = await this.imageContext(holonId);

    const rows = userArray.map((user, index) => {
      const total = creditMatrix[index].reduce((a, b) => a + b, 0);
      return `<tr>
        <td class="l"><span class="who">${avatar(String(user))}${html(user)}</span></td>
        ${creditMatrix[index].map(signedCell).join('')}
        ${signedCell(total, 'em')}
      </tr>`;
    });
    const headers = userArray
      .map(user => `<th class="v"><span>${html(user)}</span></th>`)
      .join('');

    const table = `<div class="hx-tablewrap"><table class="hx-table">
      <thead><tr>
        <th class="l">${html(t('person'))}</th>
        ${headers}
        <th>${html(t('total'))}</th>
      </tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table></div>`;

    const element = boardElement({
      rootClass: 'status-table-container',
      kicker,
      ico: 'coins',
      title: t('mutual_credit'),
      count: t('n_people', { n: userArray.length }),
      tone: 'info',
      body: table,
      width: Math.max(720, 320 + userArray.length * 84),
    });

    const path = './images/creditMatrix' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.status-table-container'
    );
    return _ssResult !== null ? path : null;
  }

  async getQuestsTable(quests, holonId, ctx) {
    // Big boards make slow, unreadably tall chat pictures — skip the image
    // and let the caller fall back to the buttons-only reply.
    const MAX_QUESTS_FOR_IMAGE = 13;
    if (quests.length > MAX_QUESTS_FOR_IMAGE) {
      console.log(
        `Quest board has ${quests.length} quests (> ${MAX_QUESTS_FOR_IMAGE}), skipping image generation`
      );
      return null;
    }

    const { language, t, kicker } = await this.imageContext(holonId);

    const rows = [];
    for (const quest of quests) {
      let provenanceText = '';
      let isHologram = false;

      // Source holon: prefer the resolver-attached _hologram.sourceHolon,
      // then _meta.origin_chat_name, then the legacy holon/chat fields.
      const sourceHolonId =
        quest._hologram?.sourceHolon ?? getQuestHolon(quest);

      if (
        quest._hologram?.isHologram ||
        quest._meta?.origin_chat_name ||
        (sourceHolonId && sourceHolonId.toString() !== holonId.toString())
      ) {
        isHologram = true;
        if (quest._meta?.origin_chat_name) {
          provenanceText = quest._meta.origin_chat_name;
        } else if (sourceHolonId) {
          // getHolonName returns the literal strings 'External Holon' /
          // 'Unknown Holon' when it can't resolve a real name. Treat those
          // as no-name and show the actual holon ID instead — that's the
          // origin the user actually wants to see.
          let resolved = '';
          try {
            resolved =
              (await utils.getHolonName(this.db, sourceHolonId, ctx)) || '';
          } catch (e) {
            console.warn(
              `Could not get holon name for holon ${sourceHolonId}:`,
              e
            );
          }
          const isGenericFallback =
            !resolved.trim() ||
            resolved === 'External Holon' ||
            resolved === 'Unknown Holon';
          provenanceText = isGenericFallback
            ? `${i18next.t('holon_prefix', { lng: language, defaultValue: 'Holon' })} ${sourceHolonId}`
            : resolved;
        } else {
          provenanceText = i18next.t('hologram', {
            lng: language,
            defaultValue: 'Hologram',
          });
        }
      }

      const completed = quest.status === 'completed';
      const lead = completed
        ? tick(true)
        : quest.type === 'event' || quest.when
          ? leadIcon('calendar')
          : quest.type === 'recurring' || quest.status === 'recurring'
            ? leadIcon('recurring')
            : tick(false);
      const tags = [
        quest.category ? chip(String(quest.category)) : '',
        isHologram
          ? chip(provenanceText, { tone: 'holo', ico: 'hologram' })
          : '',
      ].filter(Boolean);
      const participantCount = quest.participants?.length || 0;
      const appreciationCount = quest.appreciation?.length || 0;
      const trail = [
        participantCount
          ? `<span class="hx-stat">${icon('users')}${participantCount}</span>`
          : '',
        appreciationCount
          ? `<span class="hx-stat">${icon('heart')}${appreciationCount}</span>`
          : '',
      ].join('');
      rows.push({
        lead,
        title: quest.title || 'Untitled',
        ...(quest.description ? { sub: String(quest.description) } : {}),
        tags,
        trail,
        done: completed,
      });
    }

    const open = quests.filter(q => q.status !== 'completed').length;
    const element = boardElement({
      rootClass: 'quest-list-container',
      kicker,
      ico: 'task',
      title: t('tasks'),
      count: t('n_open', { n: open }),
      tone: 'open',
      rows,
      empty: t('no_open_tasks'),
      width: 800,
    });

    const path = './images/quests' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.quest-list-container'
    );
    return _ssResult !== null ? path : null;
  }

  async getRolesTable(roles, holonId) {
    const { t, kicker } = await this.imageContext(holonId);

    const rows = roles.map(role => ({
      lead: leadIcon('role'),
      title: role.title,
      ...(role.description ? { sub: String(role.description) } : {}),
      tags:
        role.participants && role.participants.length > 0
          ? role.participants.map(p => personChip(getDisplayName(p)))
          : [chip(t('nobody_holds'), { tone: 'open' })],
    }));

    const element = boardElement({
      rootClass: 'status-table-container',
      kicker,
      ico: 'role',
      title: t('roles'),
      count: t('n_roles', { n: roles.length }),
      tone: 'active',
      rows,
      empty: t('no_roles'),
    });

    const path = './images/roles' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.status-table-container'
    );
    return _ssResult !== null ? path : null;
  }

  async getRequestsTable(requests, holonId) {
    const { t, kicker } = await this.imageContext(holonId);

    const rows = requests.map(request => {
      const name = getDisplayName(request.initiator);
      return {
        lead: avatar(name),
        title: request.title,
        sub: request.initiator?.username
          ? `${name} · @${request.initiator.username}`
          : name,
      };
    });

    const element = boardElement({
      rootClass: 'status-table-container',
      kicker,
      ico: 'request',
      title: t('requests'),
      count: t('n_items', { n: requests.length }),
      tone: 'open',
      rows,
      empty: t('no_requests'),
    });

    const path = './images/requests' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.status-table-container'
    );
    return _ssResult !== null ? path : null;
  }

  async getOffersTable(offers, holonId) {
    const { t, kicker } = await this.imageContext(holonId);

    const rows = offers.map(offer => {
      const name = getDisplayName(offer.initiator);
      // What is left of an offer, its mode and price (@holons/core/offers).
      const qty = offer.supply
        ? `${offer.remaining}${offer.supply.unit && offer.supply.unit !== 'one' ? ' ' + offer.supply.unit : '×'}${offer.mode && offer.mode !== 'give' ? ' · ' + offer.mode : ''}${offer.price != null ? ' · ' + offer.price + ' ' + (offer.currency || '') : ''}`
        : '';
      return {
        lead: avatar(name),
        title: offer.title,
        sub: offer.initiator?.username
          ? `${name} · @${offer.initiator.username}`
          : name,
        ...(qty ? { tags: [chip(qty.trim(), { tone: 'done' })] } : {}),
      };
    });

    const element = boardElement({
      rootClass: 'status-table-container',
      kicker,
      ico: 'offer',
      title: t('offers'),
      count: t('n_items', { n: offers.length }),
      tone: 'done',
      rows,
      empty: t('no_offers'),
    });

    const path = './images/offers' + holonId + '.png';
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );
    const _ssResult = await this.screenshotHtml(
      page,
      path,
      '.status-table-container'
    );
    return _ssResult !== null ? path : null;
  }

  /**
   * What every image needs from the holon: its language (and the words in
   * it, @holons/chat-ui/images) and its name for the image's kicker line.
   */
  async imageContext(holonId) {
    const settings = await this.settings.getSettings(holonId).catch(() => null);
    const language = settings?.language || 'en';
    return {
      language,
      t: imageText(language),
      kicker: typeof settings?.name === 'string' ? settings.name : '',
      theme: settings?.theme === 'light' ? 'light' : 'dark',
    };
  }

  async generateHtml(element, theme) {
    // One page wrapper for every image (shared with the chat bots' cards).
    return cardPage(element.toString(), theme);
  }

  async screenshotHtml(html, pathToSave, onElement) {
    if (!browserAvailable) {
      console.warn('Browser not available, skipping screenshot generation');
      return null;
    }

    if (!browser || !browser.connected) {
      console.log('Launching optimized browser instance...');
      // Drop any pages from a previous (dead) browser before relaunching.
      await closePagePool();
      browser = await puppeteer.launch(this.getPuppeteerLaunchOptions());
      browserAvailable = true;
    }

    // Puppeteer will not create parent dirs for `path:`. Different launchers
    // (root vs. package cwd) put `./images` in different places, so make it
    // here rather than relying on a checked-in folder.
    const lastSlash = pathToSave.lastIndexOf('/');
    if (lastSlash > 0) {
      try {
        fs.mkdirSync(pathToSave.slice(0, lastSlash), { recursive: true });
      } catch (e) {
        console.warn('Could not create screenshot directory:', e.message);
      }
    }

    const klass = viewportClassFor(onElement);
    const page = await acquirePage(klass);
    if (!page) return null;

    let pageBroken = false;

    try {
      // 1x DPR everywhere: 2x quadruples pixels, blowing PNG/JPEG encode time
      // past protocolTimeout on low-RAM hosts. Telegram resamples anyway.
      let initialViewport = { width: 1200, height: 800, deviceScaleFactor: 1 };

      if (klass === 'table') {
        // 2x like the quest card; the resize below caps very large boards.
        initialViewport = { width: 1400, height: 1200, deviceScaleFactor: 2 };
      } else if (klass === 'quest-card') {
        // 2x: the card is small, and a 1x picture looks soft on phones.
        initialViewport = { width: 800, height: 600, deviceScaleFactor: 2 };
      }

      page.setDefaultTimeout(5000);
      await page.setViewport(initialViewport);
      // Reset the frame tree before loading new content. Reused pages can
      // otherwise carry in-flight fetches, pending animation frames, or stale
      // compositor state from the previous screenshot, which is a known cause
      // of Page.captureScreenshot hanging until protocolTimeout.
      await page.goto('about:blank');
      await page.setContent(html, { waitUntil: 'domcontentloaded' });

      try {
        await page.waitForSelector(onElement, { timeout: 2000 });
      } catch {
        console.warn('Element wait timeout, proceeding anyway');
      }

      try {
        await page.evaluate(() =>
          Promise.all(
            Array.from(document.images).map(img => {
              if (img.complete && img.naturalWidth > 0)
                return Promise.resolve();
              const ready = img.decode
                ? img.decode().catch(() => {})
                : new Promise(res => {
                    img.addEventListener('load', res, { once: true });
                    img.addEventListener('error', res, { once: true });
                  });
              const timeout = new Promise(res => setTimeout(res, 1500));
              return Promise.race([ready, timeout]);
            })
          )
        );
      } catch {
        // best-effort: proceed even if some images fail to decode
      }

      // JPEG encodes far faster than PNG on large viewports. Quest cards and
      // tables are opaque, so transparency loss is irrelevant. Telegram sniffs
      // content from bytes, so the .png path on disk is harmless.
      const screenshotOptions = {
        path: pathToSave,
        type: 'jpeg',
        quality: 85,
        omitBackground: false,
        captureBeyondViewport: false,
      };

      try {
        const elementInfo = await page.evaluate(selector => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return {
            x: Math.max(0, rect.left),
            y: Math.max(0, rect.top),
            width: rect.width,
            height: rect.height,
            scrollWidth: element.scrollWidth || rect.width,
            scrollHeight: element.scrollHeight || rect.height,
          };
        }, onElement);

        if (elementInfo && elementInfo.width > 0 && elementInfo.height > 0) {
          const shouldResize =
            elementInfo.scrollHeight > initialViewport.height ||
            elementInfo.scrollWidth > initialViewport.width;

          if (shouldResize) {
            const newViewport = {
              width: Math.max(
                initialViewport.width,
                Math.ceil(elementInfo.scrollWidth + 100)
              ),
              height: Math.max(
                initialViewport.height,
                Math.ceil(elementInfo.scrollHeight + 100)
              ),
            };

            const MAX_VIEWPORT_HEIGHT = 5000;
            const MAX_VIEWPORT_WIDTH = 5000;

            if (
              newViewport.height > MAX_VIEWPORT_HEIGHT ||
              newViewport.width > MAX_VIEWPORT_WIDTH
            ) {
              console.log(
                `Viewport too large (${newViewport.width}x${newViewport.height}), skipping image generation`
              );
              return null;
            }

            // Downscale large boards: it's a chat picture, and Telegram
            // recompresses anyway. Fewer pixels = faster raster + encode.
            // deviceScaleFactor only shrinks the output bitmap — layout and
            // clip coordinates stay in CSS pixels.
            const MAX_OUTPUT_PIXELS = 2_000_000;
            const baseScale = initialViewport.deviceScaleFactor;
            const outputPixels =
              newViewport.width * newViewport.height * baseScale * baseScale;
            newViewport.deviceScaleFactor =
              outputPixels > MAX_OUTPUT_PIXELS
                ? Math.max(
                    0.5,
                    baseScale * Math.sqrt(MAX_OUTPUT_PIXELS / outputPixels)
                  )
                : baseScale;

            console.log(
              `Resizing viewport for ${onElement}: ${newViewport.width}x${newViewport.height} @${newViewport.deviceScaleFactor.toFixed(2)}x`
            );
            await page.setViewport(newViewport);
            await page.evaluate(
              () =>
                new Promise(res =>
                  requestAnimationFrame(() => requestAnimationFrame(res))
                )
            );

            const updatedElementInfo = await page.evaluate(selector => {
              const element = document.querySelector(selector);
              if (!element) return null;
              const rect = element.getBoundingClientRect();
              return {
                x: Math.max(0, rect.left),
                y: Math.max(0, rect.top),
                width: rect.width,
                height: rect.height,
              };
            }, onElement);

            if (updatedElementInfo) {
              screenshotOptions.clip = {
                x: updatedElementInfo.x,
                y: updatedElementInfo.y,
                width: updatedElementInfo.width,
                height: updatedElementInfo.height,
              };
            }
          } else {
            screenshotOptions.clip = {
              x: elementInfo.x,
              y: elementInfo.y,
              width: elementInfo.width,
              height: elementInfo.height,
            };
          }
        }
      } catch (clipError) {
        // A protocol-level failure means the CDP connection is wedged; the
        // fallback full-page screenshot would just hang on the same
        // connection. Bail out so the outer handler restarts the browser.
        if (
          clipError.message?.includes('Protocol error') ||
          clipError.message?.includes('Connection closed') ||
          clipError.message?.includes('Target closed') ||
          clipError.message?.includes('timed out')
        ) {
          throw clipError;
        }
        console.warn(
          'Element clipping failed, using full page screenshot:',
          clipError.message
        );
      }

      await page.screenshot(screenshotOptions);
    } catch (error) {
      console.error('Screenshot error:', error);

      // Connection-level errors mean the browser/page is unusable.
      // Mark the page as broken so the pool will discard it, and tear
      // down the browser so the next call relaunches.
      if (
        error.message?.includes('Protocol error') ||
        error.message?.includes('Connection closed') ||
        error.message?.includes('Target closed') ||
        error.message?.includes('timed out')
      ) {
        pageBroken = true;
        console.log('Browser connection lost, attempting quick restart...');
        try {
          if (browser) await browser.close().catch(() => {});
        } catch (closeError) {
          console.error('Error closing browser:', closeError);
        }
        browser = null;
      }
      throw error;
    } finally {
      releasePage(klass, { discard: pageBroken });
    }
  }

  async getZoneDistributionChart(a, b, c, nzones = 6, holonId) {
    const { t, kicker, theme } = await this.imageContext(holonId);
    const pal = PALETTES[theme];

    // Calculate zone weights and percentages
    let totalWeight = 0;
    const zoneData = [];
    let maxWeight = 0;

    for (let zone = 0; zone < nzones; zone++) {
      const weight = Math.max(0, a * zone * zone + b * zone + c);
      totalWeight += weight;
      maxWeight = Math.max(maxWeight, weight);
      zoneData.push({ zone, weight });
    }

    // The chart, drawn in the image kit's palette.
    const W = 860;
    const H = 380;
    const left = 56;
    const right = 16;
    const top = 20;
    const bottom = 64;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const slot = plotW / nzones;
    const barW = Math.min(72, slot * 0.62);

    const grid = [];
    for (let i = 0; i <= 4; i++) {
      const y = top + (plotH / 4) * i;
      grid.push(
        `<line x1="${left}" y1="${y}" x2="${W - right}" y2="${y}" stroke="${pal.line}" stroke-dasharray="${i === 4 ? '' : '4 6'}"/>` +
          `<text x="${left - 10}" y="${y + 4}" text-anchor="end" fill="${pal.muted}" font-size="12">${(100 - i * 25).toFixed(0)}%</text>`
      );
    }

    const bars = [];
    const points = [];
    for (const { zone, weight } of zoneData) {
      const share = totalWeight > 0 ? (weight / totalWeight) * 100 : 0;
      const h = maxWeight > 0 ? (weight / maxWeight) * plotH : 0;
      const cx = left + slot * zone + slot / 2;
      const y = top + plotH - h;
      points.push(`${cx},${y}`);
      bars.push(
        `<rect x="${cx - barW / 2}" y="${y}" width="${barW}" height="${Math.max(h, 0)}" rx="10" fill="url(#zoneBar)"/>` +
          `<text x="${cx}" y="${top + plotH + 24}" text-anchor="middle" fill="${pal.ink2}" font-size="13" font-weight="700">${html(t('zone', { n: zone }))}</text>` +
          `<text x="${cx}" y="${top + plotH + 44}" text-anchor="middle" fill="${pal.muted}" font-size="12">${share.toFixed(1)}%</text>`
      );
    }
    const dots = points
      .map(pt => {
        const [x, y] = pt.split(',');
        return `<circle cx="${x}" cy="${y}" r="5" fill="${pal.surface}" stroke="${pal.infoInk}" stroke-width="3"/>`;
      })
      .join('');

    const chart = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="inherit">
      <defs>
        <linearGradient id="zoneBar" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#818cf8"/>
          <stop offset="1" stop-color="#6366f1" stop-opacity="0.55"/>
        </linearGradient>
      </defs>
      ${grid.join('')}
      ${bars.join('')}
      <path d="M ${points.join(' L ')}" fill="none" stroke="${pal.infoInk}" stroke-width="3" stroke-linejoin="round"/>
      ${dots}
    </svg>`;

    const peak =
      totalWeight > 0 ? ((maxWeight / totalWeight) * 100).toFixed(1) : '0';
    const stats = [
      [totalWeight, t('total_weight')],
      [nzones, t('zone_count')],
      [maxWeight, t('max_weight')],
      [`${peak}%`, t('peak_share')],
    ]
      .map(
        ([v, label]) =>
          `<div class="hx-statcard"><b>${html(v)}</b><span>${html(label)}</span></div>`
      )
      .join('');

    const element = boardElement({
      rootClass: 'chart-container',
      kicker,
      ico: 'chart',
      title: t('reward_zones'),
      subtitle: `f(x) = ${a}x² + ${b}x + ${c}`,
      tone: 'info',
      body: `<div class="hx-figure">${chart}</div><div class="hx-stats">${stats}</div>`,
      width: 940,
    });

    const path = `./images/zone_distribution_${holonId}.png`;
    const page = await this.generateHtml(
      element,
      await this.settings.getTheme(holonId)
    );

    // Retry logic for screenshot generation
    const maxRetries = 3;
    let lastError = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const _ssResult = await this.screenshotHtml(
          page,
          path,
          '.chart-container'
        );
        return _ssResult !== null ? path : null;
      } catch (error) {
        lastError = error;
        console.error(
          `Screenshot attempt ${attempt}/${maxRetries} failed:`,
          error.message
        );

        if (attempt < maxRetries) {
          console.log(`Retrying in 2 seconds...`);
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
    }

    throw new Error(
      `Failed to generate chart after ${maxRetries} attempts: ${lastError.message}`
    );
  }

  // ==================== Event Rendering Methods ====================

  /**
   * Create text message for an event.
   * @param {Object} event - The event object
   * @param {string} language - Language code
   * @returns {Promise<string>} Formatted event message
   */
  async createEventMessage(event, language) {
    const lines = [
      `| ${i18next.t('Event', { lng: language, defaultValue: 'Event' })}${event.recurringTaskId ? ' 🔄' : ''}: ${event.title.padEnd(200)}`,
      `| 💡 ${i18next.t('by', { lng: language, defaultValue: 'by' })}: ${getDisplayName(event.initiator)}`,
    ];

    if (event.description) lines.push(`| 📝 ${event.description}`);
    if (event.frequency)
      lines.push(
        `| 🔄 ${i18next.t('repeat', { lng: language, defaultValue: 'Repeat' })}: ${i18next.t(event.frequency, { lng: language, defaultValue: event.frequency })}`
      );

    const hosts = hostsOf(event);
    if (hosts.length)
      lines.push(`| 👑: ${hosts.map(u => getDisplayName(u)).join(', ')}`);

    if (event.participants?.length) {
      const names = event.participants.map(u => getDisplayName(u));
      lines.push(`| 🙋‍♂️: ${names.join(', ')}`);
    }

    if (event.appreciation?.length) {
      lines.push(
        `| 👍: ${event.appreciation.map(u => getDisplayName(u)).join(', ')}`
      );
    }

    // Event-specific date/time fields
    const eventHolon = event.holon || event.chat;
    for (const [field, emoji] of [
      ['when', '📅'],
      ['until', '🔚'],
    ]) {
      if (event[field]) {
        const date = new Date(event[field]);
        const timezone = (await this.settings.getTimezone(eventHolon)) || 'UTC';
        try {
          const dateStr = date.toLocaleDateString(language, {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            timeZone: timezone,
            timeZoneName: 'short',
          });
          lines.push(`| ${emoji}: ${dateStr}`);
        } catch {
          lines.push(`| ${emoji}: Invalid Date`);
        }
      }
    }

    // Location
    if (event.where?.latitude) {
      const locationName =
        event.where.name || `${event.where.latitude}, ${event.where.longitude}`;
      lines.push(`| 📍: ${locationName}`);
    }

    lines.push(
      `| 🚥: ${i18next.t(event.status, { lng: language, defaultValue: event.status })}`
    );

    if (event.published)
      lines.push(
        `| 📢 ${i18next.t('published', { lng: language, defaultValue: 'Published' })}`
      );

    return lines.join('\n') + '\n';
  }

  /**
   * Display event board - list of upcoming events.
   * @param {Object} ctx - Telegraf context
   */
  async eventboard(ctx) {
    if (!this.db) return;

    try {
      const holonId = ctx.message.chat.id;
      const language = await this.settings.getLanguage(holonId);
      const isTopic = ctx.message.is_topic_message;
      const threadId = isTopic ? ctx.message.message_thread_id : null;

      // Every surface (this bot's /event too) writes events and dated tasks
      // to `quests`: list them by core's agenda rule — the same look-ahead
      // the WhatsApp calendar board draws, today's included.
      const timeZone =
        (await this.settings.getTimezone(holonId).catch(() => null)) ||
        undefined;
      const now = new Date();
      const quests =
        (await this.db.holosphere.getAll(holonId.toString(), 'quests')) || [];
      let events = [];
      for (const quest of quests) {
        const [next] = agendaEntries(quest, now, AGENDA_DAYS, timeZone);
        if (next) events.push({ ...quest, when: next.when });
      }

      // If in a topic, filter by message_thread_id
      if (isTopic && threadId) {
        events = events.filter(event => event.message_thread_id === threadId);
      }

      // Sort by when date if available
      events.sort((a, b) => {
        if (a.when && b.when) return new Date(a.when) - new Date(b.when);
        if (a.when) return -1;
        if (b.when) return 1;
        return 0;
      });

      // The calendar Mini App, when registered (MiniApps.ts) — also on an
      // empty board, where the first event gets added.
      const openApp = miniAppButton(ctx, 'calendar', holonId, language);
      const appButton = openApp ? [openApp] : null;

      if (!events || events.length === 0) {
        await ctx.reply(
          i18next.t('noevents', {
            lng: language,
            defaultValue: 'No upcoming events.',
          }),
          appButton ? Markup.inlineKeyboard([appButton]) : undefined
        );
        return;
      }

      // Create inline keyboard buttons
      const inline_keyboard_buttons = events.map(event => {
        const title =
          typeof event.title === 'string'
            ? event.title.substring(0, 50)
            : 'Untitled Event';
        const sourceHolon =
          event._hologram?.sourceHolon || event.holon || event.chat || holonId;
        const dateStr = event.when
          ? ` (${boardWhen(String(event.when), timeZone).slice(0, 10)})`
          : '';
        return [
          Markup.button.callback(
            title + dateStr,
            ('view_original_quest_' + sourceHolon + '_' + event.id).slice(0, 64)
          ),
        ];
      });

      inline_keyboard_buttons.push(
        appButton ?? [
          Markup.button.url(
            i18next.t('Open Dashboard', { lng: language }),
            `${DASHBOARD_ADDRESS}/${holonId}/events`
          ),
        ]
      );

      await ctx.reply(
        i18next.t('eventboard', {
          lng: language,
          defaultValue: 'Upcoming Events:',
        }),
        Markup.inlineKeyboard(inline_keyboard_buttons)
      );
    } catch (err) {
      console.error('Error in eventboard:', err);
      const language = await this.settings
        .getLanguage(ctx.message.chat.id)
        .catch(() => 'en');
      ctx.reply(
        i18next.t('eventboardgenerror', {
          lng: language,
          defaultValue: 'Could not display event board.',
        })
      );
    }
  }

  // Clean up expired holon name cache entries
  cleanupHolonNameCache() {
    const now = Date.now();
    for (const [key, value] of this.holonNameCache.entries()) {
      if (value.expires < now) {
        this.holonNameCache.delete(key);
      }
    }
  }

  // Stop cache cleanup interval (call on shutdown)
  stopCacheCleanup() {
    if (this.cacheCleanupInterval) {
      clearInterval(this.cacheCleanupInterval);
      this.cacheCleanupInterval = null;
    }
  }

  /**
   * Shutdown the UI module and clean up all resources
   * This should be called when the bot is shutting down
   */
  async shutdown() {
    // Stop the cache cleanup interval
    this.stopCacheCleanup();

    // Clear the holon name cache
    this.holonNameCache.clear();

    // Close the browser
    await this.closeBrowser();

    console.log('UI module shut down successfully');
  }
}

export default UI;

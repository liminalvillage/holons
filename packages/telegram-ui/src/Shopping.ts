/**
 * @fileoverview Telegram UI for shopping lists.
 *
 * Domain logic (CRUD on the per-holon shopping checklist) is delegated to
 * `@holons/core/shopping`. This module is responsible only for Telegram
 * commands, scenes, and rendering inline keyboards.
 *
 * @module src/Shopping
 */

import { Markup, Telegraf } from 'telegraf';
import type { InlineKeyboardButton } from 'telegraf/types';
import * as utils from './utilities.js';
import { askArgs } from './AskMissing.js';
import { miniAppButton } from './MiniApps.js';

import {
  createEmptyChecklist,
  normalizeChecklist,
  addItems as coreAddItems,
  toggleItem as coreToggleItem,
  removeChecked as coreRemoveChecked,
  type ShoppingChecklist,
  type ShoppingItem as CoreShoppingItem,
} from '@holons/core/shopping';

// ----------------------------------------------------------------------------
// Local types
// ----------------------------------------------------------------------------

interface DB {
  get: (
    holonId: string,
    bucket: string,
    id: string,
  ) => Promise<unknown>;
  put: (
    holonId: string,
    bucket: string,
    value: unknown,
  ) => Promise<unknown>;
}

interface Settings {
  getLanguage: (holonId: string | number) => Promise<string>;
}

// Canonical shapes are owned by @holons/core/shopping (created: ISO).
type ShoppingItem = CoreShoppingItem;
type ShoppingList = ShoppingChecklist;

/**
 * Interface mirroring `@holons/core/shopping`. The implementation is inline
 * in `LocalShoppingService` until Unit 5 lands the canonical core module.
 */
interface ShoppingServiceLike {
  getList(holonId: string): Promise<ShoppingList | null>;
  addItems(
    holonId: string,
    items: string[],
    createdBy?: number,
    category?: string,
  ): Promise<ShoppingList>;
  toggleItem(holonId: string, itemId: string | number): Promise<ShoppingList | null>;
  removeChecked(holonId: string): Promise<{ list: ShoppingList; removed: number }>;
}

// ----------------------------------------------------------------------------
// Local implementation of the core shopping service.
// ----------------------------------------------------------------------------

class LocalShoppingService implements ShoppingServiceLike {
  private db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  async getList(holonId: string): Promise<ShoppingList | null> {
    // Read-normalize: promotes legacy createdAt(ms) → created(ISO).
    return normalizeChecklist(await this.db.get(holonId, 'checklists', 'shopping'));
  }

  async addItems(
    holonId: string,
    items: string[],
    createdBy?: number,
    category?: string,
  ) {
    const list = (await this.getList(holonId)) ?? createEmptyChecklist();
    const updated = coreAddItems(list, items, {
      ...(createdBy != null ? { createdBy } : {}),
      ...(typeof category === 'string' ? { category } : {}),
    });
    await this.db.put(holonId, 'checklists', updated);
    return updated;
  }

  async toggleItem(holonId: string, itemId: string | number) {
    const list = await this.getList(holonId);
    if (!list) return null;
    const updated = coreToggleItem(list, itemId);
    if (!updated) return null;
    await this.db.put(holonId, 'checklists', updated);
    return updated;
  }

  async removeChecked(holonId: string) {
    const list = (await this.getList(holonId)) ?? createEmptyChecklist();
    const before = list.items.length;
    const updated = coreRemoveChecked(list) ?? createEmptyChecklist();
    await this.db.put(holonId, 'checklists', updated);
    return { list: updated, removed: before - updated.items.length };
  }
}

// ----------------------------------------------------------------------------
// Telegraf adapter: ctx in, replies out.
// ----------------------------------------------------------------------------

/** The parts of a Telegram message that tell us which forum topic it lives in. */
interface TopicMessage {
  message_thread_id?: number;
  is_topic_message?: boolean;
  reply_to_message?: {
    forum_topic_created?: { name?: string };
  };
}

interface AnyCtx {
  chat?: { id: number | string };
  match?: RegExpMatchArray;
  from?: { id: number; username?: string; first_name?: string };
  /** The bot the update came to: its username names the Mini App links. */
  botInfo?: { username?: string };
  message?: TopicMessage & { text: string };
  /** Present on inline-button taps; `message` is the bot's list message. */
  callbackQuery?: { message?: TopicMessage };
  scene?: { enter: (name: string, state?: unknown) => unknown };
  reply: (text: string, extra?: unknown) => Promise<unknown>;
  editMessageText: (text: string, extra?: unknown) => Promise<unknown>;
  answerCbQuery?: () => Promise<unknown>;
}

class Shopping {
  bot: Telegraf;
  db: DB;
  settings: Settings;
  /** Domain service. Type matches the future `@holons/core/shopping` API. */
  service: ShoppingServiceLike;

  constructor(bot: Telegraf, db: DB, settings: Settings) {
    this.bot = bot;
    this.db = db;
    this.settings = settings;
    this.service = new LocalShoppingService(db);

    this.bot.command(['buy', 'comprare', 'compra', 'bring'], (ctx) =>
      this.buy(ctx as unknown as AnyCtx),
    );
    this.bot.command(['shopping', 'shop', 'spesa', 'lista', 'listaspesa'], (ctx) =>
      this.shopping(ctx as unknown as AnyCtx),
    );
    this.bot.action(/toggle_shopping_(.+)/, (ctx) =>
      this.toggle(ctx as unknown as AnyCtx),
    );
    this.bot.action('done_shopping', (ctx) =>
      this.done(ctx as unknown as AnyCtx),
    );
    this.bot.action('add_shopping_item', (ctx) =>
      this.addItem(ctx as unknown as AnyCtx),
    );
    // Category headers are non-interactive — acknowledge the tap and do nothing.
    this.bot.action(/shopping_category_.+/, (ctx) =>
      (ctx as unknown as AnyCtx).answerCbQuery?.().catch(() => {}),
    );
  }

  /**
   * Derive a category from the Telegram forum topic the update lives in.
   * Mirrors Quests.getCategory so /buy and /task agree on how topics map to
   * categories. For a command that is the user's message; for an inline
   * button tap it is the bot's own list message (`callbackQuery.message`),
   * which Telegram stamps with the same topic fields — without this, every
   * tap inside a topic re-rendered the general list.
   */
  getCategory(ctx: AnyCtx): string {
    const msg: TopicMessage | undefined = ctx.message ?? ctx.callbackQuery?.message;
    if (!msg) return '';
    if (msg.message_thread_id && msg.reply_to_message?.forum_topic_created?.name) {
      return msg.reply_to_message.forum_topic_created.name;
    }
    return msg.message_thread_id ? `Topic ${msg.message_thread_id}` : '';
  }

  async buy(ctx: AnyCtx): Promise<unknown> {
    const holonId = String(ctx.chat!.id);
    const language = await this.settings.getLanguage(holonId);
    const items = utils.parseList(ctx.message!.text);
    const category = this.getCategory(ctx);

    if (!items || items.length === 0) {
      // No items given: ask for them, then run /buy again with the answer as
      // its arguments — the original command keeps its topic (category).
      const prompt = utils.i18next.t('shoppingprompt', { lng: language });
      return askArgs(
        ctx,
        [
          {
            key: 'items',
            ask: 'ask_buy_items',
            question:
              'What do you want to buy? Separate items with commas, e.g. milk, bread, eggs',
            validate: (input: string) =>
              input.split(',').some((item) => item.trim().length > 0),
          },
        ],
        (again: object) => this.buy(again as AnyCtx),
        { lng: language, usage: prompt },
      );
    }

    await this.service.addItems(holonId, items, ctx.from?.id, category);
    await ctx.reply(
      utils.i18next.t('shoppingadded', {
        items: items.join(', '),
        lng: language,
      }),
    );
  }

  async shopping(ctx: AnyCtx) {
    const holonId = String(ctx.chat!.id);
    const language = await this.settings.getLanguage(holonId);
    const list = await this.service.getList(holonId);

    if (!list || !list.items || list.items.length === 0) {
      await ctx.reply(utils.i18next.t('shoppingempty', { lng: language }));
      return;
    }

    // When the command runs inside a forum topic, scope the view to that
    // topic's category. In the general chat, show every item across all
    // categories.
    const category = this.getCategory(ctx);
    const visible = category
      ? list.items.filter((i) => (i.category ?? '') === category)
      : list.items;

    if (visible.length === 0) {
      await ctx.reply(utils.i18next.t('shoppingempty', { lng: language }));
      return;
    }

    await ctx
      .reply(
        utils.i18next.t('shoppinglist', { lng: language }),
        this.getShoppingListKeyboard(
          visible,
          language,
          !category,
          miniAppButton(ctx, 'checklists', holonId, language),
        ),
      )
      .catch((error: unknown) => {
        console.log(error);
      });
  }

  async toggle(ctx: AnyCtx) {
    const holonId = String(ctx.chat!.id);
    const language = await this.settings.getLanguage(holonId);
    const itemId = ctx.match![1];

    const updated = await this.service.toggleItem(holonId, itemId);
    if (!updated) return;

    // Preserve the topic scope when re-rendering the inline keyboard.
    const category = this.getCategory(ctx);
    const visible = category
      ? updated.items.filter((i) => (i.category ?? '') === category)
      : updated.items;

    await ctx
      .editMessageText(
        utils.i18next.t('shoppinglist', { lng: language }),
        this.getShoppingListKeyboard(
          visible,
          language,
          !category,
          miniAppButton(ctx, 'checklists', holonId, language),
        ),
      )
      .catch((error: unknown) => {
        console.log(error);
      });
  }

  async done(ctx: AnyCtx) {
    const holonId = String(ctx.chat!.id);
    const language = await this.settings.getLanguage(holonId);

    const { list } = await this.service.removeChecked(holonId);
    await ctx
      .editMessageText(
        utils.i18next.t('shoppingcompleted', {
          remaining: list.items.length,
          lng: language,
        }),
      )
      .catch((error: unknown) => {
        console.log(error);
      });
  }

  async addItem(ctx: AnyCtx) {
    await ctx.answerCbQuery?.().catch(() => {});
    const holonId = String(ctx.chat!.id);
    const language = await this.settings.getLanguage(holonId);
    const category = this.getCategory(ctx);

    return ctx.scene!.enter('input_scene', {
      promptText: utils.i18next.t('shoppingprompt', { lng: language }),
      inputType: 'array',
      allowEmpty: false,
      onComplete: async (cbCtx: AnyCtx, collected: string[]) => {
        const cbHolonId = String(cbCtx.chat!.id);
        const cbLanguage = await this.settings.getLanguage(cbHolonId);
        const updated = await this.service.addItems(
          cbHolonId,
          collected,
          cbCtx.from?.id,
          category,
        );
        await cbCtx.reply(
          utils.i18next.t('shoppingadded', {
            items: collected.join(', '),
            lng: cbLanguage,
          }),
        );
        const visible = category
          ? updated.items.filter((i) => (i.category ?? '') === category)
          : updated.items;
        await cbCtx.reply(
          utils.i18next.t('shoppinglist', { lng: cbLanguage }),
          this.getShoppingListKeyboard(
            visible,
            cbLanguage,
            !category,
            miniAppButton(cbCtx, 'checklists', cbHolonId, cbLanguage),
          ),
        );
      },
    });
  }

  /** One keyboard row per item: the toggle. Sharing is a federation setting,
   *  not a per-item action — a federated checklist lens travels on its own. */
  private itemRow(item: ShoppingItem): any[] {
    return [
      Markup.button.callback(
        (item.checked ? '✅ ' : '☑️ ') + item.text,
        `toggle_shopping_${item.id}`,
      ),
    ];
  }

  /**
   * Build the inline keyboard for a shopping list. When `showCategoryHeaders`
   * is true (the unscoped /shopping view), items are grouped under a non-
   * clickable header row per category — uncategorized items appear first.
   * `openApp` is the lists Mini App's button (MiniApps.ts), the last row when
   * this bot has it registered.
   */
  getShoppingListKeyboard(
    items: ShoppingItem[],
    language: string,
    showCategoryHeaders = false,
    openApp: InlineKeyboardButton | null = null,
  ): any {
    const mu: any[][] = [];

    if (showCategoryHeaders) {
      const groups = new Map<string, ShoppingItem[]>();
      for (const item of items) {
        const key = item.category && item.category.trim() ? item.category : '';
        const bucket = groups.get(key);
        if (bucket) bucket.push(item);
        else groups.set(key, [item]);
      }
      // Sort: uncategorized first, then alpha.
      const keys = [...groups.keys()].sort((a, b) => {
        if (a === '' && b !== '') return -1;
        if (b === '' && a !== '') return 1;
        return a.localeCompare(b);
      });
      const multiCategory = keys.some((k) => k !== '') && keys.length > 1;
      for (const key of keys) {
        if (multiCategory && key) {
          mu.push([Markup.button.callback(`— ${key} —`, `shopping_category_${key}`)]);
        }
        for (const item of groups.get(key)!) {
          mu.push(this.itemRow(item));
        }
      }
    } else {
      items.forEach((item) => {
        mu.push(this.itemRow(item));
      });
    }

    mu.push([
      Markup.button.callback(
        utils.i18next.t('shoppingadd', { lng: language }),
        'add_shopping_item',
      ),
      Markup.button.callback(
        utils.i18next.t('shoppingclear', { lng: language }),
        'done_shopping',
      ),
    ]);
    if (openApp) mu.push([openApp]);
    return Markup.inlineKeyboard(mu);
  }
}

export default Shopping;
export type { ShoppingServiceLike };

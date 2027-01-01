// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Signal bot lifecycle: build the services (the shared chat-bot pieces from
 * `@holons/chat-ui` with Signal's key rule and transport), read the groups,
 * open the receive stream, re-read rosters on a timer.
 */
import {
  GroupHistories,
  HolosphereChatBindings,
  PERSONAL_HOLONS_LENS,
  MembershipSync,
  SandboxAgent,
  coreMembershipOps,
  createInProcessToolSource,
  createTranscriber,
  hostInboundDocument,
  hostInboundImage,
  chatKeys,
  type Log,
  type ToolSource,
  chatAttention,
} from '@holons/chat-ui';
import {
  createBotHoloSphere,
  createBotPremiumGate,
} from '@holons/chat-ui/runtime';
import { hasSignedIn } from '@holons/core/auth';
import { createHolon } from '@holons/core/holons';
import { signerFromSecretKey } from '@holons/core/holosphere';
import { resolveMediaServers } from '@holons/core/media';
import type { SignalConfig } from './config.js';
import { SignalReceiver } from './transport/receiver.js';
import { SignalRestClient } from './transport/rest.js';
import { SignalGroupDirectory } from './ui/groupDirectory.js';
import { PROVIDER, SignalUI } from './ui/SignalUI.js';

export class SignalBot {
  private receiver: SignalReceiver | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tools: ToolSource | null = null;

  constructor(
    private readonly config: SignalConfig,
    private readonly log: Log
  ) {}

  async init(): Promise<void> {
    const { config, log } = this;
    if (!process.env.ANTHROPIC_API_KEY)
      throw new Error(
        'ANTHROPIC_API_KEY is not set — the bot cannot understand messages.'
      );
    const keys = await chatKeys('signal');
    if (!keys)
      throw new Error(
        'NOSTR_DERIVATION_SECRET is not set — Signal members cannot get holon keys.'
      );
    if (!config.number)
      throw new Error(
        'SIGNAL_NUMBER is not set — the registered/linked account the REST API serves.'
      );

    const bot = await createBotHoloSphere(config.appName, PROVIDER);
    const signer = signerFromSecretKey(bot.privateKey);
    const servers = resolveMediaServers(config.mediaServers);
    const histories = new GroupHistories({
      dir: config.chat.historyDir,
      namespace: PROVIDER,
      ttlMs: config.chat.historyTtlMs,
      maxMessages: config.chat.historyMaxMessages,
      onError: err =>
        log.warn('Group history file error', { error: String(err) }),
    });
    this.tools = await createInProcessToolSource({
      holosphere: bot.hs,
      signerSecret: bot.privateKey,
      name: 'holons-signal-ui',
      // Each member's own key signs what only counts in their name.
      memberSigner: id => keys?.signerForPubkey(id) ?? null,
    });
    log.info('Holons tools ready', { count: this.tools.tools.length });
    const api = new SignalRestClient(config.apiUrl, config.number);
    const directory = new SignalGroupDirectory(api, log);
    const ui = new SignalUI({
      observe: this.tools.observe,
      ...chatAttention(process.env),
      number: config.number,
      botAci: config.botAci,
      admins: config.admins,
      requireMention: config.requireMention,
      autoFound: config.chat.autoFound,
      reactions: config.chat.reactions,
      autoJoin: config.autoJoin,
      linkCodes: bot.hs,
      linkSecret: keys.linkSecret,
      loginSealKey: keys.loginSealKey,
      publishesProfiles: config.chat.publishProfiles,
      linkCodeTtlMs: config.chat.linkCodeTtlMs,
      telegramBot: config.chat.telegramBot,
      memberRecheckMs: config.chat.memberRecheckMs,
      attachmentCacheMs: config.chat.attachmentCacheMs,
      api,
      directory,
      bindings: new HolosphereChatBindings(bot.hs, PROVIDER, log),
      personal: new HolosphereChatBindings(
        bot.hs,
        PROVIDER,
        log,
        PERSONAL_HOLONS_LENS
      ),
      histories,
      membership: new MembershipSync(
        await coreMembershipOps(bot.hs),
        aci => keys.memberPubkey(aci),
        log,
        {
          // Signed-in members' names into their own kind 0 (CHAT_PUBLISH_PROFILES);
          // Signal gives the bot no profile photos.
          signerOf: aci => keys.memberSigner(aci),
          signedIn: key => hasSignedIn(bot.hs, keys.linkSecret, key),
          publishProfiles: config.chat.publishProfiles,
        }
      ),
      agent: new SandboxAgent({
        source: this.tools,
        histories,
        surface: 'Signal',
        emphasis: false,
        model: config.model,
        timeZone: config.timeZone,
        dashboardUrl: config.dashboardUrl,
        autoAttachPictures: config.chat.autoAttachPictures,
        boards: config.chat.boards,
        marks: config.chat.reactions,
        media: { servers },
        log,
      }),
      premium: await createBotPremiumGate({
        hs: bot.hs,
        chat: config.chat,
        dashboardUrl: config.dashboardUrl,
        log,
      }),
      createHolon: async name =>
        (await createHolon(bot.hs, signer, { appName: config.appName, name }))
          .holon,
      transcriber: await createTranscriber(
        config.stt,
        process.env.OPENAI_API_KEY,
        {
          ffmpeg: config.chat.ffmpeg,
          onWarning: (message, meta) => log.warn(message, meta),
        }
      ),
      hostImage: config.pictures
        ? bytes => hostInboundImage(bytes, { signer, servers })
        : undefined,
      hostDocument: config.pictures
        ? bytes => hostInboundDocument(bytes, { signer, servers })
        : undefined,
      media: { servers },
      log,
    });

    await ui.start();
    this.receiver = new SignalReceiver({
      baseUrl: config.apiUrl,
      number: config.number,
      onFrame: frame => ui.onFrame(frame),
      log,
    });
    this.receiver.start();
    this.timer = setInterval(
      () =>
        void ui
          .syncGroups(true)
          .catch(err =>
            log.warn('Group refresh failed', { error: String(err) })
          ),
      config.groupRefreshMs
    );
    log.info('Signal bot started');
  }

  async shutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.receiver?.stop();
    await this.tools?.close();
  }
}

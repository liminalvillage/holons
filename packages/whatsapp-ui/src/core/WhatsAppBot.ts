// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Top-level WhatsApp bot lifecycle: wire the services (ServiceContainer, as
 * in the Discord and Telegram bots), open the WhatsApp link, and attach the
 * UI to every socket the link produces.
 */
import {
  downloadMediaMessage,
  type GroupMetadata,
  type WASocket,
} from 'baileys';
import {
  chatKeys,
  GroupHistories,
  HolosphereChatBindings,
  PERSONAL_HOLONS_LENS,
  MembershipSync,
  SandboxAgent,
  coreMembershipOps,
  createInProcessToolSource,
  createTranscriber,
  hostInboundAudio,
  hostInboundDocument,
  hostInboundImage,
  ProactiveRunner,
  coreProactiveOps,
  type ChatKeys,
  type PremiumGate,
  type ToolSource,
  chatAttention,
} from '@holons/chat-ui';
import {
  createBotHoloSphere,
  createBotPremiumGate,
  type BotHoloSphere,
} from '@holons/chat-ui/runtime';
import { hasSignedIn } from '@holons/core/auth';
import { createHolon } from '@holons/core/holons';
import { signerFromSecretKey } from '@holons/core/holosphere';
import { resolveMediaServers } from '@holons/core/media';
import { WhatsAppConnection } from '../transport/connection.js';
import { GroupDirectory, type RawGroupMetadata } from '../ui/groupDirectory.js';
import { ProfilePictures } from '../ui/profilePictures.js';
import {
  PROVIDER,
  WhatsAppUI,
  type IncomingMessage,
} from '../ui/WhatsAppUI.js';
import type { WhatsAppConfig } from '../utils/config.js';
import { log } from '../utils/logger.js';
import { ServiceContainer } from './ServiceContainer.js';

export class WhatsAppBot {
  readonly container = new ServiceContainer();
  private connection: WhatsAppConnection | null = null;
  private socket: WASocket | null = null;
  /** Member keys and the link-code key, from the deployment's custody (set in init). */
  private keys: ChatKeys | null = null;

  constructor(private readonly config: WhatsAppConfig) {}

  /** Register every service; nothing runs until `init()`. */
  register(): void {
    const c = this.container;
    const config = this.config;
    c.register('config', () => config);
    c.register('holosphere', () =>
      createBotHoloSphere(config.appName, PROVIDER)
    );
    c.register(
      'bindings',
      ({ holosphere }) =>
        new HolosphereChatBindings(
          (holosphere as BotHoloSphere).hs,
          PROVIDER,
          log
        ),
      { dependencies: ['holosphere'] }
    );
    c.register(
      'directory',
      () =>
        new GroupDirectory(
          async jid => {
            if (!this.socket) throw new Error('WhatsApp is not connected');
            return this.socket.groupMetadata(jid);
          },
          log,
          Date.now,
          // PN → LID through Baileys' mapping: one key per person.
          async pn => {
            const repo = (this.socket as any)?.signalRepository?.lidMapping;
            return repo?.getLIDForPN ? repo.getLIDForPN(pn) : null;
          }
        )
    );
    c.register(
      'histories',
      () =>
        new GroupHistories({
          dir: config.chat.historyDir,
          namespace: PROVIDER,
          ttlMs: config.chat.historyTtlMs,
          maxMessages: config.chat.historyMaxMessages,
          onError: err =>
            log.warn('Group history file error', { error: String(err) }),
        })
    );
    c.register(
      'membership',
      async ({ holosphere }) => {
        const h = holosphere as BotHoloSphere;
        // Members' WhatsApp photos, rehosted on Blossom (signed by the bot).
        const signer = signerFromSecretKey(h.privateKey);
        const servers = resolveMediaServers(config.mediaServers);
        const pictures =
          config.chat.publishProfiles && config.pictures
            ? new ProfilePictures({
                pictureUrl: async jid => {
                  if (!this.socket)
                    throw new Error('WhatsApp is not connected');
                  return this.socket.profilePictureUrl(jid, 'image');
                },
                host: bytes => hostInboundImage(bytes, { signer, servers }),
                log,
              })
            : null;
        return new MembershipSync(
          await coreMembershipOps(h.hs),
          id => this.keys!.memberPubkey(id),
          log,
          {
            // Members seated under a phone-number key move to their LID key.
            migrateAliasKeys: true,
            // Names and photos into the kind 0 of members who signed in (CHAT_PUBLISH_PROFILES).
            signerOf: id => this.keys!.memberSigner(id),
            signedIn: key => hasSignedIn(h.hs, this.keys!.linkSecret, key),
            publishProfiles: config.chat.publishProfiles,
            ...(pictures
              ? { profilePicture: (id: string) => pictures.get(id) }
              : {}),
          }
        );
      },
      { dependencies: ['holosphere'] }
    );
    c.register(
      'tools',
      ({ holosphere }) => {
        const h = holosphere as BotHoloSphere;
        return createInProcessToolSource({
          holosphere: h.hs,
          signerSecret: h.privateKey,
          name: 'holons-whatsapp-ui',
          // Each member's own key signs what only counts in their name
          // (shift signups, fund claims, votes).
          memberSigner: id => this.keys?.signerForPubkey(id) ?? null,
        });
      },
      { dependencies: ['holosphere'] }
    );
    c.register(
      'agent',
      ({ tools, histories }) =>
        new SandboxAgent({
          source: tools as ToolSource,
          histories: histories as GroupHistories,
          surface: 'WhatsApp',
          model: config.model,
          timeZone: config.timeZone,
          dashboardUrl: config.dashboardUrl,
          autoAttachPictures: config.chat.autoAttachPictures,
          boards: config.chat.boards,
          marks: config.chat.reactions,
          media: { servers: resolveMediaServers(config.mediaServers) },
          log,
        }),
      { dependencies: ['tools', 'histories'] }
    );
    c.register(
      'premium',
      ({ holosphere }) =>
        createBotPremiumGate({
          hs: (holosphere as BotHoloSphere).hs,
          chat: config.chat,
          dashboardUrl: config.dashboardUrl,
          log,
        }),
      { dependencies: ['holosphere'] }
    );
    c.register('transcriber', () =>
      createTranscriber(config.stt, process.env.OPENAI_API_KEY, {
        ffmpeg: config.chat.ffmpeg,
        onWarning: (message, meta) => log.warn(message, meta),
      })
    );
    c.register(
      'ui',
      deps => {
        const h = deps.holosphere as BotHoloSphere;
        const signer = signerFromSecretKey(h.privateKey);
        const servers = resolveMediaServers(config.mediaServers);
        return new WhatsAppUI({
          admins: config.admins,
          requireMention: config.requireMention,
          autoFound: config.chat.autoFound,
          linkCodes: h.hs,
          linkSecret: this.keys!.linkSecret,
          loginSealKey: this.keys!.loginSealKey,
          publishesProfiles: config.chat.publishProfiles,
          linkCodeTtlMs: config.chat.linkCodeTtlMs,
          telegramBot: config.chat.telegramBot,
          memberRecheckMs: config.chat.memberRecheckMs,
          reactions: config.chat.reactions,
          listGroups: async () => {
            if (!this.socket) return [];
            return Object.values(
              await this.socket.groupFetchAllParticipating()
            ) as unknown as RawGroupMetadata[];
          },
          bindings: deps.bindings as HolosphereChatBindings,
          personal: new HolosphereChatBindings(
            h.hs,
            PROVIDER,
            log,
            PERSONAL_HOLONS_LENS
          ),
          directory: deps.directory as GroupDirectory,
          histories: deps.histories as GroupHistories,
          membership: deps.membership as MembershipSync,
          agent: deps.agent as SandboxAgent,
          premium: deps.premium as PremiumGate,
          observe: (deps.tools as ToolSource).observe,
          ...chatAttention(process.env),
          transcriber: deps.transcriber as Awaited<
            ReturnType<typeof createTranscriber>
          >,
          createHolon: async name =>
            (await createHolon(h.hs, signer, { appName: config.appName, name }))
              .holon,
          download: msg =>
            downloadMediaMessage(
              msg as Parameters<typeof downloadMediaMessage>[0],
              'buffer',
              {}
            ),
          hostImage: config.pictures
            ? bytes => hostInboundImage(bytes, { signer, servers })
            : undefined,
          hostAudio: config.pictures
            ? bytes => hostInboundAudio(bytes, { signer, servers })
            : undefined,
          hostDocument: config.pictures
            ? bytes => hostInboundDocument(bytes, { signer, servers })
            : undefined,
          media: { servers },
          phoneForLid: async jid => {
            const repo = (this.socket as any)?.signalRepository?.lidMapping;
            return repo?.getPNForLID ? repo.getPNForLID(jid) : null;
          },
          lidForPhone: async jid => {
            const repo = (this.socket as any)?.signalRepository?.lidMapping;
            return repo?.getLIDForPN ? repo.getLIDForPN(jid) : null;
          },
          log,
        });
      },
      {
        dependencies: [
          'holosphere',
          'bindings',
          'directory',
          'histories',
          'membership',
          'agent',
          'premium',
          'transcriber',
          'tools',
        ],
      }
    );
    c.register(
      'proactive',
      async deps => {
        const ui = deps.ui as WhatsAppUI;
        return new ProactiveRunner({
          bindings: deps.bindings as HolosphereChatBindings,
          ops: await coreProactiveOps((deps.holosphere as BotHoloSphere).hs),
          send: (chatId, reply) => ui.sendToGroup(chatId, reply),
          histories: deps.histories as GroupHistories,
          intervalMs: config.chat.proactiveMs,
          reminderGraceMs: config.chat.reminderGraceMs,
          bold: t => `*${t}*`,
          timeZone: config.timeZone,
          log,
        });
      },
      { dependencies: ['holosphere', 'bindings', 'histories', 'ui'] }
    );
    c.validateDependencies();
  }

  async init(): Promise<void> {
    const { config } = this;
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error(
        'ANTHROPIC_API_KEY is not set — the bot cannot understand messages.'
      );
    }
    this.keys = await chatKeys('whatsapp');
    if (!this.keys) {
      throw new Error(
        'NOSTR_DERIVATION_SECRET is not set — WhatsApp members cannot get holon keys.'
      );
    }
    if (config.usePairingCode && !config.phone) {
      throw new Error(
        'WHATSAPP_PHONE is not set — needed for the pairing code.'
      );
    }
    this.register();
    await this.container.initializeAll();
    const ui = await this.container.get<WhatsAppUI>('ui');
    const directory = await this.container.get<GroupDirectory>('directory');
    const tools = await this.container.get<ToolSource>('tools');
    const proactive = await this.container.get<ProactiveRunner>('proactive');
    log.info('Holons tools ready', { count: tools.tools.length });

    this.connection = new WhatsAppConnection({
      authDir: config.authDir,
      phone: config.phone,
      usePairingCode: config.usePairingCode,
      qrFile: config.qrFile,
      log,
      cachedGroupMetadata: async jid =>
        directory.peekRaw(jid) as GroupMetadata | undefined,
      onSocket: sock => {
        this.socket = sock;
        ui.attach(sock as unknown as Parameters<WhatsAppUI['attach']>[0]);
      },
      // Unprompted posts begin once WhatsApp is open (idempotent on reconnects).
      onOpen: () => proactive.start(),
    });
    await this.connection.start();
    log.info('WhatsApp bot started');
  }

  async shutdown(): Promise<void> {
    if (this.container.singletons.has('proactive'))
      (await this.container.get<ProactiveRunner>('proactive')).stop();
    await this.connection?.stop();
    await this.container.shutdown();
  }
}

export type { IncomingMessage };
export default WhatsAppBot;

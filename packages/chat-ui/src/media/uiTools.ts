// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Chat UI tools — declared to the model next to the Holons tools but
 * answered locally, never forwarded to mcp-ui (the pattern of voice-ui's
 * `ui_navigate`). They change no data; they shape the reply.
 *
 * - `attach_picture` shows the picture of a record the turn looked up (or
 *   the photo the member just sent) — only those, see TurnMedia.
 * - `send_qr_code` renders a QR code in-process (the holon's dashboard
 *   link, an invite link) — the Telegram bot's dashboard QR, in any chat.
 */
import QRCode from 'qrcode';
import type { AgentTool, ToolCall, ToolResult } from '@holons/ai-ui';
import type { TurnMedia } from './turnMedia.js';

export const ATTACH_PICTURE = 'attach_picture';
export const SEND_QR_CODE = 'send_qr_code';

/** Longest text a QR code is rendered for. */
export const MAX_QR_TEXT = 1000;

export const attachPictureTool: AgentTool = {
  name: ATTACH_PICTURE,
  description:
    'Show a picture with your reply: the picture of a task, offer, item or other record you ' +
    'looked up with a tool in this turn, or the photo the member just sent. Pass the picture ' +
    "URL exactly as the tool returned it, or the record id. Only pictures from this group's " +
    'holon can be shown. The picture of the one record a reply is about is attached ' +
    'automatically; call this to show a specific one, or several (max 4).',
  inputSchema: {
    type: 'object',
    properties: {
      picture: {
        type: 'string',
        description: 'The picture URL as returned by a tool, or the record id.',
      },
      caption: { type: 'string', description: 'Short caption (optional).' },
    },
    required: ['picture'],
  },
};

export const sendQrCodeTool: AgentTool = {
  name: SEND_QR_CODE,
  description:
    'Send a QR code image of a link or short text with your reply — e.g. the holon dashboard ' +
    'link from the context, so people can open it on their phone.',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The link or text to encode.' },
      caption: { type: 'string', description: 'Short caption (optional).' },
    },
    required: ['text'],
  },
};

export const CHAT_UI_TOOLS: AgentTool[] = [attachPictureTool, sendQrCodeTool];

export function isChatUiTool(name: string): boolean {
  return name === ATTACH_PICTURE || name === SEND_QR_CODE;
}

/** Render text as a PNG QR code. */
export async function renderQrPng(text: string): Promise<Uint8Array> {
  const buf = await QRCode.toBuffer(text, {
    type: 'png',
    width: 512,
    margin: 2,
    errorCorrectionLevel: 'M',
  });
  return new Uint8Array(buf);
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Answer a chat UI tool call against this turn's media. */
export async function runChatUiTool(
  call: ToolCall,
  media: TurnMedia,
  render: (text: string) => Promise<Uint8Array> = renderQrPng
): Promise<ToolResult> {
  const caption = str(call.input.caption) || undefined;
  if (call.name === ATTACH_PICTURE) {
    const res = media.attach(str(call.input.picture), caption);
    return res.ok
      ? {
          id: call.id,
          content: 'Picture attached to your reply.',
          isError: false,
        }
      : { id: call.id, content: `refused: ${res.error}`, isError: true };
  }
  if (call.name === SEND_QR_CODE) {
    const text = str(call.input.text);
    if (!text || text.length > MAX_QR_TEXT)
      return {
        id: call.id,
        content: `refused: give a link or text of 1-${MAX_QR_TEXT} characters`,
        isError: true,
      };
    try {
      const png = await render(text);
      if (!media.addRendered(png, 'image/png', caption))
        return {
          id: call.id,
          content: 'refused: too many images in one reply',
          isError: true,
        };
      return {
        id: call.id,
        content: 'QR code attached to your reply.',
        isError: false,
      };
    } catch (err) {
      return {
        id: call.id,
        content: `error: could not render the QR code (${String(err)})`,
        isError: true,
      };
    }
  }
  return {
    id: call.id,
    content: `refused: unknown UI tool ${call.name}`,
    isError: true,
  };
}

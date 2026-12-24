import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";

import { parseChannelPreviewPage } from "../trip-imports/telegram-channel-preview.js";

export interface TelegramChatVerification {
  chatId: string;
  handle: string;
  chatType: "channel" | "supergroup";
  requesterUserId: string;
  requesterStatus: "creator" | "administrator";
}

interface TelegramChat {
  id: string;
  type: "channel" | "supergroup";
  username: string;
  description?: string;
  restrictedGroupInfo: boolean;
}

/** Server-side Bot API adapter. Client-supplied Telegram IDs and statuses are never accepted. */
@Injectable()
export class TelegramClaimGateway {
  private readonly fetcher: typeof fetch;

  constructor(@Optional() fetcher?: typeof fetch | null) {
    this.fetcher = fetcher ?? fetch;
  }

  async checkPublicCode(handle: string, chatId: string, code: string, expectedType: TelegramChat["type"] = "channel") {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token || !/^[a-z][a-z0-9_]{3,31}$/.test(handle)) {
      throw new ServiceUnavailableException("Проверка Telegram временно недоступна");
    }
    const checkIdentity = async () => {
      const chat = await this.getChat(token, handle);
      if (chat.type !== expectedType || chat.id !== chatId || chat.username !== handle) {
        throw new ForbiddenException("Данные Telegram изменились. Отправьте заявку на ручную проверку.");
      }
      if (chat.type === "supergroup" && !chat.restrictedGroupInfo) {
        throw new ForbiddenException("Не удалось подтвердить, что описание группы могут менять только администраторы. Отправьте заявку на ручную проверку.");
      }
      return chat;
    };
    const chat = await checkIdentity();
    const containsCode = (text: string) => text.split(/[^A-Za-z0-9_-]+/).includes(code);
    if (containsCode(chat.description ?? "")) return "description";
    if (chat.type === "supergroup") {
      throw new BadRequestException("Код не найден в описании группы. Проверьте описание и повторите через несколько секунд.");
    }
    // Only the channel's own visible messages qualify. Ignore forwarded messages and comments.
    try {
      const base = process.env.TELEGRAM_BOT_API_BASE_URL;
      const preview = base && /^http:\/\/127\.0\.0\.1:\d+$/.test(base) ? base : "https://t.me";
      const response = await this.fetcher(`${preview}/s/${handle}`, {
        redirect: "error", signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error();
      const posts = parseChannelPreviewPage(await response.text());
      if (posts.some(post => post.channel.toLowerCase() === handle && !post.forwardedFrom && containsCode(post.text))) {
        await checkIdentity();
        return "post";
      }
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      throw new BadGatewayException("Не удалось прочитать публикации. Добавьте код в описание канала или повторите позже.");
    }
    throw new BadRequestException("Код пока не найден. Проверьте текст и повторите через несколько секунд.");
  }

  async verifyChatAdministrator(handle: string, requesterUserId: string): Promise<TelegramChatVerification> {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const botUserId = token?.split(":", 1)[0];
    if (!token || token === "replace-with-telegram-bot-token" || !botUserId || !/^\d+$/.test(botUserId)) {
      throw new ServiceUnavailableException("Проверка Telegram временно недоступна");
    }

    const chat = await this.getChat(token, handle);
    const [requester, bot] = await Promise.all([
      this.getChatMember(token, chat.id, requesterUserId),
      this.getChatMember(token, chat.id, botUserId),
    ]);
    if (requester.status !== "creator" && requester.status !== "administrator") {
      throw new ForbiddenException("Подтвердить клуб может только владелец или администратор Telegram-канала");
    }
    if (bot.status !== "creator" && bot.status !== "administrator") {
      throw new BadRequestException("Используйте код в описании канала или ручную проверку");
    }
    return {
      chatId: chat.id,
      handle: chat.username,
      chatType: chat.type,
      requesterUserId,
      requesterStatus: requester.status,
    };
  }

  private async getChat(token: string, handle: string): Promise<TelegramChat> {
    const value = await this.call(token, "getChat", { chat_id: /^-?\d+$/.test(handle) ? handle : `@${handle}` });
    if (!isRecord(value) || !isTelegramId(value.id) || typeof value.username !== "string") {
      throw new BadGatewayException("Telegram вернул некорректные данные канала");
    }
    if (value.type !== "channel" && value.type !== "supergroup") {
      throw new BadRequestException("Поддерживаются только Telegram-каналы и подключённые супергруппы");
    }
    return { id: String(value.id), type: value.type, username: value.username.replace(/^@/, "").toLowerCase(),
      restrictedGroupInfo: isRecord(value.permissions) && value.permissions.can_change_info === false,
      description: typeof value.description === "string" ? value.description : undefined };
  }

  private async getChatMember(token: string, chatId: string, userId: string): Promise<{ status: string }> {
    const value = await this.call(token, "getChatMember", { chat_id: chatId, user_id: userId });
    if (!isRecord(value) || typeof value.status !== "string" || !isRecord(value.user) || !isTelegramId(value.user.id)) {
      throw new BadGatewayException("Telegram вернул некорректные данные участника");
    }
    // Prevent an API proxy or malformed response from substituting another user's membership.
    if (String(value.user.id) !== userId) throw new BadGatewayException("Telegram вернул данные другого участника");
    return { status: value.status };
  }

  private async call(token: string, method: string, payload: Record<string, string>): Promise<unknown> {
    let response: Response;
    try {
      const baseUrl = process.env.TELEGRAM_BOT_API_BASE_URL ?? "https://api.telegram.org";
      response = await this.fetcher(`${baseUrl}/bot${token}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new BadGatewayException("Telegram временно недоступен; повторите проверку позже");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new BadGatewayException("Telegram вернул некорректный ответ");
    }
    if (!response.ok || !isRecord(body) || body.ok !== true || !("result" in body)) {
      // Do not expose or log Telegram's full response: it may contain unnecessary personal data.
      throw new BadGatewayException("Не удалось проверить Telegram. Повторите попытку позже");
    }
    return body.result;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTelegramId(value: unknown): value is string | number {
  return typeof value === "string" && /^-?\d+$/.test(value) ||
    typeof value === "number" && Number.isSafeInteger(value);
}

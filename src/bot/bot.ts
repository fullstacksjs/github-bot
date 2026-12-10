import type { I18nFlavor } from "@grammyjs/i18n";
import type { Context, PollingOptions } from "grammy";

import { autoRetry } from "@grammyjs/auto-retry";
import { I18n } from "@grammyjs/i18n";
import { limit } from "@grammyjs/ratelimiter";
import { Bot as GrammyBot } from "grammy";

import { config } from "#config";
import { botLogger } from "#logger";

import type { HelperContext } from "./middleware/helpers.ts";
import type { LoggerContext } from "./middleware/logger.ts";
import type { MarkupContext } from "./middleware/markup.ts";

import { adminCommands } from "./commands/private/group.ts";
import { userCommands } from "./commands/public/group.ts";
import { helpers } from "./middleware/helpers.ts";
import { logger } from "./middleware/logger.ts";
import { markup } from "./middleware/markup.ts";

const defaultChat: AnnounceChat = {
  chatId: config.bot.chatId,
  topicId: config.bot.topicId,
};

/** BotOptions is the constructor options of Bot class */
interface BotOptions {
  /** Telegram bot's token */
  token: string;
  /** Polling options, if polling is enabled */
  polling?: boolean | PollingOptions;
}

interface AnnounceChat {
  /** Numeric id of the chat */
  chatId: number;
  /** Optional. Numeric id of the chat's topic */
  topicId?: number | undefined;
}

type CommandContext<Args> = { args: Args } & { message: { text: string } };

export type BotContext<Args = Record<string, never>> = CommandContext<Args> &
  Context &
  HelperContext &
  I18nFlavor &
  LoggerContext &
  MarkupContext;

/**
 * Bot extends GrammY's Bot by doing the bootstrap steps in constructor level.
 */

export class Bot extends GrammyBot<BotContext> {
  i18n = new I18n<BotContext>({
    defaultLocale: "en",
    directory: "locales",
    fluentBundleOptions: {
      useIsolating: false,
    },
  });
  polling: false | PollingOptions | undefined;

  /**
   * @param options bot options required to make the bot work.
   */
  constructor({ token, polling }: BotOptions) {
    super(token);
    this.polling = polling === true ? {} : polling;
    this.use(markup);
    this.use(logger);
    this.use(helpers);
    this.use(this.i18n);
    // Only rate limit commands: regular group chatter must not count toward (or trigger) the limit.
    this.on(
      "::bot_command",
      limit({
        limit: 10,
        timeFrame: 10_000,
        onLimitExceeded: async (ctx) => {
          await ctx.reply(ctx.t("ratelimiter_onLimitExceeded"), {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
          });
        },
      }),
    );

    this.use(userCommands);

    const isAdmin = (ctx: Context) => ctx.from !== undefined && config.bot.adminIds.includes(ctx.from.id);

    this.filter(isAdmin).use(adminCommands);

    this.api.config.use(autoRetry({ maxRetryAttempts: 2 }));

    this.catch(({ error, ctx }) => {
      botLogger.error({ err: error, updateId: ctx.update.update_id, chatId: ctx.chat?.id }, "unhandled bot error");
    });
  }

  /**
   * Sends the text message to the configured chat.
   *
   * @param text The message to be announced.
   * @param chatId ID of the chat for the message to get announced in. default: `config.bot.chatId`
   * @param topicId ID of the chat topic for the message to get announced in. default: `config.bot.topicId`
   */
  public async announce(text: string, other?: Parameters<typeof this.api.sendMessage>[2], chat = defaultChat) {
    const options = {
      ...(other ?? {}),
      message_thread_id: other?.message_thread_id ?? chat.topicId,
      parse_mode: "HTML" as const,
    } satisfies Parameters<typeof this.api.sendMessage>[2];

    await this.api.sendMessage(chat.chatId, text, options);
  }

  async run() {
    await this.setCommands();

    if (this.polling) {
      this.start(this.polling);
    } else {
      await this.setupWebhook();
    }
  }

  async setCommands() {
    await Promise.all([userCommands.setCommands(this), adminCommands.setCommands(this)]);
  }

  async setupWebhook() {
    if (!config.bot.webhookUrl || !config.bot.webhookSecret)
      throw new Error("Webhook URL and secret must be provided for webhook mode");

    return this.api.setWebhook(config.bot.webhookUrl, {
      allowed_updates: ["message"],
      secret_token: config.bot.webhookSecret,
    });
  }
}

export const bot = new Bot({
  token: config.bot.token,
  polling: config.bot.polling,
});

import { setTimeout as delay } from "node:timers/promises";
import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import { type Channel, type ChannelModel, type ConsumeMessage, connect } from "amqplib";
import { CONFIG, type Config } from "../config.ts";
import { BetsService } from "../services/bets.service.ts";
import { InvalidEvent, parseEvent } from "./event-parser.ts";
import { declareQueues } from "./queue.ts";

const PREFETCH = 10;

/** PostgreSQL rejects the data itself (classes 22 and 23): trying again cannot help. */
function isBadData(e: unknown): boolean {
  return /^2[23]/.test(String((e as { code?: unknown }).code ?? ""));
}

/**
 * Reads bet events from RabbitMQ. An event is acknowledged only after its transaction is committed.
 * An event that can never be processed goes to the dead letter queue. Any other failure, such as a
 * database that is away, returns the event to the queue to be tried again.
 * A lost connection is opened again; the leaderboard works meanwhile.
 */
@Injectable()
export class BetsConsumer implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly log = new Logger(BetsConsumer.name);
  private readonly stop = new AbortController();
  private readonly running = new Set<Promise<void>>();
  private connection: ChannelModel | undefined;
  private channel: Channel | undefined;
  private loop: Promise<void> = Promise.resolve();

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly bets: BetsService,
  ) {}

  isConnected(): boolean {
    return this.channel !== undefined;
  }

  onApplicationBootstrap(): void {
    this.loop = this.keepConsuming();
  }

  /** Runs before the database pool is closed, so the events in work can finish. */
  async beforeApplicationShutdown(): Promise<void> {
    this.stop.abort();
    await this.channel?.cancel("bets").catch(() => {});
    await Promise.allSettled(this.running);
    await this.connection?.close().catch(() => {});
    await this.loop;
  }

  private async keepConsuming(): Promise<void> {
    while (!this.stop.signal.aborted) {
      try {
        await this.consumeUntilClosed();
      } catch (e) {
        this.log.error(`RabbitMQ: ${(e as Error).message}`);
      }
      this.channel = undefined;
      this.connection = undefined;
      await this.pause();
    }
  }

  private async consumeUntilClosed(): Promise<void> {
    const connection = await connect(this.config.rabbitUrl);
    this.connection = connection;
    const closed = new Promise<void>((resolve) => connection.once("close", () => resolve()));
    connection.on("error", (e: Error) => this.log.error(`RabbitMQ connection: ${e.message}`));
    const restart = () => void connection.close().catch(() => {});
    try {
      const channel = await connection.createChannel();
      channel.on("error", (e: Error) => this.log.error(`RabbitMQ channel: ${e.message}`));
      channel.on("close", restart);
      await declareQueues(channel, this.config.queue);
      await channel.prefetch(PREFETCH);
      await channel.consume(
        this.config.queue,
        (message) => {
          if (!message) return restart(); // the queue was deleted
          const work = this.handle(channel, message).finally(() => this.running.delete(work));
          this.running.add(work);
        },
        { consumerTag: "bets" },
      );
      this.channel = channel;
      if (this.stop.signal.aborted) restart();
    } catch (e) {
      restart();
      throw e;
    }
    await closed;
  }

  private async handle(channel: Channel, message: ConsumeMessage): Promise<void> {
    const { type } = message.properties;
    let answer = () => channel.ack(message);
    try {
      await this.bets.apply(parseEvent(type, message.content, this.config.tournament.currencies, new Date()));
    } catch (e) {
      const reason = (e as Error).message;
      if (e instanceof InvalidEvent || isBadData(e)) {
        this.log.warn(
          `event skipped, moved to the dead letter queue: ${reason}; type ${type}, body ${message.content.toString("utf8").slice(0, 500)}`,
        );
        answer = () => channel.nack(message, false, false);
      } else {
        this.log.error(`event will be tried again: ${reason}`);
        await this.pause();
        answer = () => channel.nack(message, false, true);
      }
    }
    try {
      answer();
    } catch {
      // The channel was closed meanwhile. RabbitMQ delivers the event again, and a repeat is harmless.
    }
  }

  private async pause(): Promise<void> {
    await delay(this.config.retryDelayMs, undefined, { signal: this.stop.signal }).catch(() => {});
  }
}

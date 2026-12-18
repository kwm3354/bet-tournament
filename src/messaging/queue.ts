import type { Channel } from "amqplib";

export const deadQueue = (queue: string): string => `${queue}.dead`;

/**
 * Declares the queue and its dead letter queue. The service and the producer both do it, so either
 * may start first.
 *
 * A classic queue on purpose: a quorum queue limits redeliveries by default, and an event would end
 * up in the dead letter queue only because the database was away for a while.
 */
export async function declareQueues(channel: Channel, queue: string): Promise<void> {
  await channel.assertQueue(deadQueue(queue), { durable: true });
  await channel.assertQueue(queue, {
    durable: true,
    deadLetterExchange: "",
    deadLetterRoutingKey: deadQueue(queue),
  });
}

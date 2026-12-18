import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RabbitMQContainer } from "@testcontainers/rabbitmq";

/** One throwaway PostgreSQL and one throwaway RabbitMQ for the whole run. */
export default async function setup() {
  const [postgres, rabbit] = await Promise.all([
    new PostgreSqlContainer("postgres:16-alpine").start(),
    new RabbitMQContainer("rabbitmq:4-management-alpine").start(),
  ]);
  process.env.TEST_DATABASE_URL = postgres.getConnectionUri();
  process.env.TEST_RABBITMQ_URL = rabbit.getAmqpUrl();
  return async () => {
    await Promise.all([postgres.stop(), rabbit.stop()]);
  };
}

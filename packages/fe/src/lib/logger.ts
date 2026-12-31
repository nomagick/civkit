import { ConsoleLogger } from '@civkit/core/logger';

export * from '@civkit/core/logger';

/** Pretty console output, no setup: `logger.info(...)`, or `logger.child({ ... })` for your own. */
export const logger = new ConsoleLogger();

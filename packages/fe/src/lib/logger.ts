import { AsyncService } from './async-service.ts';

const logLevels = {
    FATAL: 'fatal',
    ERROR: 'error',
    WARN: 'warn',
    INFO: 'info',
    DEBUG: 'debug',
    TRACE: 'trace'
} as const;

export type LogLevel = typeof logLevels[keyof typeof logLevels];

/**
 * Where log records end up. The browser counterpart of core's object-mode `Writable`: it receives one
 * structured record per call, e.g. `{ level, message, date, ...bindings, ...objects }`.
 */
export interface LogSink {
    write(record: Record<string, any>): unknown;
}

const LEVEL_ORDER: Record<LogLevel, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

const LEVEL_STYLES: Record<LogLevel, { method: 'error' | 'warn' | 'info' | 'debug'; css: string; }> = {
    fatal: { method: 'error', css: 'color:#fff;background:#c0392b;font-weight:bold' },
    error: { method: 'error', css: 'color:#e74c3c;font-weight:bold' },
    warn: { method: 'warn', css: 'color:#e6a700;font-weight:bold' },
    info: { method: 'info', css: 'color:#2ecc71;font-weight:bold' },
    debug: { method: 'debug', css: 'color:#3498db;font-weight:bold' },
    // console.trace() prints a stack, which is not what a trace-level record means.
    trace: { method: 'debug', css: 'color:#95a5a6;font-weight:bold' },
};

const DIM_CSS = 'color:#7f8c8d';
const MESSAGE_CSS = 'color:#17a2b8';
const RESET_CSS = '';

const META_KEYS = new Set(['level', 'message', 'date']);

function pad(n: number, width = 2) {
    return String(n).padStart(width, '0');
}

function formatTime(d: Date) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * The default sink, pretty-printing to the console like `pino` piped through `pino-pretty`:
 *
 * ```
 * 12:34:56.789 INFO message text   (colored; level-appropriate console method)
 *   ▸ { ...the rest of the record, inspectable, errors with their stacks }
 * ```
 *
 * Records below `minLevel` (default `'info'`, as in pino) are dropped. Records without a level count as info.
 */
export class ConsoleLogSink implements LogSink {
    minLevel: LogLevel;

    constructor(minLevel: LogLevel = 'info') {
        this.minLevel = minLevel;
    }

    write(record: Record<string, any>) {
        const level: LogLevel | undefined = record.level in LEVEL_ORDER ? record.level : undefined;
        if ((level ? LEVEL_ORDER[level] : LEVEL_ORDER.info) < LEVEL_ORDER[this.minLevel]) {
            return false;
        }

        const style = level ? LEVEL_STYLES[level] : { method: 'log' as const, css: DIM_CSS };
        const date = record.date instanceof Date ? record.date : new Date();

        const extras: Record<string, any> = {};
        for (const [k, v] of Object.entries(record)) {
            if (!META_KEYS.has(k)) {
                extras[k] = v;
            }
        }

        const args: unknown[] = [
            `%c${formatTime(date)} %c${(level || 'log').toUpperCase()}%c ${record.message ?? ''}`,
            DIM_CSS, style.css, level === 'error' || level === 'fatal' ? RESET_CSS : MESSAGE_CSS,
        ];
        if (Object.keys(extras).length) {
            args.push(extras);
        }
        console[style.method](...args);

        return true;
    }
}

/**
 * The browser counterpart of `@civkit/core/logger`: structured logging with child loggers.
 *
 * Differences from core: records go to a `LogSink` (a pretty console sink by default) instead of a Node stream,
 * bindings start empty (no pid/host in a browser), and there is no async trace context.
 */
export abstract class AbstractLogger extends AsyncService {
    _targetSink!: LogSink;

    bindings: Record<string, any> = {};

    constructor(...whatever: any[]) {
        super(...whatever);
    }

    override init(sink?: LogSink) {
        this._targetSink = sink || new ConsoleLogSink();
    }

    log(...args: any[]) {
        const texts: string[] = [];
        const objects: object[] = [this.bindings];

        let errCounter = 0;
        for (const x of args) {
            if (!x) {
                continue;
            }
            if (typeof x === 'string') {
                texts.push(x);
            } else {
                if (x instanceof Error) {
                    objects.push({ [`err${errCounter || ''}`]: x });
                    errCounter++;
                }
                objects.push(x);
            }
        }

        return this._targetSink.write(Object.assign({ message: texts.join(' '), date: new Date() }, ...objects));
    }

    child(bindings: object) {
        const childLogger = Object.create(this) as this;

        childLogger.bindings = Object.assign({}, this.bindings, bindings);

        return childLogger;
    }
}

for (const level of Object.values(logLevels)) {
    AbstractLogger.prototype[level] = function (...args: any[]) {
        return this.log({ level }, ...args);
    };
}

/**
 * A ready-to-use logger: pretty console output, no setup. Use it directly through the shared `logger` instance,
 * or `new ConsoleLogger()` / `logger.child({ ... })` for your own.
 */
export class ConsoleLogger extends AbstractLogger {
    override init(sink?: LogSink) {
        super.init(sink);
        this.emit('ready');
    }

    constructor(...whatever: any[]) {
        super(...whatever);
        this.init();
    }
}

export const logger = new ConsoleLogger();

export interface LoggerInterface {
    error(message: string, ...args: any[]): void;
    error(obj: unknown, message?: string, ...args: any[]): void;

    warn(message: string, ...args: any[]): void;
    warn(obj: unknown, message?: string, ...args: any[]): void;

    info(message: string, ...args: any[]): void;
    info(obj: unknown, message?: string, ...args: any[]): void;

    debug(message: string, ...args: any[]): void;
    debug(obj: unknown, message?: string, ...args: any[]): void;

    fatal(message: string, ...args: any[]): void;
    fatal(obj: unknown, message?: string, ...args: any[]): void;

    trace(message: string, ...args: any[]): void;
    trace(obj: unknown, message?: string, ...args: any[]): void;

    log(message: string, ...args: any[]): void;
    log(obj: unknown, message?: string, ...args: any[]): void;

    child(binding: object): LoggerInterface;
}

export interface AbstractLogger extends LoggerInterface { }

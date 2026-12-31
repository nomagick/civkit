import { Also, Coercible, Prop, autoConstructor } from './coercible';

/**
 * `ApplicationError`, the base of application errors on servers and in browsers, and `@StatusCode()` to declare one.
 * The error classes and their codes are `@civkit/rpc`'s and `@civkit/fe`'s; rpc also adds `[RPC_MARSHAL]()` here.
 */

/** Where an object keeps its transfer-protocol metadata (HTTP code, headers...): `@civkit/rpc` reads it. */
export const RPC_TRANSFER_PROTOCOL_META_SYMBOL = Symbol('RPC transfer protocol metas');

const keyExcept = new Set(['status', 'stack', 'message', 'name', 'readableMessage']);

function codeOfStatus(status: number) {
    return status > 1000 ? parseInt(`${status}`.substring(0, 3), 10) : status;
}

export function StatusCode(status: number) {
    // Abstract classes included: a base error class can set the code its subclasses share.
    return function statusCodeDecorator<T extends abstract new (...args: any[]) => ApplicationError>(tgt: T) {
        const code = codeOfStatus(status);
        Object.defineProperty(tgt.prototype, 'status', {
            value: status,
            writable: true,
            enumerable: true,
            configurable: true
        });
        Object.defineProperty(tgt.prototype, 'code', {
            value: code,
            writable: true,
            enumerable: true,
            configurable: true
        });

        Prop({
            type: String,
            desc: 'Name of the error class',
            default: tgt.name,
            required: true,
            openapi: { omitted: true }
        })(tgt.prototype, 'name');

        Prop({
            type: Number,
            desc: 'Expect HTTP response codes',
            default: code,
            required: true,
        })(tgt.prototype, 'code');

        Prop({
            type: Number,
            desc: 'Application status code for the error in extension to HTTP status codes',
            default: status,
            required: true,
        })(tgt.prototype, 'status');

        return;
    };
}

@Also({
    dictOf: Object
})
@StatusCode(50000)
export class ApplicationError extends Error implements Coercible {
    static from(input: string | object) {
        let _input = input;
        if (typeof input === 'string') {
            _input = { message: input };
        }
        let instance = autoConstructor.call(this, _input) as ApplicationError;
        if (typeof instance !== 'object' || instance === null) {
            instance = new this(`${input}`);
        }
        if (typeof _input === 'object' && _input && Reflect.has(_input, 'status') && !Reflect.has(_input, 'code')) {
            instance.code = codeOfStatus(instance.status);
        }

        if ('captureStackTrace' in Error) {
            (Error as any).captureStackTrace(instance, this.from);
        }
        instance._fixStack();

        return instance;
    }

    protected get [RPC_TRANSFER_PROTOCOL_META_SYMBOL]() {
        return {
            code: this.code,
            status: this.status,
            contentType: 'application/json',
        };
    }

    @Prop({
        required: true
    })
    override name: string;

    @Prop({
        required: true
    })
    override message: string;

    @Prop({
        openapi: { omitted: true }
    })
    override stack!: string;

    @Prop({
        type: Number,
        required: true
    })
    code!: string | number;

    @Prop({
        required: true
    })
    status!: number;

    @Prop()
    readableMessage: string;

    @Prop({
        openapi: { omitted: true }
    })
    override cause?: unknown;

    [k: string]: any;

    get error() {
        return this.cause as any;
    }

    set error(err: Error | undefined) {
        this.cause = err;
    }

    get err() {
        return this.cause as any;
    }

    set err(err: Error | undefined) {
        this.cause = err;
    }

    constructor(detail?: any) {
        super();
        this.name = Object.getPrototypeOf(this).constructor.name;
        this.message = `${this.status}`;

        if (typeof detail === 'object') {
            if (detail instanceof Error) {
                this.error = detail;
            }
            Object.assign(this, detail || {});

        } else if (typeof detail === 'string') {
            this.message = detail;
        }

        if (this.hasOwnProperty('status')) {
            this.code = codeOfStatus(this.status);
        }

        if (typeof detail === 'object' && detail?.readableMessage) {
            this.readableMessage = `${this.name}: ${detail.readableMessage}`;
        } else {
            this.readableMessage = `${this.name}: ${this.message}`;
        }

        this._fixStack();
    }

    _fixStack() {
        if ((typeof (this.cause as any)?.stack === 'string') && this.stack) {
            const message_lines = (this.message.match(/\n/g) || []).length + 1;
            this.stack = this.stack.split('\n').slice(0, message_lines + 1).join('\n') +
                '\n\nWhich was derived from:\n\n' +
                (this.cause as Error).stack;
        }
    }

    override toString() {
        return `${this.name}: ${this.status}; ${this.message || JSON.stringify(this.detail)}`;
    }

    get detail() {
        const ownProps = Object.getOwnPropertyNames(this);

        const r: any = {};

        for (const k of ownProps) {
            if (keyExcept.has(k)) {
                continue;
            }
            r[k] = this[k];
        }

        return r;
    }

    toObject() {
        // `process` only exists on Node.js: read through globalThis, so this also type-checks for browsers.
        const env = (globalThis as { process?: { env?: Record<string, string | undefined>; }; }).process?.env;
        if (env?.NODE_ENV?.toLowerCase().includes('dev')) {
            return {
                ...this.detail,
                code: this.code,
                name: this.name,
                status: this.status,
                message: this.message,
                readableMessage: this.readableMessage,
                stack: this.stack
            };
        }

        return {
            ...this.detail,
            code: this.code,
            name: this.name,
            status: this.status,
            message: this.message,
            readableMessage: this.readableMessage,
        };
    }

    toJSON() {
        return this.toObject();
    }
}

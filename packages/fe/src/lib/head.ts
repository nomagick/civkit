import { deferred } from '@civkit/core/decorators/per-tick';

const DOCUMENT_HEAD = Symbol.for('civkit:documentHead');

/** The attributes of a `<meta>` or a `<link>`, by name. */
export type HeadAttributes = Record<string, string>;

export interface HeadTags {
    title?: string;
    meta?: HeadAttributes[];
    link?: HeadAttributes[];
}

/** What one owner, a component most often, asks of the document's head: see `DocumentHead.claim()`. */
export class HeadClaim implements Disposable, EventListenerObject {
    readonly head: DocumentHead;
    protected _tags: HeadTags;

    constructor(head: DocumentHead, tags: HeadTags) {
        this.head = head;
        this._tags = tags;
    }

    get tags(): HeadTags {
        return this._tags;
    }

    /** Replaces what the claim asks for, and the head follows. */
    set tags(tags: HeadTags) {
        this._tags = tags;
        if (this.head.claims.includes(this)) {
            this.head.render();
        }
    }

    /** EventListenerObject: the `signal` given to `claim()` aborted. */
    handleEvent() {
        this[Symbol.dispose]();
    }

    /** Withdraws the claim: what it set goes back to what the claims left, or to the page's own. */
    [Symbol.dispose]() {
        const idx = this.head.claims.indexOf(this);
        if (idx < 0) {
            return;
        }
        this.head.claims.splice(idx, 1);
        this.head.render();
    }
}

/**
 * The document's title, as the last claim that sets one asks, and the `<meta>` and `<link>` elements of every claim,
 * added to the head and made anew at each change. The page's own elements are left as they are.
 */
export class DocumentHead {
    /** In the order they were made. */
    readonly claims: HeadClaim[] = [];

    /** The elements made for the claims. */
    protected created: Element[] = [];
    /** The page's own title, while a claim sets it. */
    protected ownTitle?: string;

    /**
     * Applies `tags` until the claim is disposed, or `signal` aborts: a component gives its `_signal`. A component kept
     * off screen to be shown again (a route's `reuse`) claims in its `connectedCallback()` and disposes the claim in its
     * `disconnectedCallback()` instead, so that it is the last one again once back.
     */
    claim(tags: HeadTags, options: { signal?: AbortSignal; } = {}) {
        const claim = new HeadClaim(this, tags);
        if (options.signal?.aborted) {
            return claim;
        }
        options.signal?.addEventListener('abort', claim, { once: true });
        this.claims.push(claim);
        this.render();

        return claim;
    }

    @deferred
    render() {
        for (const el of this.created) {
            el.remove();
        }
        this.created = [];

        let title: string | undefined;
        for (const claim of this.claims) {
            if (claim.tags.title !== undefined) {
                title = claim.tags.title;
            }
            for (const attrs of claim.tags.meta ?? []) {
                const el = document.createElement('meta');
                for (const [name, value] of Object.entries(attrs)) {
                    el.setAttribute(name, value);
                }
                this.created.push(el);
            }
            for (const attrs of claim.tags.link ?? []) {
                const el = document.createElement('link');
                for (const [name, value] of Object.entries(attrs)) {
                    el.setAttribute(name, value);
                }
                this.created.push(el);
            }
        }
        document.head.append(...this.created);

        if (title !== undefined) {
            this.ownTitle ??= document.title;
            if (document.title !== title) {
                document.title = title;
            }
        } else if (this.ownTitle !== undefined) {
            document.title = this.ownTitle;
            this.ownTitle = undefined;
        }
    }
}

/** The document's head. Kept on `document.head`, so two copies of this module share it. */
export const documentHead: DocumentHead = Reflect.get(document.head, DOCUMENT_HEAD) ?? new DocumentHead();

if (!Reflect.has(document.head, DOCUMENT_HEAD)) {
    Reflect.set(document.head, DOCUMENT_HEAD, documentHead);
}

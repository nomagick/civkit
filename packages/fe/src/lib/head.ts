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
 * The title, and the `<meta>` and `<link>` elements between two comments in the head, as its claims ask: made anew at
 * each change. For the same tag, the claim made last wins; withdrawn, the one before it applies again, and at last the
 * page's own title. The same tag is:
 * - `<meta>`: the same `charset`, `name`, `property`, `http-equiv` or `itemprop`;
 * - `<link>`: `rel="canonical"`, or the same `rel` and `href`.
 *
 * Other `<meta>` and `<link>` are added as they are. The page's own elements are left as they are.
 */
export class DocumentHead {
    readonly element: HTMLHeadElement;

    /** In the order they were made. */
    readonly claims: HeadClaim[] = [];

    /** The elements of the claims are between these. */
    protected start: Comment;
    protected end: Comment;
    /** The page's own title, while a claim sets it. */
    protected ownTitle?: string;

    constructor(element: HTMLHeadElement) {
        this.element = element;
        this.start = element.ownerDocument.createComment(' civkit:head ');
        this.end = element.ownerDocument.createComment(' /civkit:head ');
    }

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

    /** Brings the elements to what the claims ask for; called on each change. */
    render() {
        let title: string | undefined;
        const wanted = new Map<string, [tag: 'meta' | 'link', attrs: HeadAttributes]>();
        for (const [i, claim] of this.claims.entries()) {
            if (claim.tags.title !== undefined) {
                title = claim.tags.title;
            }
            for (const tag of ['meta', 'link'] as const) {
                for (const [j, attrs] of (claim.tags[tag] ?? []).entries()) {
                    wanted.set(keyOf(tag, attrs) ?? `${tag}\n#${i}\n${j}`, [tag, attrs]);
                }
            }
        }

        const doc = this.element.ownerDocument;
        if (title !== undefined) {
            this.ownTitle ??= doc.title;
            if (doc.title !== title) {
                doc.title = title;
            }
        } else if (this.ownTitle !== undefined) {
            doc.title = this.ownTitle;
            this.ownTitle = undefined;
        }

        if (!this.start.isConnected) {
            this.element.append(this.start, this.end);
        }
        while (this.start.nextSibling && this.start.nextSibling !== this.end) {
            this.start.nextSibling.remove();
        }
        for (const [tag, attrs] of wanted.values()) {
            const el = doc.createElement(tag);
            for (const [name, value] of Object.entries(attrs)) {
                el.setAttribute(name, value);
            }
            this.end.before(el);
        }
    }
}

function keyOf(tag: 'meta' | 'link', attrs: HeadAttributes): string | undefined {
    if (tag === 'meta') {
        if (attrs.charset !== undefined) {
            return 'meta\ncharset';
        }
        for (const name of ['name', 'property', 'http-equiv', 'itemprop']) {
            if (attrs[name] !== undefined) {
                return `meta\n${name}\n${attrs[name]}`;
            }
        }

        return undefined;
    }
    const rel = attrs.rel?.toLowerCase();
    if (rel === undefined) {
        return undefined;
    }

    return rel === 'canonical' ? 'link\ncanonical' : `link\n${rel}\n${attrs.href ?? ''}`;
}

/** The document's head. Kept on `document.head`, so two copies of this module share it. */
export const documentHead: DocumentHead = Reflect.get(document.head, DOCUMENT_HEAD) ?? new DocumentHead(document.head);

if (!Reflect.has(document.head, DOCUMENT_HEAD)) {
    Reflect.set(document.head, DOCUMENT_HEAD, documentHead);
}

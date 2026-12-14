// Just enough XML for S3 responses: elements and text (attributes, comments and processing instructions are skipped).

export class XmlNode {
    children: XmlNode[] = [];
    text = '';

    constructor(public name: string) { }

    /** First child element with this (local) name. */
    child(name: string): XmlNode | undefined {
        return this.children.find((x) => x.name === name);
    }

    all(name: string): XmlNode[] {
        return this.children.filter((x) => x.name === name);
    }

    /** Text of the first child element with this name. */
    get(name: string): string | undefined {
        return this.child(name)?.text;
    }
}

const ENTITIES: Record<string, string> = { quot: '"', apos: '\'', lt: '<', gt: '>', amp: '&' };

export function unescapeXml(s: string) {
    return s.replace(/&(?:(quot|apos|lt|gt|amp)|#(x[0-9a-fA-F]+|\d+));/g, (m, named, num) => {
        if (named) {
            return ENTITIES[named];
        }
        const cp = num[0] === 'x' ? parseInt(num.slice(1), 16) : parseInt(num, 10);

        return cp <= 0x10FFFF ? String.fromCodePoint(cp) : m;
    });
}

export function escapeXml(s: string) {
    return s.replace(/[&<>"']/g, (c) => `&${({ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', '\'': 'apos' } as Record<string, string>)[c]};`);
}

const TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<[?!][\s\S]*?>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)[^>]*?(\/?)>|([^<]+)/g;

/** Parses a document and returns its root element. */
export function parseXml(input: string): XmlNode {
    const root = new XmlNode('#document');
    const stack = [root];
    let m: RegExpExecArray | null;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(input))) {
        const top = stack[stack.length - 1];
        const [, cdata, close, open, selfClose, text] = m;
        if (cdata !== undefined) {
            top.text += cdata;
        } else if (close !== undefined) {
            if (stack.length > 1) {
                stack.pop();
            }
        } else if (open !== undefined) {
            const node = new XmlNode(open.slice(open.indexOf(':') + 1));
            top.children.push(node);
            if (!selfClose) {
                stack.push(node);
            }
        } else if (text !== undefined) {
            top.text += unescapeXml(text);
        }
    }

    const doc = root.children[0];
    if (!doc) {
        throw new SyntaxError('Not an XML document');
    }

    return doc;
}

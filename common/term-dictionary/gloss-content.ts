import { isRecord } from '@project/common/term-dictionary/format';
import type { DefinitionGloss } from '@project/common/term-dictionary/lookup';

export const contentKind = (node: Record<string, unknown>) => (isRecord(node.data) ? node.data.content : undefined);

// WTY's grammatical labels; topic, register, usage and archaism labels say when a meaning applies, so they stay.
const grammarLabels = new Set(['grammar', 'number', 'partOfSpeech', 'transitivity', 'definiteness', 'morphology']);

/** Grammar and etymology sections and grammatical labels, which the word card hides unless asked. */
export const isDictionaryDetail = (node: Record<string, unknown>) => {
    const kind = contentKind(node);
    if (kind === 'tag') {
        const category = isRecord(node.data) ? node.data.category : undefined;
        return typeof category === 'string' && (grammarLabels.has(category) || category.startsWith('gender'));
    }
    return typeof kind === 'string' && /^(?:details-entry-)?(?:etymology|grammar)(?:$|-)/i.test(kind);
};

export function isUsageNote(node: Record<string, unknown>): boolean {
    const first = Array.isArray(node.content) ? node.content[0] : node.content;
    return node.tag === 'li' && typeof first === 'string' && /^(?:note|opmerking):/i.test(first.trim());
}

// WTY puts subsenses in an unmarked list directly inside the parent sense.
function splitSubSenses(item: Record<string, unknown>, depth: number): Record<string, unknown>[] {
    if (depth >= 32 || !Array.isArray(item.content)) return [item];
    const main: unknown[] = [];
    const nested: Record<string, unknown>[] = [];
    for (const part of item.content) {
        if (isRecord(part) && part.tag === 'ul' && Array.isArray(part.content)) {
            const items = part.content.filter((child) => isRecord(child) && child.tag === 'li');
            if (items.length > 0) {
                const notes = items.filter(isUsageNote);
                if (notes.length > 0) main.push({ ...part, content: notes });
                for (const child of items) {
                    if (!isUsageNote(child)) nested.push(...splitSubSenses(child, depth + 1));
                }
                continue;
            }
        }
        main.push(part);
    }
    if (nested.length === 0) return [item];
    return main.length > 0 ? [{ ...item, content: main }, ...nested] : nested;
}

/** Split WTY's marked sense list, keeping the surrounding attribution and each sense's own examples. */
function splitSenseList(content: unknown, depth = 0): unknown[] {
    if (depth >= 32) return [content];
    if (Array.isArray(content)) {
        for (const [index, node] of content.entries()) {
            const parts = splitSenseList(node, depth + 1);
            if (parts.length > 1) {
                return parts.map((part) => [...content.slice(0, index), part, ...content.slice(index + 1)]);
            }
        }
    } else if (isRecord(content)) {
        if (content.tag === 'ol' && contentKind(content) === 'glosses' && Array.isArray(content.content)) {
            const items = content.content.filter((item) => isRecord(item) && item.tag === 'li');
            const senses = items.flatMap((item) => splitSubSenses(item, depth + 1));
            if (senses.length > 1) return senses.map((item) => ({ ...content, content: [item] }));
        }
        if (content.tag === 'div') {
            return splitSenseList(content.content, depth + 1).map((part) => ({ ...content, content: part }));
        }
    }
    return [content];
}

export const splitGloss = (gloss: DefinitionGloss): DefinitionGloss[] =>
    typeof gloss === 'string' || gloss.type === 'text'
        ? [gloss]
        : splitSenseList(gloss.content).map((content) => ({ ...gloss, content }));

/** Read definition text and source-language examples separately. Ignore labels, translations and attribution. */
export function contextText(gloss: DefinitionGloss): { definition: string; examples: string[] } {
    if (typeof gloss === 'string' || gloss.type === 'text') {
        return { definition: typeof gloss === 'string' ? gloss : gloss.text, examples: [] };
    }
    const examples: string[] = [];
    const read = (content: unknown, depth: number): string => {
        if (typeof content === 'string') return content;
        if (depth >= 32) return '';
        if (Array.isArray(content)) return content.map((node) => read(node, depth + 1)).join(' ');
        if (!isRecord(content) || isDictionaryDetail(content) || isUsageNote(content)) return '';
        const kind = contentKind(content);
        if (kind === 'tags') return '';
        if (kind === 'example-sentence-a') {
            examples.push(read(content.content, depth + 1));
            return '';
        }
        if (
            kind === 'example-sentence-b' ||
            kind === 'example-sentence-c' ||
            kind === 'preamble' ||
            kind === 'backlink' ||
            kind === 'related-words' ||
            kind === 'attribution' ||
            content.tag === 'summary'
        ) {
            return '';
        }
        return read(content.content, depth + 1);
    };
    return { definition: read(gloss.content, 0), examples };
}

export interface GlossMetadata {
    readonly obsolete: boolean;
    readonly datedOrRare: boolean;
    readonly nonStandard: boolean;
    readonly boilerplate: boolean;
    readonly idiom: boolean;
    readonly leadText: string;
}

const ARCH_OBSOLETE = /\b(?:obs|obsolete|arch|archaic)\b/i;
const ARCH_DATED_OR_RARE = /\b(?:dated|hist|historical|rare|veralt|veraltet)\b/i;
const REG_NON_STANDARD =
    /\b(?:dialect|dialectal|vern|vernacular|sl|slang|vulg|vulgar|pej|pejorative|derog|derogatory)\b/i;
const REG_IDIOM = /\b(?:idio|idiom|idiomatic|fig|figurative|figuratively)\b/i;
const BOILERPLATE_GLOSS = /^Used other than figuratively or idiomatically:\s*see\b/i;
const EXTRA_GLOSS_CONTENT = new Set(['preamble', 'tags', 'backlink', 'attribution', 'related-words']);
const SAFE_OR_TEXT_TAGS = new Set([
    'a',
    'br',
    'ruby',
    'rt',
    'rp',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'td',
    'th',
    'span',
    'div',
    'ol',
    'ul',
    'li',
    'details',
    'summary',
]);

export function leadingGlossText(gloss: DefinitionGloss, maxLen = 96): string {
    if (maxLen <= 0) return '';
    if (typeof gloss === 'string' || gloss.type === 'text') {
        return (typeof gloss === 'string' ? gloss : gloss.text).trim().replace(/\s+/g, ' ').slice(0, maxLen);
    }
    const parts: string[] = [];
    let len = 0;
    const walk = (node: unknown, depth: number): void => {
        if (len >= maxLen || depth >= 32 || node === null || node === undefined) return;
        if (typeof node === 'string') {
            parts.push(node);
            len += node.trim().replace(/\s+/g, ' ').length;
            return;
        }
        if (Array.isArray(node)) {
            for (const child of node) {
                walk(child, depth + 1);
                if (len >= maxLen) return;
            }
            return;
        }
        if (!isRecord(node) || node.tag === 'details' || isUsageNote(node)) return;
        if (typeof node.tag !== 'string' || !SAFE_OR_TEXT_TAGS.has(node.tag)) return;
        const kind = contentKind(node);
        if (typeof kind === 'string' && EXTRA_GLOSS_CONTENT.has(kind)) return;
        if (node.tag !== 'a') parts.push(' ');
        walk(node.content, depth + 1);
        if (node.tag !== 'a') parts.push(' ');
    };
    walk(gloss.content, 0);
    return parts.join('').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function plainText(content: unknown, depth = 0): string {
    if (typeof content === 'string') return content;
    if (depth >= 16) return '';
    if (Array.isArray(content)) return content.map((child) => plainText(child, depth + 1)).join(' ');
    if (isRecord(content) && 'content' in content) return plainText(content.content, depth + 1);
    return '';
}

export function extractGlossMetadata(gloss: DefinitionGloss): GlossMetadata {
    if (typeof gloss === 'string' || gloss.type === 'text') {
        const text = (typeof gloss === 'string' ? gloss : gloss.text).trim();
        return {
            obsolete: false,
            datedOrRare: false,
            nonStandard: false,
            boilerplate: BOILERPLATE_GLOSS.test(text),
            idiom: false,
            leadText: text.slice(0, 96),
        };
    }
    const root = { obsolete: false, substantive: false };
    let meaningCount = 0;
    let modernMeaning = false;
    let datedOrRare = false;
    let nonStandard = false;
    let idiom = false;
    let leadText = '';

    const walk = (node: unknown, depth: number, meaning: typeof root): void => {
        if (depth >= 32 || node === null || node === undefined) return;
        if (typeof node === 'string') {
            const trimmed = node.trim();
            if (trimmed) {
                meaning.substantive = true;
                if (leadText.length < 96) leadText = (leadText ? leadText + ' ' + trimmed : trimmed).slice(0, 96);
            }
            return;
        }
        if (Array.isArray(node)) {
            for (const child of node) walk(child, depth + 1, meaning);
            return;
        }
        if (!isRecord(node) || isDictionaryDetail(node) || isUsageNote(node)) return;
        const kind = contentKind(node);
        if (
            node.tag === 'details' ||
            node.tag === 'summary' ||
            kind === 'preamble' ||
            kind === 'related-words' ||
            kind === 'backlink' ||
            kind === 'attribution' ||
            (typeof kind === 'string' && kind.startsWith('example-sentence'))
        ) {
            return;
        }
        if (kind === 'tag' && isRecord(node.data)) {
            const category = typeof node.data.category === 'string' ? node.data.category : '';
            const label = plainText(node.content).trim();
            const title = typeof node.title === 'string' ? node.title.trim() : '';
            const combined = title && title !== label ? `${label} ${title}` : label || title;
            if (category === 'archaism') {
                if (ARCH_OBSOLETE.test(combined)) meaning.obsolete = true;
                if (ARCH_DATED_OR_RARE.test(combined)) datedOrRare = true;
            } else if (category === 'register' || category === 'usage') {
                if (REG_NON_STANDARD.test(combined)) nonStandard = true;
                if (REG_IDIOM.test(combined)) idiom = true;
            }
            return;
        }
        if (node.tag === 'li') {
            const item = { obsolete: false, substantive: false };
            walk(node.content, depth + 1, item);
            if (item.substantive) {
                meaningCount++;
                if (!item.obsolete) modernMeaning = true;
            }
        } else {
            walk(node.content, depth + 1, meaning);
        }
    };

    walk(gloss.content, 0, root);
    return {
        obsolete: meaningCount ? !modernMeaning : root.obsolete,
        datedOrRare,
        nonStandard,
        boilerplate: BOILERPLATE_GLOSS.test(leadText),
        idiom,
        leadText,
    };
}

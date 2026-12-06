import {
    livingSubtitleCueWords,
    livingSubtitleWords,
} from '@project/common/living-subtitle/living-subtitle-controller';
import type { LivingSubtitleWord, SubtitleGesture } from '@project/common/living-subtitle/living-subtitle-controller';
import { ASB_I_PLUS_ONE_ATTRIBUTE, ASB_TOKEN_START_ATTRIBUTE } from '@project/common/annotations/dom-annotations';
import { removeSubtitleHtml } from '@project/common/util';

export interface DomWord {
    readonly range: Range;
    readonly start: number;
    readonly end: number;
    /** Index into livingSubtitleCueWords(cue.text), when the rendered word matches one. */
    readonly modelIndex?: number;
}

/**
 * Maps the rendered subtitle text back to the cue's words without changing the subtitle DOM. With hover-only
 * annotations the cue holds two copies of the sentence (plain and annotated, CSS shows one); each copy is matched on
 * its own, so both get the full set of word indexes.
 */
export const domWords = (element: HTMLElement, cueText: string): DomWord[] => {
    const copies = element.querySelectorAll<HTMLElement>(
        ':scope > .asbplayer-subtitle-text, :scope > .asbplayer-subtitle-rich'
    );
    return (copies.length > 0 ? [...copies] : [element]).flatMap((copy) => copyWords(copy, cueText));
};

const copyWords = (element: HTMLElement, cueText: string): DomWord[] => {
    const nodes: { node: Text; start: number }[] = [];
    let text = '';
    const appendText = (parent: Node) => {
        for (const child of parent.childNodes) {
            if (child instanceof Text && child.length) {
                nodes.push({ node: child, start: text.length });
                text += child.data;
            } else if (child instanceof Element) {
                if (child.matches('br')) text += '\n';
                else if (!child.matches('rt, rp')) appendText(child);
            }
        }
    };
    appendText(element);
    const position = (offset: number, end: boolean) => {
        const entry = nodes.findLast((n) => (end ? n.start < offset : n.start <= offset)) ?? nodes[0];
        return [entry.node, offset - entry.start] as const;
    };
    const model = livingSubtitleCueWords(cueText);
    let next = 0;
    return livingSubtitleWords(text).map((word) => {
        const range = document.createRange();
        range.setStart(...position(word.start, false));
        range.setEnd(...position(word.end, true));
        const match = model.findIndex((candidate, index) => index >= next && candidate.text === word.text);
        if (match >= 0) next = match + 1;
        return { range, start: word.start, end: word.end, modelIndex: match >= 0 ? match : undefined };
    });
};

const caretPoint = (element: HTMLElement, x: number, y: number): { node: Node; offset: number } | undefined => {
    const caret = document.caretPositionFromPoint?.(x, y);
    const node = caret?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer;
    const offset = caret?.offset ?? document.caretRangeFromPoint?.(x, y)?.startOffset;
    return node && offset !== undefined && element.contains(node) ? { node, offset } : undefined;
};

const annotatedWordAt = (element: HTMLElement, cueText: string, target: Element) => {
    const cue = target.closest(`[${ASB_I_PLUS_ONE_ATTRIBUTE}][${ASB_TOKEN_START_ATTRIBUTE}]`);
    if (cue && element.contains(cue)) {
        const start = Number(cue.getAttribute(ASB_TOKEN_START_ATTRIBUTE));
        const text = removeSubtitleHtml(cue.innerHTML);
        if (text && removeSubtitleHtml(cueText).slice(start, start + text.length) === text) {
            return { start, end: start + text.length, text: text.normalize('NFC') };
        }
    }
};

/** Keep the completed drag available to copy until the learner starts a new selection. */
export const subtitleGestureAt = (
    element: HTMLElement,
    cueText: string,
    target: Element,
    event: MouseEvent
): SubtitleGesture | undefined => {
    if (event.button !== 0) return;
    const selection = window.getSelection();
    if (event.type === 'mousedown') {
        if (event.shiftKey) return;
        if (
            selection &&
            !selection.isCollapsed &&
            element.contains(selection.anchorNode) &&
            element.contains(selection.focusNode)
        ) {
            selection.removeAllRanges();
        }
        return { kind: 'start' };
    }
    const words = livingSubtitleCueWords(cueText);
    if (event.type === 'mouseup') {
        if (event.shiftKey || !selection?.rangeCount || selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        const copy = target.closest<HTMLElement>('.asbplayer-subtitle-rich, .asbplayer-subtitle-text') ?? element;
        if (!element.contains(copy) || !copy.contains(range.commonAncestorContainer)) return;
        const selected = domWords(copy, cueText).flatMap((word) =>
            word.modelIndex !== undefined &&
            word.range.compareBoundaryPoints(Range.START_TO_END, range) > 0 &&
            word.range.compareBoundaryPoints(Range.END_TO_START, range) < 0
                ? [words[word.modelIndex]]
                : []
        );
        if (selected.length < 2) return;
        const first = selected[0];
        const last = selected[selected.length - 1];
        const backwards = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
        return { kind: 'drag', anchor: backwards ? last : first, end: backwards ? first : last };
    }

    if (!event.shiftKey && selection && !selection.isCollapsed) return;
    const caret = caretPoint(element, event.clientX, event.clientY);
    const index =
        caret &&
        domWords(element, cueText).find((w) => w.range.comparePoint(caret.node, caret.offset) === 0)?.modelIndex;
    const endpoint = index === undefined ? undefined : words[index];
    if (event.shiftKey) return endpoint && { kind: 'extend', end: endpoint };
    const word = annotatedWordAt(element, cueText, target) ?? endpoint;
    return word && { kind: 'click', word, anchor: endpoint };
};

export const subtitleWordRanges = (element: HTMLElement, cueText: string, word: LivingSubtitleWord): Range[] => {
    const words = livingSubtitleCueWords(cueText);
    return domWords(element, cueText).flatMap(({ range, modelIndex }) => {
        const match = modelIndex === undefined ? undefined : words[modelIndex];
        return match && match.start < word.end && match.end > word.start ? [range] : [];
    });
};

export const highlightSubtitleWord = (element: HTMLElement, ranges: readonly Range[]) => {
    const registry = globalThis.CSS?.highlights;
    if (!ranges.length || !registry || typeof Highlight === 'undefined') return;
    const name = 'asbplayer-living-subtitle-word';
    const highlight = registry.get(name) ?? new Highlight();
    for (const range of ranges) highlight.add(range);
    registry.set(name, highlight);
    element.classList.add('asb-word-card-highlight');
    return () => {
        element.classList.remove('asb-word-card-highlight');
        for (const range of ranges) highlight.delete(range);
        if (highlight.size === 0 && registry.get(name) === highlight) registry.delete(name);
    };
};

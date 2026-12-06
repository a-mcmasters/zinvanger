import { CLOSED_CLASS_PRONDET, NON_NOMINAL_NEIGHBORS } from '@project/common/term-dictionary/dutch-context-lexicon';
import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { RowsOf } from '@project/common/term-dictionary/form-resolver';
import type { TermRow, Word } from '@project/common/term-dictionary/lookup';
import {
    analyzeNeighborRedirect,
    parseDefinitionPos,
    rowHasModernDefinition,
} from '@project/common/term-dictionary/wty-metadata';

export interface NeighborClass {
    readonly isNominal: boolean;
    readonly isPreNominalAdj: boolean;
}

function classifyRows(form: string, rows: readonly TermRow[], allowInflectedAdj: boolean): NeighborClass {
    let hasOwnNoun = false;
    let hasOwnAdj = false;
    let hasNominalRedirect = false;
    let hasAdjRedirect = false;
    for (const row of rows) {
        if (rowHasModernDefinition(row)) {
            const pos = parseDefinitionPos(row.definitionTags);
            if (pos.has('noun') || pos.has('propn')) hasOwnNoun = true;
            if (pos.has('adj')) hasOwnAdj = true;
        }
        if (hasOwnNoun && (!allowInflectedAdj || hasOwnAdj)) break;
        for (const gloss of row.glosses) {
            if (!isRedirect(gloss) || gloss[0] === form) continue;
            const { impliedPos } = analyzeNeighborRedirect(gloss[1]);
            if (impliedPos.has('adj')) hasAdjRedirect = true;
            if (impliedPos.has('noun')) hasNominalRedirect = true;
        }
    }
    return {
        isNominal: hasOwnNoun || hasNominalRedirect,
        isPreNominalAdj: allowInflectedAdj && (hasOwnAdj || hasAdjRedirect),
    };
}

/** Classify a Dutch right-neighbor token using Call-2 rows (without following redirects). */
export function classifyDutchNeighbor(
    words: readonly Word[],
    idx: number,
    clauseStart: number,
    rowsOf: RowsOf
): NeighborClass {
    const exact = normalizeTerm(words[idx].text);
    const lower = exact.toLowerCase();
    const isCapitalized = exact !== lower;
    if (isCapitalized && idx > clauseStart) {
        const exactRows = rowsOf(exact);
        if (exactRows.length === 0) {
            return { isNominal: true, isPreNominalAdj: false };
        }
        return classifyRows(exact, exactRows, lower.endsWith('e'));
    }
    if (NON_NOMINAL_NEIGHBORS.has(lower)) {
        return { isNominal: false, isPreNominalAdj: false };
    }
    const lowerRows = rowsOf(lower);
    if (lowerRows.length > 0) {
        return classifyRows(lower, lowerRows, lower.endsWith('e'));
    }
    if (isCapitalized) {
        const exactRows = rowsOf(exact);
        if (exactRows.length > 0) {
            return classifyRows(exact, exactRows, lower.endsWith('e'));
        }
    }
    if (!isCapitalized && lower.length >= 5 && !/^\d/.test(lower)) {
        return { isNominal: true, isPreNominalAdj: false };
    }
    return { isNominal: false, isPreNominalAdj: false };
}

export function formNeedsNeighborProbe(form: string, rows: readonly TermRow[]): boolean {
    const lower = form.toLowerCase();
    if (CLOSED_CLASS_PRONDET.has(lower)) return false;
    let hasModernOwn = false;
    let hasOwnAdj = false;
    let hasOwnNounOrPropn = false;
    let hasOwnDet = false;
    let hasTargetRedirect = false;
    for (const row of rows) {
        if (rowHasModernDefinition(row)) {
            hasModernOwn = true;
            const pos = parseDefinitionPos(row.definitionTags);
            if (pos.has('adj')) hasOwnAdj = true;
            if (pos.has('noun') || pos.has('propn')) hasOwnNounOrPropn = true;
            if (pos.has('det')) hasOwnDet = true;
        }
        if (!hasTargetRedirect) {
            for (const gloss of row.glosses) {
                if (!isRedirect(gloss) || gloss[0] === form) continue;
                const r = analyzeNeighborRedirect(gloss[1]);
                if (r.pastParticiple || r.adjInflection || r.comparativeOrSuperlative) {
                    hasTargetRedirect = true;
                    break;
                }
            }
        }
    }
    if (!hasModernOwn || hasOwnDet) return false;
    return hasTargetRedirect || (hasOwnAdj && hasOwnNounOrPropn);
}

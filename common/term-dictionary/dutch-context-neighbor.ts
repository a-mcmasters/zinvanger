import { CLOSED_CLASS_PRONDET, NON_NOMINAL_NEIGHBORS } from '@project/common/term-dictionary/dutch-context-lexicon';
import { isRedirect, normalizeTerm } from '@project/common/term-dictionary/format';
import type { RowsOf } from '@project/common/term-dictionary/form-resolver';
import type { TermRow, Word } from '@project/common/term-dictionary/lookup';
import { parseDefinitionPos, rowHasModernDefinition } from '@project/common/term-dictionary/wty-metadata';

export interface NeighborClass {
    readonly isNominal: boolean;
    readonly isPreNominalAdj: boolean;
}

const REDIRECTED_FROM_RULE = /^redirected\s+from\b/i;
const OBSOLETE_REDIRECT_RULE = /\b(?:obsolete|archaic|misspelling|alt-of)\b/i;
const VERB_REDIRECT_RULE =
    /^(?:v[ti]?|verb)$|\b(?:indicative|subjunctive|imperative|conditional|first-person|second-person|third-person|1st|2nd|3rd|present|past|imperfect|preterite|future|subordinate-clause|dependent-clause|main-clause|inversion|participle|gerund|infinitive)\b/i;
const NEEDS_PROBE_REDIRECT =
    /^(?:adj|adjective)$|\b(?:past\s+participle|participle\s+past|voltooid\s+deelwoord|comparative|superlative|adjective|adjectival|attributive|predicative|inflected|partitive|definite|indefinite|positive)\b/i;
const NEIGHBOR_NOMINAL_REDIRECT = /^(?:n|noun)$|\b(?:plural|diminutive|diminutiv|verkleinwoord|noun)\b/i;
const NEIGHBOR_ADJ_REDIRECT =
    /^(?:adj|adjective)$|\b(?:comparative|superlative|adjective|adjectival|attributive|predicative|inflected|partitive|definite|indefinite|positive)\b/i;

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
            for (const raw of gloss[1]) {
                const r = raw.trim();
                if (r.length === 0 || REDIRECTED_FROM_RULE.test(r) || OBSOLETE_REDIRECT_RULE.test(r)) continue;
                if (
                    allowInflectedAdj &&
                    !hasAdjRedirect &&
                    NEIGHBOR_ADJ_REDIRECT.test(r) &&
                    !VERB_REDIRECT_RULE.test(r)
                ) {
                    hasAdjRedirect = true;
                } else if (
                    !hasNominalRedirect &&
                    NEIGHBOR_NOMINAL_REDIRECT.test(r) &&
                    !VERB_REDIRECT_RULE.test(r) &&
                    !NEIGHBOR_ADJ_REDIRECT.test(r)
                ) {
                    hasNominalRedirect = true;
                }
            }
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
                for (const raw of gloss[1]) {
                    const r = raw.trim();
                    if (
                        r.length > 0 &&
                        !REDIRECTED_FROM_RULE.test(r) &&
                        !OBSOLETE_REDIRECT_RULE.test(r) &&
                        NEEDS_PROBE_REDIRECT.test(r)
                    ) {
                        hasTargetRedirect = true;
                        break;
                    }
                }
                if (hasTargetRedirect) break;
            }
        }
    }
    if (!hasModernOwn || hasOwnDet) return false;
    return hasTargetRedirect || (hasOwnAdj && hasOwnNounOrPropn);
}

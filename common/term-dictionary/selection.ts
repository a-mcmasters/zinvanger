/** One imported dictionary: its usable revision, or the import that has none yet. */
export interface DictionaryEntry {
    readonly title: string;
    readonly revision: string;
    readonly sourceLanguage: string;
    readonly targetLanguage?: string;
    readonly attribution?: string;
    /** `failed`: an import stopped before publishing and left no usable revision. */
    readonly status: 'ready' | 'importing' | 'failed';
}

/** The dictionaries one lookup reads, in lookup order. */
export interface DictionarySelection {
    readonly language: string;
    readonly dictionaries: readonly string[];
}

/** Enabled, ready dictionaries whose source language is the track's, in the learner's order. */
export function selectedDictionaryEntries(
    settings: readonly Placement[],
    entries: readonly DictionaryEntry[],
    language: string
): DictionaryEntry[] {
    const ready = new Map(entries.filter((e) => e.status === 'ready').map((e) => [e.title, e]));
    return settings.flatMap(({ title, enabled }) => {
        const entry = ready.get(title);
        return enabled && entry?.sourceLanguage === language ? [entry] : [];
    });
}

export function selectDictionaries(
    settings: readonly Placement[],
    entries: readonly DictionaryEntry[],
    language: string
): DictionarySelection {
    const dictionaries = selectedDictionaryEntries(settings, entries, language).map((entry) => entry.title);
    return { language, dictionaries };
}

type Placement = { readonly title: string; readonly enabled: boolean };

/**
 * The profile's dictionary list as settings show it: its own order for dictionaries still imported, then dictionaries
 * it has not placed yet (imported under another profile), switched off.
 */
export const placeDictionaries = (settings: readonly Placement[], entries: readonly DictionaryEntry[]): Placement[] => {
    const imported = new Set(entries.map((e) => e.title));
    const placed = settings.filter((s) => imported.has(s.title));
    const titles = new Set(placed.map((s) => s.title));
    return [...placed, ...entries.filter((e) => !titles.has(e.title)).map((e) => ({ title: e.title, enabled: false }))];
};

/** A new title goes last and on; a replaced title keeps its place and switch. */
export const withImported = (settings: readonly Placement[], title: string): Placement[] =>
    settings.some((s) => s.title === title) ? [...settings] : [...settings, { title, enabled: true }];

export const withMoved = (settings: readonly Placement[], title: string, by: -1 | 1): Placement[] => {
    const from = settings.findIndex((s) => s.title === title);
    const to = from + by;
    if (from < 0 || to < 0 || to >= settings.length) return [...settings];
    const moved = [...settings];
    [moved[from], moved[to]] = [moved[to], moved[from]];
    return moved;
};

import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { connectMpv, mine } from './mine.mjs';

const words = /['’]?[\p{L}\p{M}\p{N}]+(?:['’-][\p{L}\p{M}\p{N}]+)*/gu;
const normalize = (text) => text.replace(/’/g, "'").toLowerCase();
const textCodecs = new Set([
    'ass', 'ssa', 'subrip', 'srt', 'webvtt', 'mov_text', 'text', 'ttml', 'sami',
    'microdvd', 'mpl2', 'jacosub', 'subviewer', 'subviewer1', 'vplayer', 'realtext', 'pjs', 'stl', 'eia_608',
]);

export function segments(cue) {
    const result = [];
    let start = 0;
    for (const match of cue.matchAll(words)) {
        if (start < match.index) result.push({ text: cue.slice(start, match.index) });
        result.push({ text: match[0], start: match.index });
        start = match.index + match[0].length;
    }
    if (start < cue.length) result.push({ text: cue.slice(start) });
    return result;
}

function glossText(gloss) {
    if (typeof gloss === 'string') return gloss.trim();
    if (Array.isArray(gloss)) return gloss.map(glossText).filter(Boolean).join(' ');
    if (!gloss || typeof gloss !== 'object' || ['details', 'img', 'rt'].includes(gloss.tag)) return '';
    return glossText(gloss.type === 'text' ? gloss.text : gloss.content);
}

export function lookup(database, word) {
    const query = database.prepare('SELECT dictionary, glosses FROM terms WHERE term = ?');
    const meanings = [];
    const redirects = new Set();
    const seen = new Set();
    const collect = (term, allowRedirects) => {
        for (const row of query.all(normalize(term))) {
            for (const gloss of JSON.parse(row.glosses)) {
                if (Array.isArray(gloss)) {
                    if (allowRedirects && typeof gloss[0] === 'string') redirects.add(gloss[0]);
                    continue;
                }
                const definition = glossText(gloss).slice(0, 1000);
                const key = JSON.stringify([term, definition, row.dictionary]);
                if (definition && !seen.has(key)) {
                    seen.add(key);
                    meanings.push({ term, definition, dictionary: row.dictionary });
                }
            }
        }
    };
    collect(word, true);
    for (const lemma of [...redirects].slice(0, 20)) collect(lemma, false);
    return meanings.slice(0, 20);
}

async function serve(folder) {
    const config = JSON.parse(await readFile(join(folder, 'config.json'), 'utf8'));
    const database = new DatabaseSync(join(folder, 'dictionary.sqlite'), { readOnly: true });
    const player = connectMpv(config.pipe);
    const get = (property) => player.command('get_property', property).catch(() => undefined);
    const supportedCodecs = new Set(textCodecs);
    let hidden = false;
    let nativeVisibility;
    let selection;
    let openingDraft = false;
    const respond = (message) => process.stdout.write(JSON.stringify(message) + '\n');

    async function setNativeHidden(hide) {
        if (hide) {
            const visible = await get('sub-visibility');
            if (!hidden) nativeVisibility = visible;
            if (visible === true) await player.command('set_property', 'sub-visibility', false);
        } else if (hidden) {
            if (nativeVisibility === true) await player.command('set_property', 'sub-visibility', true);
        }
        hidden = hide;
    }

    async function currentCue() {
        const [text, start, end] = await Promise.all(['sub-text', 'sub-start', 'sub-end'].map((property) => get(property)));
        return { cue: text?.trim() ?? '', start, end };
    }

    try {
        await player.command('get_property', 'mpv-version');
        respond({ type: 'ready' });
        const requests = createInterface({ input: process.stdin });
        for await (const line of requests) {
            if (player.disconnected) {
                requests.close();
                process.stdin.pause();
                break;
            }
            const request = JSON.parse(line);
            try {
                if (request.type === 'poll') {
                    if (!request.active) selection = undefined;
                    const tracks = await get('track-list');
                    const subtitle = tracks?.find((track) =>
                        track.type === 'sub' && track.selected && (track['main-selection'] ?? 0) === 0
                    );
                    const cue = request.active && subtitle ? await currentCue() : { cue: '' };
                    const codec = subtitle?.codec;
                    if (codec && cue.cue) supportedCodecs.add(codec);
                    await setNativeHidden(Boolean(cue.cue) || supportedCodecs.has(codec));
                    respond({ type: 'cue', ...cue, segments: segments(cue.cue) });
                } else if (request.type === 'lookup') {
                    await player.command('set_property', 'pause', true);
                    const cue = await currentCue();
                    if (cue.cue !== request.cue || cue.start !== request.start || cue.end !== request.end) {
                        throw new Error('The subtitle changed. Click the new line.');
                    }
                    const word = segments(cue.cue).find((segment) => segment.start === request.offset)?.text;
                    if (!word) continue;
                    const meanings = lookup(database, word);
                    selection = { ...cue, word, meanings };
                    respond({ type: 'definition', word, meanings });
                } else if (request.type === 'mine' && selection && !openingDraft) {
                    const { word, cue, start, end, meanings } = selection;
                    openingDraft = true;
                    void mine(config, undefined, { word, cue, start, end, definition: meanings[request.index]?.definition })
                        .then(() => respond({ type: 'mined' }), (error) => respond({ type: 'error', action: 'mine', text: error.message }))
                        .finally(() => { openingDraft = false; });
                }
            } catch (error) {
                respond({ type: 'error', action: request.type, text: error.message });
            }
        }
    } finally {
        await setNativeHidden(false).catch(() => {});
        player.close();
        database.close();
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    await serve(fileURLToPath(new URL('.', import.meta.url))).catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

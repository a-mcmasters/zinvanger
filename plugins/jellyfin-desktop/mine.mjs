import { execFile } from 'node:child_process';
import { readFile, realpath, mkdtemp, rm, stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const run = promisify(execFile);
const ankiUrl = 'http://127.0.0.1:8765';

async function anki(action, params = {}) {
    let response;
    try {
        response = await fetch(ankiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, version: 6, params }),
            signal: AbortSignal.timeout(8000),
        });
    } catch {
        throw new Error('Open Anki with AnkiConnect enabled and try again.');
    }
    if (!response.ok) throw new Error('AnkiConnect rejected the request.');
    const { error, result } = await response.json();
    if (error) throw new Error(error);
    return result;
}

export function connectMpv(pipe) {
    const socket = createConnection(pipe);
    const input = createInterface({ input: socket });
    const pending = new Map();
    let requestId = 0;
    input.on('line', (line) => {
        const reply = JSON.parse(line);
        pending.get(reply.request_id)?.(reply);
    });
    const connected = new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.on('error', () => reject(new Error('Open Jellyfin Desktop and try again.')));
    });
    return {
        get disconnected() {
            return socket.destroyed;
        },
        async command(...command) {
            await connected;
            if (socket.destroyed) throw new Error('Open Jellyfin Desktop and try again.');
            const id = ++requestId;
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error('Jellyfin Desktop did not respond.'));
                }, 4000);
                pending.set(id, (reply) => {
                    clearTimeout(timer);
                    pending.delete(id);
                    if (reply.error === 'success') resolve(reply.data);
                    else reject(new Error(`Jellyfin Desktop could not run ${command[0]}.`));
                });
                socket.write(JSON.stringify({ command, request_id: id }) + '\n');
            });
        },
        close() {
            input.close();
            socket.destroy();
        },
    };
}

export function getJellyfinItem(source, server) {
    const url = new URL(source);
    if (url.origin !== new URL(server).origin) return;
    const match = url.pathname.match(/\/videos\/([a-f0-9-]{32,36})\//i);
    if (!match) return;
    const query = new Map([...url.searchParams].map(([key, value]) => [key.toLowerCase(), value]));
    const token = query.get('apikey') ?? query.get('api_key');
    if (!token) return;
    return {
        id: match[1],
        token,
        mediaSourceId: query.get('mediasourceid'),
        audioIndex: query.get('audiostreamindex'),
        direct: query.get('static')?.toLowerCase() === 'true',
    };
}

export function html(value) {
    return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
        .replace(/\r?\n/g, '<br>');
}

export async function audioClip(config, source, start, end, selectedAudioIndex, output) {
    const item = getJellyfinItem(source, config.server);
    if (!item || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 60) return;
    const endpoint = new URL(`Items/${item.id}/PlaybackInfo`, config.server.replace(/\/?$/, '/'));
    const response = await fetch(endpoint, {
        headers: { Authorization: `MediaBrowser Token="${item.token}"` },
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return;
    const { MediaSources: sources = [] } = await response.json();
    const selected = sources.find((media) => media.Id === item.mediaSourceId)
        ?? (sources.length === 1 ? sources[0] : undefined);
    if (!selected) return;
    const { Path: path, MediaStreams: streams } = selected;
    if (typeof path !== 'string' || !isAbsolute(path)) return;
    const [library, file] = await Promise.all([realpath(config.library), realpath(path)]);
    const withinLibrary = relative(library, file);
    if (!withinLibrary || withinLibrary.startsWith('..') || isAbsolute(withinLibrary) || !(await stat(file)).isFile()) return;

    const audio = (streams ?? []).filter((stream) => stream.Type === 'Audio' && !stream.IsExternal);
    const track = item.direct && selectedAudioIndex >= 0
        ? selectedAudioIndex
        : item.audioIndex != null ? audio.findIndex((stream) => stream.Index === Number(item.audioIndex)) : -1;
    const ordinal = track >= 0 ? track : audio.length === 1 ? 0 : -1;
    if (ordinal < 0 || ordinal >= audio.length) return;
    await run(config.ffmpeg, [
        '-nostdin', '-v', 'error', '-ss', String(Math.max(0, start - 0.1)),
        '-i', file, '-t', String(end - Math.max(0, start - 0.1) + 0.1),
        '-map', `0:a:${ordinal}`, '-c:a', 'libmp3lame', '-q:a', '4', output,
    ], { windowsHide: true, timeout: 20000 });
    return (await readFile(output)).toString('base64');
}

export async function mine(config, openDraft = (note) => anki('guiAddCards', { note }), selection) {
    const mpv = connectMpv(config.pipe);
    let temp;
    const get = (name) => mpv.command('get_property', name).catch(() => undefined);
    const show = (message) => mpv.command('show-text', message, 4200).catch(() => {});
    try {
        const [text, start, end, path, title, tracks] = await Promise.all(
            ['sub-text', 'sub-start', 'sub-end', 'path', 'media-title', 'track-list'].map(get)
        );
        if (!path) {
            await mpv.command('get_property', 'idle-active');
            return await show('Zinvanger: start a video first.');
        }
        if (!text?.trim()) return await show('Zinvanger: pause on a text subtitle and try again.');
        if (selection && (text.trim() !== selection.cue || start !== selection.start || end !== selection.end)) {
            throw new Error('The subtitle changed. Click the word again.');
        }

        temp = await mkdtemp(join(tmpdir(), 'zinvanger-jellyfin-'));
        const id = randomUUID();
        const screenshot = join(temp, 'frame.jpg');
        const image = await mpv.command('screenshot-to-file', screenshot, 'video')
            .then(() => readFile(screenshot)).then((file) => file.toString('base64')).catch(() => undefined);
        await show('Zinvanger: preparing Anki draft…');
        const audioTracks = (tracks ?? []).filter((track) => track.type === 'audio' && !track.external);
        const selectedAudio = audioTracks.findIndex((track) => track.selected);
        const audio = await audioClip(config, path, start, end, selectedAudio, join(temp, 'cue.mp3')).catch(() => undefined);
        const fields = { [config.fields.sentence]: html(text.trim()) };
        if (selection && config.fields.word) fields[config.fields.word] = html(selection.word);
        if (selection?.definition && config.fields.definition) {
            fields[config.fields.definition] = html(selection.definition);
        }
        if (config.fields.source && title && !title.includes('://')) fields[config.fields.source] = html(title);
        const media = (data, field, extension) => data && field
            ? [{ data, filename: `zinvanger-jellyfin-${id}.${extension}`, fields: [field] }]
            : undefined;
        await openDraft({
            deckName: config.deck,
            modelName: config.model,
            fields,
            tags: ['zinvanger', 'jellyfin'],
            audio: media(audio, config.fields.audio, 'mp3'),
            picture: media(image, config.fields.image, 'jpg'),
        });
        const missing = [!audio && config.fields.audio && 'audio', !image && config.fields.image && 'image'].filter(Boolean);
        await show(missing.length ? `Zinvanger: Anki draft opened without ${missing.join(' or ')}.` : 'Zinvanger: Anki draft opened.');
    } catch (error) {
        await show(`Zinvanger: ${error.message}`);
        throw error;
    } finally {
        mpv.close();
        if (temp) await rm(temp, { recursive: true, force: true });
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    try {
        const config = JSON.parse(await readFile(join(dirname(process.argv[1]), 'config.json'), 'utf8'));
        if (process.argv.includes('--check')) {
            const mpv = connectMpv(config.pipe);
            try {
                console.log(JSON.stringify({ mpv: await mpv.command('get_property', 'mpv-version'), anki: await anki('version') }));
            } finally {
                mpv.close();
            }
        } else {
            await mine(config);
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

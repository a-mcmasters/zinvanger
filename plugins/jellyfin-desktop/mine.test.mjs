import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createPipeServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { getJellyfinItem, mine } from './mine.mjs';

test('mines a native subtitle, still and authenticated audio into an editable draft', async (t) => {
    const library = await mkdtemp(join(tmpdir(), 'zinvanger-test-'));
    t.after(() => rm(library, { recursive: true, force: true }));
    const itemId = 'c73db6d2b0d7430a8addf9d94c573c29';
    const file = join(library, 'fixture.wav');
    await promisify(execFile)('ffmpeg', [
        '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', file,
    ]);

    const api = createHttpServer((request, response) => {
        assert.equal(request.url, `/Items/${itemId}/PlaybackInfo`);
        assert.equal(request.headers.authorization, 'MediaBrowser Token="fixture-token"');
        response.end(JSON.stringify({ MediaSources: [
            { Id: 'different-source', Path: join(library, 'wrong.wav') },
            { Id: 'fixture-source', Path: file, MediaStreams: [
                { Type: 'Subtitle', Index: 0, IsExternal: true },
                { Type: 'Audio', Index: 1 },
            ] },
        ] }));
    }).listen(0, '127.0.0.1');
    await once(api, 'listening');
    t.after(() => api.close());
    const server = `http://127.0.0.1:${api.address().port}`;
    const source = `${server}/Videos/${itemId}/stream.wav?ApiKey=fixture-token&mediaSourceId=fixture-source&Static=true`;
    assert.equal(getJellyfinItem(source, 'http://127.0.0.1:42'), undefined);
    const screenshot = Buffer.from('mock still');
    const properties = {
        'sub-text': 'Dag & hallo.\nHoe gaat het?',
        'sub-start': 0.2,
        'sub-end': 0.8,
        'path': source,
        'media-title': 'Fixture',
        'track-list': [{ type: 'audio', selected: true, 'ff-index': 0 }],
    };
    const messages = [];
    const pipe = process.platform === 'win32'
        ? `\\\\.\\pipe\\zinvanger-test-${randomUUID()}`
        : join(library, 'mpv.sock');
    const player = createPipeServer((socket) => {
        const lines = createInterface({ input: socket });
        lines.on('line', async (line) => {
            const { command: [name, param], request_id } = JSON.parse(line);
            if (name === 'screenshot-to-file') await writeFile(param, screenshot);
            if (name === 'show-text') messages.push(param);
            socket.write(JSON.stringify({ request_id, error: 'success', data: properties[param] }) + '\n');
        });
    }).listen(pipe);
    await once(player, 'listening');
    t.after(() => player.close());

    let draft;
    await mine({
        pipe, server, library, ffmpeg: 'ffmpeg', deck: 'Test deck', model: 'Test note',
        fields: { sentence: 'Sentence', source: 'Source', audio: 'Audio', image: 'Image', word: 'Word', definition: 'Definition' },
    }, (note) => { draft = note; }, {
        cue: properties['sub-text'], start: properties['sub-start'], end: properties['sub-end'],
        word: 'hallo', definition: 'hello & hi',
    });
    assert.deepEqual(draft.fields, {
        Sentence: 'Dag &amp; hallo.<br>Hoe gaat het?', Source: 'Fixture', Word: 'hallo', Definition: 'hello &amp; hi',
    });
    assert.deepEqual(draft.audio[0].fields, ['Audio']);
    assert.ok(Buffer.from(draft.audio[0].data, 'base64').length > 100);
    assert.deepEqual(draft.picture[0].fields, ['Image']);
    assert.equal(draft.picture[0].data, screenshot.toString('base64'));
    assert.equal(messages.at(-1), 'Zinvanger: Anki draft opened.');
    assert.ok(!JSON.stringify(draft).includes('fixture-token'));
});

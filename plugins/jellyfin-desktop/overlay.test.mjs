import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

test('native text stays hidden between cues and returns for bitmap tracks or overlay exit', { timeout: 5000 }, async () => {
    const folder = await mkdtemp(join(tmpdir(), 'zinvanger-overlay-test-'));
    const pipe = process.platform === 'win32'
        ? `\\\\.\\pipe\\${folder.split('\\').at(-1)}`
        : join(folder, 'mpv.sock');
    let visible = true;
    let cue = 'Hallo';
    let codec = 'subrip';
    const server = createServer((socket) => {
        createInterface({ input: socket }).on('line', (line) => {
            const { command: [action, property, value], request_id } = JSON.parse(line);
            if (action === 'set_property' && property === 'sub-visibility') visible = value;
            const data = {
                'mpv-version': 'fixture',
                'sub-text': cue,
                'sub-start': 1,
                'sub-end': 2,
                'sub-visibility': visible,
                'track-list': [{ type: 'sub', selected: true, 'main-selection': 0, codec }],
            }[property];
            socket.write(JSON.stringify({ request_id, error: 'success', data }) + '\n');
        });
    }).listen(pipe);
    await once(server, 'listening');
    let child;
    try {
        await Promise.all(['overlay.mjs', 'mine.mjs'].map((name) =>
            copyFile(new URL(name, import.meta.url), join(folder, name))
        ));
        await writeFile(join(folder, 'config.json'), JSON.stringify({ pipe }));
        new DatabaseSync(join(folder, 'dictionary.sqlite')).close();
        child = spawn(process.execPath, ['--no-warnings', join(folder, 'overlay.mjs')], { windowsHide: true });
        const exited = once(child, 'exit');
        const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        async function poll(active = true) {
            child.stdin.write(JSON.stringify({ type: 'poll', active }) + '\n');
            return JSON.parse((await replies.next()).value);
        }
        assert.equal(JSON.parse((await replies.next()).value).type, 'ready');
        assert.equal((await poll()).cue, 'Hallo');
        assert.equal(visible, false, 'native cue is hidden');
        cue = '';
        assert.equal((await poll()).cue, '');
        assert.equal(visible, false, 'native rendering must stay off during the gap before the next cue');
        assert.equal((await poll(false)).cue, '');
        assert.equal(visible, false, 'switching windows does not hand text rendering back to Jellyfin');
        codec = 'hdmv_pgs_subtitle';
        await poll();
        assert.equal(visible, true, 'bitmap track still uses native rendering');
        codec = 'subrip';
        await poll();
        assert.equal(visible, false, 'text rendering is disabled before the first cue');
        child.stdin.end();
        const [code] = await exited;
        assert.equal(code, 0);
        assert.equal(visible, true, 'native subtitles return after an ordinary exit');
    } finally {
        if (child && child.exitCode === null) {
            const exited = once(child, 'exit');
            child.stdin.end();
            await exited;
        }
        server.close();
        await rm(folder, { recursive: true, force: true });
    }
});

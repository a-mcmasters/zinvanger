import type { Plugin } from 'vite';
import project from '../project.json' with { type: 'json' };

export function localSentenceTranslation(origin: URL, token: string): Plugin {
    const { host, port } = project.services.transcriber;
    const lookup = `http://${host}:${port}/translate`;

    return {
        name: 'zinvanger-local-sentence-translation',
        configureServer(server) {
            server.middlewares.use('/__zinvanger/sentence-translation', async (request, response) => {
                const respond = (status: number, text?: string) =>
                    response
                        .writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' })
                        .end(text);

                if (
                    request.method !== 'POST' ||
                    request.headers.host !== origin.host ||
                    request.headers.origin !== origin.origin ||
                    request.headers['sec-fetch-site'] !== 'same-origin' ||
                    request.headers['content-type'] !== 'text/plain; charset=utf-8'
                ) {
                    respond(403);
                    return;
                }

                try {
                    let sentence = '';
                    request.setEncoding('utf8');
                    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
                        sentence += chunk;
                        if (sentence.length > 4000) {
                            respond(413);
                            return;
                        }
                    }
                    if (!sentence.trim()) {
                        respond(400);
                        return;
                    }

                    const result = await fetch(`${lookup}?${new URLSearchParams({ sentence })}`, {
                        headers: { Authorization: `Bearer ${token}` },
                        redirect: 'error',
                        signal: AbortSignal.timeout(15_000),
                    });
                    if (result.ok) {
                        const { translation } = await result.json();
                        if (typeof translation === 'string' && translation.trim()) {
                            respond(200, translation);
                            return;
                        }
                    }
                    respond(502);
                } catch {
                    respond(502);
                }
            });
        },
    };
}

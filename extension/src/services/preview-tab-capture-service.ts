import type {
    ExtensionToOffscreenDocumentCommand,
    ExtensionToVideoCommand,
    ImageCaptureParams,
    StartPreviewTabCaptureMessage,
    StopPreviewTabCaptureMessage,
} from '@project/common';
import { ensureOffscreenAudioServiceDocument } from '@/services/offscreen-document';
import { resolveCaptureArea, tabCaptureStreamId } from '@/services/video-capturer';

interface PreviewSession {
    id: string;
    source: string;
    windowId: number;
    idleTimer?: ReturnType<typeof setTimeout>;
    pending?: Promise<string | undefined>;
    warming?: Promise<boolean>;
    stopping?: Promise<void>;
}

const sessions = new Map<number, PreviewSession>();

export function registerPreviewTabCaptureListeners() {
    browser.tabs.onActivated.addListener(({ tabId, windowId }) => {
        for (const [sourceTabId, session] of sessions) {
            if (sourceTabId === tabId || session.windowId !== windowId) continue;
            const command: ExtensionToVideoCommand<StopPreviewTabCaptureMessage> = {
                sender: 'asbplayer-extension-to-video',
                message: { command: 'stop-preview-tab-capture', sessionId: session.id },
                src: session.source,
            };
            void browser.tabs.sendMessage(sourceTabId, command).catch(() => undefined);
            void stopPreviewTabCapture(sourceTabId, session.id);
        }
    });
    browser.tabs.onRemoved.addListener((tabId) => void stopPreviewTabCapture(tabId));
    browser.tabs.onUpdated.addListener((tabId, change) => {
        if (change.status === 'loading') void stopPreviewTabCapture(tabId);
    });
}

export async function stopPreviewTabCapture(tabId: number, sessionId?: string) {
    const session = sessions.get(tabId);
    if (!session || (sessionId !== undefined && session.id !== sessionId)) return;
    clearTimeout(session.idleTimer);
    session.stopping ??= (async () => {
        await session.warming?.catch(() => undefined);
        await session.pending?.catch(() => undefined);
        const command: ExtensionToOffscreenDocumentCommand<StopPreviewTabCaptureMessage> = {
            sender: 'asbplayer-extension-to-offscreen-document',
            message: { command: 'stop-preview-tab-capture', sessionId: session.id },
        };
        await browser.runtime.sendMessage(command).catch(() => undefined);
        if (sessions.get(tabId) === session) sessions.delete(tabId);
    })();
    return session.stopping;
}

export async function warmPreviewTabCapture(
    tabId: number,
    windowId: number,
    source: string,
    sessionId: string,
    params: ImageCaptureParams
) {
    const current = sessions.get(tabId);
    if (current?.id === sessionId && !current.stopping) return current.warming ?? true;
    await stopPreviewTabCapture(tabId);
    if (sessions.has(tabId)) return false;
    const session: PreviewSession = { id: sessionId, source, windowId };
    sessions.set(tabId, session);
    session.warming = (async () => {
        await ensureOffscreenAudioServiceDocument();
        const area = await resolveCaptureArea(tabId, source, params.rect, params.frameId);
        if (session.stopping) return false;
        const streamId = await tabCaptureStreamId(tabId);
        const command: ExtensionToOffscreenDocumentCommand<StartPreviewTabCaptureMessage> = {
            sender: 'asbplayer-extension-to-offscreen-document',
            message: { command: 'warm-preview-tab-capture', sessionId, streamId, ...params, ...area },
        };
        return (await browser.runtime.sendMessage(command)) === true;
    })().catch(() => false);
    try {
        return await session.warming;
    } finally {
        session.warming = undefined;
        if (!session.stopping) session.idleTimer = setTimeout(() => void stopPreviewTabCapture(tabId, sessionId), 1500);
    }
}

export async function capturePreviewTabFrame(
    tabId: number,
    windowId: number,
    source: string,
    sessionId: string,
    params: ImageCaptureParams
) {
    if (sessions.get(tabId)?.id !== sessionId) await stopPreviewTabCapture(tabId);
    const current = sessions.get(tabId);
    if (current?.warming) await current.warming;
    const session = sessions.get(tabId) ?? { id: sessionId, source, windowId };
    if (session.id !== sessionId || session.pending || session.stopping || current?.stopping) return undefined;
    clearTimeout(session.idleTimer);
    sessions.set(tabId, session);

    session.pending = (async () => {
        await ensureOffscreenAudioServiceDocument();
        const area = await resolveCaptureArea(tabId, source, params.rect, params.frameId);
        if (session.stopping) return undefined;
        const message: StartPreviewTabCaptureMessage = {
            command: 'capture-preview-tab-frame',
            sessionId,
            ...params,
            ...area,
        };
        const send = async (frameMessage: StartPreviewTabCaptureMessage) => {
            const command: ExtensionToOffscreenDocumentCommand<StartPreviewTabCaptureMessage> = {
                sender: 'asbplayer-extension-to-offscreen-document',
                message: frameMessage,
            };
            return browser.runtime.sendMessage(command);
        };
        const existing = await send(message);
        if (session.stopping || !existing?.missing) return session.stopping ? undefined : existing?.base64;

        const streamId = await tabCaptureStreamId(tabId);
        if (session.stopping) return undefined;
        return (await send({ ...message, streamId }))?.base64;
    })();

    try {
        return await session.pending;
    } catch {
        return undefined;
    } finally {
        session.pending = undefined;
        if (!session.stopping) session.idleTimer = setTimeout(() => void stopPreviewTabCapture(tabId, sessionId), 1500);
    }
}

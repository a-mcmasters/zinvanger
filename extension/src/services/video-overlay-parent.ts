export function mediaFullscreenElement(media: HTMLMediaElement): Element | null {
    let fullscreen = document.fullscreenElement;
    if (!fullscreen) return null;

    // A shadow root can expose the fullscreen element that the document retargets to its host.
    for (let root = media.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
        if (root.fullscreenElement) return root.fullscreenElement;
    }
    while (fullscreen.shadowRoot?.fullscreenElement) {
        fullscreen = fullscreen.shadowRoot.fullscreenElement;
    }
    return fullscreen;
}

export function videoOverlayParent(media: HTMLMediaElement): HTMLElement | ShadowRoot {
    const fullscreen = mediaFullscreenElement(media);
    if (!(fullscreen instanceof HTMLElement) || fullscreen instanceof HTMLMediaElement) return document.body;
    if (fullscreen.shadowRoot) return fullscreen.shadowRoot;

    for (let root = media.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) {
        if (root.host === fullscreen) return root;
    }
    return fullscreen;
}

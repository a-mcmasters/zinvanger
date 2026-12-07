function parseUrl(value: string, base?: URL): URL | undefined {
    try {
        return new URL(value, base);
    } catch {
        return undefined;
    }
}

export async function droppedImageBlob(data: DataTransfer, signal: AbortSignal): Promise<Blob> {
    const file = Array.from(data.files).find((file) => file.type.startsWith('image/') || file.type === '');
    if (file) {
        return file;
    }

    // A picture dragged from a web page may contain a link to the enclosing page as well as the image.
    const template = document.createElement('template');
    template.innerHTML = data.getData('text/html');
    const image = template.content.querySelector('img');
    const imageSource = image?.getAttribute('src');
    const link = image?.closest('a[href]')?.getAttribute('href');
    const uri = data
        .getData('text/uri-list')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line && !line.startsWith('#'));
    const droppedUrl = uri ? parseUrl(uri) : undefined;
    const linkedPage = droppedUrl && link && parseUrl(link, droppedUrl)?.href === droppedUrl.href;
    const url = linkedPage || !droppedUrl ? parseUrl(imageSource ?? '', droppedUrl) : droppedUrl;
    if (!url || url.username || url.password || !['http:', 'https:', 'data:', 'blob:'].includes(url.protocol)) {
        throw new Error('Unsupported dropped image URL');
    }

    const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) {
        throw new Error('Could not load dropped image');
    }
    return response.blob();
}

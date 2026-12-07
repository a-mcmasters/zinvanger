FROM node:24.22.3-bookworm
RUN curl -fsSLo /usr/share/keyrings/brave-browser-archive-keyring.gpg https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg \
 && curl -fsSLo /etc/apt/sources.list.d/brave-browser-release.sources https://brave-browser-apt-release.s3.brave.com/brave-browser.sources \
 && apt-get update \
 && apt-get install -y --no-install-recommends brave-browser dbus-x11 xvfb xauth xdotool imagemagick pulseaudio \
 && rm -rf /var/lib/apt/lists/*
# Run against local fixtures inside the network-isolated test container.
RUN printf '%s\n' '#!/bin/sh' 'exec /usr/bin/brave-browser --no-sandbox "$@"' > /usr/local/bin/brave-fixture \
 && chmod 755 /usr/local/bin/brave-fixture
USER node
ENV BRAVE_PATH=/usr/local/bin/brave-fixture
CMD ["dbus-run-session", "--", "xvfb-run", "-a", "bash", "-lc", "pulseaudio --start --exit-idle-time=-1 && node /verify/scripts/brave-mine-capture-permission.mjs --context-menu --ext /build"]


# Jellyfin from its own Debian and Ubuntu packages, run the way the service does: as the user "jellyfin", with the
# folders of the package. (A container has no systemd; the start line is the one of the service.)
ARG FROM=debian:trixie-slim
FROM ${FROM}
RUN apt-get update -qq && apt-get install -qq -y --no-install-recommends curl gnupg ca-certificates >/dev/null \
 && . /etc/os-release && mkdir -p /etc/apt/keyrings \
 && curl -fsSL https://repo.jellyfin.org/jellyfin_team.gpg.key | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg \
 && printf 'Types: deb\nURIs: https://repo.jellyfin.org/%s\nSuites: %s\nComponents: main\nArchitectures: %s\nSigned-By: /etc/apt/keyrings/jellyfin.gpg\n' "$ID" "$VERSION_CODENAME" "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/jellyfin.sources \
 && apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -qq -y jellyfin >/dev/null && rm -rf /var/lib/apt/lists/*
USER jellyfin
EXPOSE 8096
CMD ["sh", "-c", ". /etc/default/jellyfin; exec /usr/bin/jellyfin $JELLYFIN_WEB_OPT $JELLYFIN_FFMPEG_OPT --datadir=/var/lib/jellyfin --configdir=/etc/jellyfin --cachedir=/var/cache/jellyfin --logdir=/var/log/jellyfin"]

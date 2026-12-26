# Supply a trusted glibc Linux base by digest, matching the native release.
ARG NN_BASE=node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
FROM ${NN_BASE} AS verify
ARG NN_SHA256
COPY release.tar.gz /tmp/release.tar.gz
RUN test "${#NN_SHA256}" -eq 64 && \
    printf '%s  /tmp/release.tar.gz\n' "$NN_SHA256" | sha256sum -c - && \
    mkdir -m 755 /app && tar --no-same-owner -xzf /tmp/release.tar.gz -C /app
WORKDIR /app
USER 10001:10001
RUN ["./runtime/node","--network-family-autoselection-attempt-timeout=1500","selfhost/server.mts","--check-build"]

FROM ${NN_BASE}
COPY --from=verify /app /app
RUN mkdir -m 0700 /var/lib/nn-keys && chown 10001:10001 /var/lib/nn-keys
WORKDIR /app
ENV NODE_ENV=production
USER 10001:10001
EXPOSE 8443
ENTRYPOINT ["/app/runtime/node","--network-family-autoselection-attempt-timeout=1500","/app/selfhost/server.mts"]

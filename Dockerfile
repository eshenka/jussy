FROM node:22-bookworm-slim AS ui
WORKDIR /build
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY web web
RUN npm run build

FROM rust:1.94-bookworm AS server
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src src
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target \
    cargo build --locked --release && cp target/release/jussy /jussy

FROM debian:bookworm-slim
WORKDIR /app
RUN mkdir /data && chown 10001:10001 /data
COPY --from=server /jussy /usr/local/bin/jussy
COPY --from=ui /build/public public
COPY --chmod=755 add-user /usr/local/bin/add-user
USER 10001:10001
CMD ["jussy"]

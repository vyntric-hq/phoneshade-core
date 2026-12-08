# NanoMDM, built from a pinned upstream release (no official image exists for v0.9.0).
FROM golang:1.25-alpine AS build
ARG NANOMDM_TAG=v0.9.0
ARG NANOMDM_COMMIT=54b9eaf13b03e5f5b64965469964717347660fa5
RUN apk add --no-cache git \
 && git clone --depth 1 --branch "$NANOMDM_TAG" https://github.com/micromdm/nanomdm /src \
 && test "$(git -C /src rev-parse HEAD)" = "$NANOMDM_COMMIT"
WORKDIR /src
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$NANOMDM_TAG" -o /nanomdm ./cmd/nanomdm

FROM alpine:3.22
RUN apk add --no-cache ca-certificates && adduser -D -H nanomdm
COPY --from=build /nanomdm /usr/local/bin/nanomdm
COPY deploy/nanomdm/entrypoint.sh /entrypoint.sh
USER nanomdm
EXPOSE 9000
ENTRYPOINT ["/entrypoint.sh"]

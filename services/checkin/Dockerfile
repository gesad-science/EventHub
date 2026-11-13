FROM golang:1.24-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go openapi.json ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /checkin .

FROM alpine:3.22
RUN apk add --no-cache ca-certificates && addgroup -S app && adduser -S -G app app
COPY --from=build /checkin /usr/local/bin/checkin
USER app
EXPOSE 3000
ENTRYPOINT ["/usr/local/bin/checkin"]

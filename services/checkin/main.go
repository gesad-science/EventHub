package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

func run() error {
	for _, key := range []string{"COUCHDB_URL", "COUCHDB_USER", "COUCHDB_PASSWORD", "RABBITMQ_URL"} {
		if os.Getenv(key) == "" {
			return errors.New("required environment variable missing: " + key)
		}
	}
	ttl := 30 * time.Second
	if value := os.Getenv("CHECKIN_PENDING_TTL"); value != "" {
		var err error
		ttl, err = time.ParseDuration(value)
		if err != nil || ttl < time.Second || ttl > 5*time.Minute {
			return errors.New("CHECKIN_PENDING_TTL must be between 1s and 5m")
		}
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	repo := NewCouchRepository(os.Getenv("COUCHDB_URL"), os.Getenv("COUCHDB_USER"), os.Getenv("COUCHDB_PASSWORD"))
	// Refuse HTTP readiness until the private database and its security object exist.
	for {
		if err := repo.Init(ctx); err == nil {
			break
		} else {
			slog.Warn("waiting for private CouchDB database", "error", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(2 * time.Second):
		}
	}
	service := NewService(repo, ttl)
	broker := &Broker{url: os.Getenv("RABBITMQ_URL"), service: service}
	done := make(chan struct{})
	go func() { defer close(done); broker.Run(ctx) }()
	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	server := &http.Server{Addr: ":" + port, Handler: handler(service, broker), ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	serverErrors := make(chan error, 1)
	go func() { slog.Info("checkin listening", "port", port); serverErrors <- server.ListenAndServe() }()
	var serveErr error
	select {
	case <-ctx.Done():
	case serveErr = <-serverErrors:
		stop()
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		_ = server.Close()
		slog.Error("HTTP shutdown", "error", err)
	}
	select {
	case <-done:
	case <-shutdownCtx.Done():
		slog.Warn("broker shutdown deadline reached")
	}
	if errors.Is(serveErr, http.ErrServerClosed) {
		return nil
	}
	return serveErr
}

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	if err := run(); err != nil {
		slog.Error("checkin stopped", "error", err)
		os.Exit(1)
	}
}

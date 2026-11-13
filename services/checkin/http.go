package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
)

//go:embed openapi.json
var openAPI []byte

func actor(r *http.Request) Actor {
	roles := strings.FieldsFunc(r.Header.Get("X-User-Roles"), func(c rune) bool { return c == ',' || c == ' ' })
	return Actor{r.Header.Get("X-User-Id"), r.Header.Get("X-Org-Id"), roles}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, err error) {
	status, detail := 503, "service temporarily unavailable"
	var p *Problem
	if errors.As(err, &p) {
		status, detail = p.Status, p.Detail
	} else {
		slog.Error("request failed", "error", err)
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	if status == 503 {
		w.Header().Set("Retry-After", "2")
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"type": "about:blank", "title": http.StatusText(status), "status": status, "detail": detail})
}

func handler(s *Service, broker *Broker) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	mux.HandleFunc("GET /health/ready", func(w http.ResponseWriter, r *http.Request) {
		if !broker.ready.Load() {
			writeError(w, problem(503, "RabbitMQ unavailable"))
			return
		}
		if err := s.repo.Ping(r.Context()); err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, 200, map[string]string{"status": "ready"})
	})
	mux.HandleFunc("GET /checkin/openapi.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(openAPI)
	})
	mux.HandleFunc("GET /checkin/docs", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>EventHub Check-in</title>
<h1>Check-in API</h1><p><a href="/checkin/openapi.json">OpenAPI 3.1 (importável no Swagger UI/Postman)</a></p>
<p>Importe o OpenAPI no Swagger UI e use Authorize com o JWT Bearer do Identity via gateway (organizer ou staff da organização).
Não envie X-User-Id, X-User-Roles nem X-Org-Id: são removidos e preenchidos pelo gateway. Acesso direto ao serviço deve ser bloqueado pela rede.</p>
<dl><dt>GET /api/v1/checkins/targets/{targetId}/registrations</dt><dd>Lista inscrições com perfil e situação da presença.</dd>
<dt>POST /api/v1/checkins/registrations/{registrationId}</dt><dd>Sem body. 202 pendente de validação pelo Catalog; 200 replay.</dd>
<dt>GET /api/v1/checkins/registrations/{registrationId}</dt><dd>Polling: none, pending, confirmed ou rejected. Nova tentativa permitida após rejeição.</dd></dl>
<p>Início inclusivo / fim exclusivo é validado assincronamente pelo Catalog. Timeout nunca confirma presença.</p></html>`))
	})
	mux.HandleFunc("GET /api/v1/checkins/targets/{targetId}/registrations", func(w http.ResponseWriter, r *http.Request) {
		items, err := s.List(r.Context(), r.PathValue("targetId"), actor(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, 200, items)
	})
	mux.HandleFunc("GET /api/v1/checkins/registrations/{registrationId}", func(w http.ResponseWriter, r *http.Request) {
		item, err := s.Get(r.Context(), r.PathValue("registrationId"), actor(r))
		if err != nil {
			writeError(w, err)
			return
		}
		writeJSON(w, 200, item)
	})
	mux.HandleFunc("POST /api/v1/checkins/registrations/{registrationId}", func(w http.ResponseWriter, r *http.Request) {
		item, replay, err := s.Checkin(r.Context(), r.PathValue("registrationId"), actor(r), r.Header.Get("traceparent"))
		if err != nil {
			writeError(w, err)
			return
		}
		status := 202
		if replay {
			status = 200
		}
		writeJSON(w, status, item)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { writeError(w, problem(404, "route not found")) })
	return mux
}

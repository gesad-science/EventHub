package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

// Opt-in: use isolated disposable instances, never the application's production database/broker.
func TestIntegrationCouchDBRabbitMQ(t *testing.T) {
	couchURL, rabbitURL := os.Getenv("CHECKIN_TEST_COUCHDB_URL"), os.Getenv("CHECKIN_TEST_RABBITMQ_URL")
	if couchURL == "" || rabbitURL == "" {
		t.Skip("set CHECKIN_TEST_COUCHDB_URL and CHECKIN_TEST_RABBITMQ_URL for disposable integration instances")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	repo := NewCouchRepository(couchURL, os.Getenv("CHECKIN_TEST_COUCHDB_USER"), os.Getenv("CHECKIN_TEST_COUCHDB_PASSWORD"))
	if err := repo.Init(ctx); err != nil {
		t.Fatal(err)
	}
	conn, err := amqp.Dial(rabbitURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	ch, err := conn.Channel()
	if err != nil {
		t.Fatal(err)
	}
	defer ch.Close()
	if err := ch.ExchangeDeclare("eventhub.events", "topic", true, false, false, false, nil); err != nil {
		t.Fatal(err)
	}
	// This is test-only topology; production only passively checks the existing quorum queue.
	_, err = ch.QueueDeclare("q.checkin", true, false, false, false, amqp.Table{
		"x-queue-type": "quorum", "x-delivery-limit": int32(5), "x-dead-letter-exchange": "eventhub.dlx", "x-dead-letter-routing-key": "q.checkin.dlq",
	})
	if err != nil {
		t.Fatal(err)
	}
	q, err := ch.QueueDeclare("", false, true, true, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"checkin.attendance.requested", "attendance.checked_in"} {
		if err := ch.QueueBind(q.Name, key, "eventhub.events", false, nil); err != nil {
			t.Fatal(err)
		}
	}
	outbound, err := ch.Consume(q.Name, "", true, true, false, false, nil)
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(repo, 30*time.Second)
	broker := &Broker{url: rabbitURL, service: service}
	done := make(chan struct{})
	go func() { defer close(done); broker.Run(ctx) }()
	defer func() { cancel(); <-done }()
	wait := func(check func() bool) {
		t.Helper()
		for !check() {
			select {
			case <-ctx.Done():
				t.Fatal("integration timeout")
			case <-time.After(25 * time.Millisecond):
			}
		}
	}
	wait(broker.ready.Load)
	publish := func(e Envelope) {
		t.Helper()
		b, _ := json.Marshal(e)
		if err := ch.PublishWithContext(ctx, "eventhub.events", e.Type, false, false, amqp.Publishing{Body: b}); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now().UTC()
	suffix := newID()
	eventID, participantID, regID := "event-"+suffix, "person-"+suffix, "reg-"+suffix
	publish(envelope("catalog.event.published", map[string]any{"event": map[string]string{
		"id": eventID, "title": "Integration", "organization_id": "org-integration", "status": "PUBLISHED",
	}}, now, ""))
	publish(envelope("identity.user.updated", Profile{participantID, "Pessoa Integração", "integration@example.test", now.Format(time.RFC3339Nano)}, now, ""))
	publish(envelope("registration.confirmed", Registration{regID, participantID, eventID, nil, "event", "CONFIRMED", ""}, now, ""))
	a := Actor{"staff", "org-integration", []string{"staff"}}
	wait(func() bool { _, err := service.Get(ctx, regID, a); return err == nil })
	server := httptest.NewServer(handler(service, broker))
	defer server.Close()
	req, _ := http.NewRequestWithContext(ctx, "POST", server.URL+"/api/v1/checkins/registrations/"+regID, nil)
	req.Header.Set("X-User-Id", a.ID)
	req.Header.Set("X-User-Roles", "staff")
	req.Header.Set("X-Org-Id", a.OrganizationID)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 202 {
		t.Fatalf("request HTTP status: %d", res.StatusCode)
	}
	var request Request
	select {
	case delivery := <-outbound:
		var e Envelope
		if json.Unmarshal(delivery.Body, &e) != nil || e.Type != "checkin.attendance.requested" {
			t.Fatal("wrong request envelope")
		}
		if json.Unmarshal(e.Payload, &request) != nil || e.EventID != request.RequestID {
			t.Fatal("request correlation invalid")
		}
	case <-ctx.Done():
		t.Fatal("request not published")
	}
	accepted := envelope("catalog.checkin.accepted", request, time.Now(), "")
	publish(accepted)
	wait(func() bool {
		item, err := service.Get(ctx, regID, a)
		return err == nil && item.CheckinStatus == "confirmed"
	})
	select {
	case delivery := <-outbound:
		var e Envelope
		_ = json.Unmarshal(delivery.Body, &e)
		if e.Type != "attendance.checked_in" {
			t.Fatalf("wrong attendance type: %s", e.Type)
		}
		var payload map[string]string
		_ = json.Unmarshal(e.Payload, &payload)
		if payload["registrationId"] != regID || payload["participantName"] != "Pessoa Integração" || payload["checkedInAt"] != request.RequestedAt {
			t.Fatalf("attendance payload: %+v", payload)
		}
	case <-ctx.Done():
		t.Fatal("attendance not published")
	}
	publish(accepted)
	select {
	case duplicate := <-outbound:
		t.Fatalf("duplicate attendance: %s", duplicate.Body)
	case <-time.After(600 * time.Millisecond):
	}
	wait(func() bool {
		d, err := repo.Get(ctx, aggregateID(participantID, eventID))
		return err == nil && len(d.Outbox) == 0
	})
	// The CouchDB database must not be readable anonymously.
	anon, err := http.Get(couchURL + "/checkin/_all_docs")
	if err != nil {
		t.Fatal(err)
	}
	defer anon.Body.Close()
	if anon.StatusCode != 401 && anon.StatusCode != 403 {
		t.Fatalf("private database exposed: HTTP %d", anon.StatusCode)
	}
}

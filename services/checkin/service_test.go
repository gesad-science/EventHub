package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// This fake exercises the real HTTP repository, including _rev compare-and-swap.
// Mutexes are confined to the fake database; application coordination is persisted CAS.
type fakeCouch struct {
	mu              sync.Mutex
	docs            map[string]Document
	security        map[string]any
	conflicts       int
	failPut         bool
	atomicViolation bool
}

func fakeRepository(t *testing.T) (*CouchRepository, *fakeCouch) {
	t.Helper()
	fake := &fakeCouch{docs: map[string]Document{}}
	server := httptest.NewServer(http.HandlerFunc(fake.serve))
	t.Cleanup(server.Close)
	repo := NewCouchRepository(server.URL, "private-admin", "secret")
	if err := repo.Init(context.Background()); err != nil {
		t.Fatal(err)
	}
	return repo, fake
}

func (f *fakeCouch) serve(w http.ResponseWriter, r *http.Request) {
	user, password, ok := r.BasicAuth()
	if !ok || user != "private-admin" || password != "secret" {
		w.WriteHeader(401)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	path := strings.TrimPrefix(r.URL.Path, "/checkin")
	if path == "" {
		writeJSON(w, 200, map[string]string{"db_name": "checkin"})
		return
	}
	if path == "/_security" {
		_ = json.NewDecoder(r.Body).Decode(&f.security)
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	if path == "/_all_docs" {
		var start, end string
		_ = json.Unmarshal([]byte(r.URL.Query().Get("startkey")), &start)
		_ = json.Unmarshal([]byte(r.URL.Query().Get("endkey")), &end)
		keys := []string{}
		for key := range f.docs {
			if key >= start && key <= end {
				keys = append(keys, key)
			}
		}
		sort.Strings(keys)
		rows := []any{}
		for _, key := range keys {
			rows = append(rows, map[string]any{"doc": f.docs[key]})
		}
		writeJSON(w, 200, map[string]any{"rows": rows})
		return
	}
	id := strings.TrimPrefix(path, "/")
	if r.Method == "GET" {
		d, ok := f.docs[id]
		if !ok {
			w.WriteHeader(404)
			return
		}
		writeJSON(w, 200, d)
		return
	}
	if r.Method != "PUT" {
		w.WriteHeader(405)
		return
	}
	if f.failPut {
		w.WriteHeader(503)
		return
	}
	var d Document
	if err := json.NewDecoder(r.Body).Decode(&d); err != nil {
		w.WriteHeader(400)
		return
	}
	old, exists := f.docs[id]
	if f.conflicts > 0 {
		f.conflicts--
		w.WriteHeader(409)
		return
	}
	if exists && old.Rev != d.Rev || !exists && d.Rev != "" {
		w.WriteHeader(409)
		return
	}
	if d.CheckinStatus == "confirmed" && old.CheckinStatus != "confirmed" {
		count := 0
		for _, e := range d.Outbox {
			if e.Type == "attendance.checked_in" {
				count++
			}
		}
		if count != 1 || d.CheckedInAt == "" {
			f.atomicViolation = true
		}
	}
	n := 1
	if exists {
		n, _ = strconv.Atoi(old.Rev)
		n++
	}
	d.Rev = strconv.Itoa(n)
	f.docs[id] = d
	writeJSON(w, 201, map[string]string{"id": id, "rev": d.Rev})
}

type fixture struct {
	s    *Service
	repo *CouchRepository
	db   *fakeCouch
	now  time.Time
	reg  Registration
	a    Actor
}

func setup(t *testing.T) *fixture {
	t.Helper()
	repo, db := fakeRepository(t)
	f := &fixture{repo: repo, db: db, now: time.Date(2026, 11, 13, 12, 0, 0, 0, time.UTC)}
	f.s = NewService(repo, 30*time.Second)
	f.s.now = func() time.Time { return f.now }
	f.a = Actor{"staff-1", "org-1", []string{"staff"}}
	f.reg = Registration{ID: "reg-1", ParticipantID: "person-1", EventID: "event-1", Kind: "event", Status: "CONFIRMED"}
	f.send(t, "catalog.event.published", map[string]any{"event": map[string]string{
		"id": "event-1", "organization_id": "org-1", "title": "Academic event", "status": "PUBLISHED", "updated_at": f.now.Add(-time.Hour).Format(time.RFC3339Nano),
	}})
	f.send(t, "identity.user.updated", Profile{"person-1", "Pessoa Real", "person@example.test", f.now.Format(time.RFC3339Nano)})
	f.send(t, "registration.confirmed", f.reg)
	return f
}

func (f *fixture) send(t *testing.T, typ string, payload any) Envelope {
	t.Helper()
	e := envelope(typ, payload, f.now, "")
	if err := f.s.Handle(context.Background(), e); err != nil {
		t.Fatalf("%s: %v", typ, err)
	}
	return e
}
func (f *fixture) doc(t *testing.T) Document {
	t.Helper()
	d, err := f.repo.Get(context.Background(), aggregateID(f.reg.ParticipantID, f.reg.targetID()))
	if err != nil {
		t.Fatal(err)
	}
	return d
}
func (f *fixture) request(t *testing.T) Request {
	t.Helper()
	item, replay, err := f.s.Checkin(context.Background(), f.reg.ID, f.a, "00-test-trace")
	if err != nil || replay || item.CheckinStatus != "pending" {
		t.Fatalf("request: %+v replay=%v err=%v", item, replay, err)
	}
	d := f.doc(t)
	if len(d.Outbox) != 1 || d.Outbox[0].Type != "checkin.attendance.requested" || d.Request.RequestID != d.Outbox[0].EventID {
		t.Fatalf("request/outbox inconsistent: %+v", d)
	}
	return *d.Request
}

func TestConcurrentCASRequestsAndAcceptance(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	var wg sync.WaitGroup
	errs := make(chan error, 100)
	for range 100 {
		wg.Add(1)
		go func() { defer wg.Done(); _, _, err := f.s.Checkin(ctx, f.reg.ID, f.a, ""); errs <- err }()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	d := f.doc(t)
	if d.CheckinStatus != "pending" || len(d.Outbox) != 1 {
		t.Fatalf("duplicate requests: %+v", d)
	}
	reply := envelope("catalog.checkin.accepted", *d.Request, f.now, "trace")
	errs = make(chan error, 40)
	for range 40 {
		wg.Add(1)
		go func() { defer wg.Done(); errs <- f.s.Handle(ctx, reply) }()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	d = f.doc(t)
	if d.CheckinStatus != "confirmed" || len(d.Outbox) != 1 || d.Outbox[0].Type != "attendance.checked_in" {
		t.Fatalf("attendance not atomic/idempotent: %+v", d)
	}
	if f.db.atomicViolation {
		t.Fatal("confirmed presence saved without attendance outbox in same document")
	}
	var payload map[string]string
	_ = json.Unmarshal(d.Outbox[0].Payload, &payload)
	if payload["participantName"] != "Pessoa Real" || payload["participantEmail"] != "person@example.test" || payload["checkedInAt"] != d.Request.RequestedAt {
		t.Fatalf("attendance payload: %+v", payload)
	}
	item, replay, err := f.s.Checkin(ctx, f.reg.ID, f.a, "")
	if err != nil || !replay || item.CheckinStatus != "confirmed" {
		t.Fatalf("confirmed replay: %+v %v", item, err)
	}
}

func TestCancellationPreventsPendingAcceptanceAndPreservesHistory(t *testing.T) {
	for _, before := range []bool{true, false} {
		t.Run(fmt.Sprint("cancel_before_accept=", before), func(t *testing.T) {
			f := setup(t)
			request := f.request(t)
			f.now = f.now.Add(time.Second)
			if before {
				f.send(t, "registration.cancelled", f.reg)
			}
			f.send(t, "catalog.checkin.accepted", request)
			if !before {
				f.send(t, "registration.cancelled", f.reg)
			}
			d := f.doc(t)
			if d.Registration.Status != "cancelled" {
				t.Fatal(d.Registration.Status)
			}
			if before && (d.CheckinStatus == "confirmed" || len(d.Outbox) != 0) {
				t.Fatalf("cancelled pending confirmed: %+v", d)
			}
			if !before && (d.CheckinStatus != "confirmed" || d.CheckedInAt == "") {
				t.Fatal("historical presence erased")
			}
			if _, _, err := f.s.Checkin(context.Background(), f.reg.ID, f.a, ""); err == nil {
				t.Fatal("cancelled registration allowed")
			}
		})
	}
}

func TestCatalogCorrelation(t *testing.T) {
	for _, field := range []string{"requestId", "registrationId", "participantId", "eventId", "targetId", "kind", "organizationId", "requestedAt"} {
		t.Run(field, func(t *testing.T) {
			f := setup(t)
			request := f.request(t)
			b, _ := json.Marshal(request)
			var payload map[string]string
			_ = json.Unmarshal(b, &payload)
			payload[field] = "forged"
			err := f.s.Handle(context.Background(), envelope("catalog.checkin.accepted", payload, f.now, ""))
			// Old request IDs/other aggregates are harmless no-ops; malformed correlations may be rejected.
			if err != nil {
				var malformed invalidEvent
				if !errors.As(err, &malformed) && field != "targetId" {
					t.Fatal(err)
				}
			}
			d := f.doc(t)
			if d.CheckinStatus != "pending" || len(d.Outbox) != 1 {
				t.Fatalf("forged response changed state: %+v", d)
			}
		})
	}
}

func TestTimeoutRejectedRetryAndLateResponse(t *testing.T) {
	f := setup(t)
	old := f.request(t)
	f.now = f.now.Add(30 * time.Second)
	item, err := f.s.Get(context.Background(), f.reg.ID, f.a)
	if err != nil || item.CheckinStatus != "rejected" || item.Reason != "validation_timeout" {
		t.Fatalf("timeout: %+v %v", item, err)
	}
	f.send(t, "catalog.checkin.accepted", old)
	if f.doc(t).CheckinStatus != "rejected" {
		t.Fatal("late acceptance confirmed timeout")
	}
	next := f.request(t)
	if next.RequestID == old.RequestID {
		t.Fatal("retry reused expired request")
	}
	f.send(t, "catalog.checkin.accepted", old)
	if f.doc(t).CheckinStatus != "pending" {
		t.Fatal("old acceptance confirmed new attempt")
	}
	rejected := map[string]any{
		"requestId": next.RequestID, "registrationId": next.RegistrationID, "participantId": next.ParticipantID,
		"eventId": next.EventID, "targetId": next.TargetID, "kind": next.Kind, "organizationId": next.OrganizationID, "reason": "outside_period",
	}
	f.send(t, "catalog.checkin.rejected", rejected)
	if d := f.doc(t); d.CheckinStatus != "rejected" || d.Reason != "outside_period" {
		t.Fatalf("rejection: %+v", d)
	}
	third := f.request(t)
	f.send(t, "catalog.checkin.accepted", third)
	if f.doc(t).CheckinStatus != "confirmed" {
		t.Fatal("retry not accepted")
	}
}

func TestExpiredReplyWithoutPollingDoesNotConfirm(t *testing.T) {
	f := setup(t)
	request := f.request(t)
	f.now = f.now.Add(31 * time.Second)
	f.send(t, "catalog.checkin.accepted", request)
	d := f.doc(t)
	if d.CheckinStatus != "rejected" || len(d.Outbox) != 0 {
		t.Fatalf("expired response accepted: %+v", d)
	}
}

func TestUniqueParticipantTargetAndIndependentActivity(t *testing.T) {
	f := setup(t)
	request := f.request(t)
	f.send(t, "catalog.checkin.accepted", request)
	f.now = f.now.Add(time.Second)
	f.send(t, "registration.cancelled", f.reg)
	f.now = f.now.Add(time.Second)
	f.reg.ID = "reg-2"
	f.send(t, "registration.confirmed", f.reg)
	_, _, err := f.s.Checkin(context.Background(), f.reg.ID, f.a, "")
	var p *Problem
	if !errors.As(err, &p) || p.Status != 409 {
		t.Fatalf("re-registration duplicate allowed: %v", err)
	}
	if d := f.doc(t); len(d.Outbox) != 1 || d.CheckinStatus != "confirmed" {
		t.Fatalf("history overwritten: %+v", d)
	}
	activityID := "activity-1"
	f.send(t, "catalog.activity.published", map[string]any{
		"activity":       map[string]string{"id": activityID, "event_id": "event-1", "title": "Lecture", "status": "SCHEDULED"},
		"organizationId": "org-1", "eventStatus": "PUBLISHED",
	})
	f.reg = Registration{"reg-activity", "person-1", "event-1", &activityID, "activity", "CONFIRMED", ""}
	f.send(t, "registration.confirmed", f.reg)
	request = f.request(t)
	f.send(t, "catalog.checkin.accepted", request)
	if f.doc(t).CheckinStatus != "confirmed" {
		t.Fatal("event attendance prevented independent activity attendance")
	}
}

func TestRelayRetriesStableIDAndCASFailures(t *testing.T) {
	f := setup(t)
	f.request(t)
	broker := &Broker{service: f.s}
	eventID := f.doc(t).Outbox[0].EventID
	seen := []string{}
	publish := func(ctx context.Context, e Envelope) error {
		seen = append(seen, e.EventID)
		if len(seen) == 1 {
			return errors.New("connection lost after publish")
		}
		return nil
	}
	if err := broker.relay(context.Background(), publish); err == nil {
		t.Fatal("expected publish failure")
	}
	if len(f.doc(t).Outbox) != 1 {
		t.Fatal("unconfirmed publish deleted")
	}
	if err := broker.relay(context.Background(), publish); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || seen[0] != eventID || seen[1] != eventID || len(f.doc(t).Outbox) != 0 {
		t.Fatalf("retry IDs: %v", seen)
	}
	f.db.mu.Lock()
	f.db.conflicts = 100
	f.db.mu.Unlock()
	err := mutate(context.Background(), f.repo, "bounded", func(d *Document) (bool, error) { d.Type = "test"; return true, nil })
	if !errors.Is(err, errCAS) {
		t.Fatalf("expected explicit bounded CAS failure: %v", err)
	}
}

func TestFailedAttendanceWriteCannotPersistPresenceAlone(t *testing.T) {
	f := setup(t)
	request := f.request(t)
	f.db.mu.Lock()
	f.db.failPut = true
	f.db.mu.Unlock()
	e := envelope("catalog.checkin.accepted", request, f.now, "")
	if err := f.s.Handle(context.Background(), e); err == nil {
		t.Fatal("write failure ignored")
	}
	d := f.doc(t)
	if d.CheckinStatus != "pending" || d.Outbox[0].Type != "checkin.attendance.requested" {
		t.Fatal("partial presence persisted")
	}
	f.db.mu.Lock()
	f.db.failPut = false
	f.db.mu.Unlock()
	if err := f.s.Handle(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	if f.doc(t).CheckinStatus != "confirmed" || f.db.atomicViolation {
		t.Fatal("retry failed atomic attendance")
	}
}

func TestHTTPAuthorizationProfileAndContracts(t *testing.T) {
	f := setup(t)
	broker := &Broker{service: f.s}
	h := handler(f.s, broker)
	req := func(method, path, user, roles, org, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("X-User-Id", user)
		r.Header.Set("X-User-Roles", roles)
		r.Header.Set("X-Org-Id", org)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, tt := range []struct {
		user, roles, org string
		status           int
	}{
		{"", "", "", 401}, {"p", "participant", "org-1", 403}, {"p", "staff", "wrong", 403},
	} {
		w := req("POST", "/api/v1/checkins/registrations/reg-1", tt.user, tt.roles, tt.org, `{"organizationId":"org-1","roles":["staff"]}`)
		if w.Code != tt.status || w.Header().Get("Content-Type") != "application/problem+json" {
			t.Fatalf("auth: %d %s", w.Code, w.Body)
		}
	}
	w := req("GET", "/api/v1/checkins/targets/event-1/registrations", "s", "organizer", "org-1", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "Pessoa Real") {
		t.Fatalf("roster: %d %s", w.Code, w.Body)
	}
	w = req("POST", "/api/v1/checkins/registrations/reg-1", "s", "staff", "org-1", `{"participantId":"forged"}`)
	if w.Code != 202 {
		t.Fatalf("POST: %d %s", w.Code, w.Body)
	}
	w = req("POST", "/api/v1/checkins/registrations/reg-1", "s", "staff", "org-1", "")
	if w.Code != 200 || f.doc(t).Request.ParticipantID != "person-1" {
		t.Fatal("replay or trusted identity failed")
	}
	for _, path := range []string{"/health", "/checkin/openapi.json", "/checkin/docs"} {
		if w := req("GET", path, "", "", "", ""); w.Code != 200 {
			t.Fatalf("%s: %d", path, w.Code)
		}
	}
	if w := req("GET", "/health/ready", "", "", "", ""); w.Code != 503 {
		t.Fatal("ready without broker")
	}
	broker.ready.Store(true)
	if w := req("GET", "/health/ready", "", "", "", ""); w.Code != 200 {
		t.Fatal("not ready")
	}
	f.db.mu.Lock()
	delete(f.db.docs, "profile:person-1")
	f.db.mu.Unlock()
	w = req("GET", "/api/v1/checkins/targets/event-1/registrations", "s", "staff", "org-1", "")
	if w.Code != 503 || strings.Contains(w.Body.String(), "person@example") {
		t.Fatalf("missing profile silently accepted: %d %s", w.Code, w.Body)
	}
	w = req("GET", "/api/v1/checkins/registrations/reg-1", "s", "staff", "org-1", "")
	if w.Code != 503 {
		t.Fatalf("polling missing profile: %d", w.Code)
	}
}

func TestSnapshotIdempotenceAndOlderRegistration(t *testing.T) {
	f := setup(t)
	request := f.request(t)
	f.now = f.now.Add(time.Second)
	cancelled := f.send(t, "registration.cancelled", f.reg)
	if err := f.s.Handle(context.Background(), cancelled); err != nil {
		t.Fatal(err)
	}
	oldConfirmed := envelope("registration.confirmed", f.reg, f.now.Add(-time.Minute), "")
	if err := f.s.Handle(context.Background(), oldConfirmed); err != nil {
		t.Fatal(err)
	}
	f.send(t, "catalog.checkin.accepted", request)
	if d := f.doc(t); d.Registration.Status != "cancelled" || d.CheckinStatus == "confirmed" {
		t.Fatalf("old event resurrected cancelled registration: %+v", d)
	}
	f.send(t, "identity.user.updated", Profile{"person-1", "Old Name", "old@example.test", f.now.Add(-time.Hour).Format(time.RFC3339)})
	d, _ := f.repo.Get(context.Background(), "profile:person-1")
	if d.Profile.Name != "Pessoa Real" {
		t.Fatal("old profile overwrote current")
	}
	if len(f.db.security) != 2 {
		t.Fatalf("private _security not initialized: %+v", f.db.security)
	}
}

func TestBootReplayHistoricalCancellationCannotReplaceActiveRegistration(t *testing.T) {
	for _, cancelledFirst := range []bool{false, true} {
		t.Run(fmt.Sprint("cancelled_first=", cancelledFirst), func(t *testing.T) {
			f := setup(t)
			f.now = f.now.Add(time.Second)
			old := f.reg
			old.ID = "old-cancelled-registration"
			active := f.reg
			active.ID = "current-active-registration"
			if cancelledFirst {
				f.send(t, "registration.cancelled", old)
			}
			f.send(t, "registration.confirmed", active)
			if !cancelledFirst {
				f.send(t, "registration.cancelled", old)
			}
			d := f.doc(t)
			if d.Registration.ID != active.ID || d.Registration.Status != "confirmed" {
				t.Fatalf("boot replay lost active registration: %+v", d)
			}
			f.reg = active
			request := f.request(t)
			f.now = f.now.Add(time.Second)
			f.send(t, "registration.cancelled", old)
			f.send(t, "catalog.checkin.accepted", request)
			if f.doc(t).CheckinStatus != "confirmed" {
				t.Fatal("historical cancellation rejected current attendance")
			}
		})
	}
}

func TestAllRegistrationStatusesAndHistoricalRoster(t *testing.T) {
	f := setup(t)
	ctx := context.Background()
	states := []string{"pending_payment", "pending_catalog", "waitlisted", "confirmed", "cancelled", "expired", "declined"}
	for _, status := range states {
		f.now = f.now.Add(time.Second)
		r := f.reg
		r.ID, r.Status, r.CreatedAt = "registration-"+status, status, f.now.Format(time.RFC3339Nano)
		f.send(t, "registration.updated", r)
		if status != "confirmed" {
			_, _, err := f.s.Checkin(ctx, r.ID, f.a, "")
			var p *Problem
			if !errors.As(err, &p) || p.Status != 409 {
				t.Fatalf("%s allowed POST: %v", status, err)
			}
		}
		item, err := f.s.Get(ctx, r.ID, f.a)
		if err != nil || item.Status != status || item.ParticipantName != "Pessoa Real" || item.CheckinStatus != "none" {
			t.Fatalf("GET %s: %+v %v", status, item, err)
		}
	}
	items, err := f.s.List(ctx, "event-1", f.a)
	if err != nil || len(items) != 8 {
		t.Fatalf("all registrations missing: %d %v", len(items), err)
	}
	_, _, err = f.s.Checkin(ctx, "registration-confirmed", f.a, "")
	if err != nil {
		t.Fatal(err)
	}
	d := f.doc(t)
	request := *d.Request
	f.send(t, "catalog.checkin.accepted", request)
	items, err = f.s.List(ctx, "event-1", f.a)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		want := "none"
		if item.RegistrationID == "registration-confirmed" {
			want = "confirmed"
		}
		if item.CheckinStatus != want {
			t.Fatalf("presence leaked to another registration: %+v", item)
		}
	}
}

func TestUpdatedCancellationAndReorderedEvents(t *testing.T) {
	f := setup(t)
	request := f.request(t)
	f.now = f.now.Add(time.Second)
	r := f.reg
	r.Status = "cancelled"
	f.send(t, "registration.updated", r)
	stale := r
	stale.Status = "confirmed"
	if err := f.s.Handle(context.Background(), envelope("registration.updated", stale, f.now.Add(-time.Hour), "")); err != nil {
		t.Fatal(err)
	}
	f.now = f.now.Add(time.Second)
	f.send(t, "registration.updated", stale)
	f.send(t, "catalog.checkin.accepted", request)
	item, err := f.s.Get(context.Background(), r.ID, f.a)
	if err != nil || item.Status != "cancelled" || item.CheckinStatus != "rejected" {
		t.Fatalf("cancelled resurrected: %+v %v", item, err)
	}
	next := r
	next.ID, next.Status = "next-registration", "waitlisted"
	f.send(t, "registration.updated", next)
	if len(f.doc(t).Registrations) != 2 {
		t.Fatal("registration history not retained")
	}
}

func TestNewRegistrationAfterCancelledPendingAndDuplicateConfirmedEvents(t *testing.T) {
	f := setup(t)
	oldRequest := f.request(t)
	f.now = f.now.Add(time.Second)
	cancelled := f.reg
	cancelled.Status = "cancelled"
	f.send(t, "registration.updated", cancelled)
	// Legacy confirmed may arrive after the trigger's cancellation envelope.
	f.now = f.now.Add(time.Second)
	f.send(t, "registration.confirmed", f.reg)
	f.send(t, "catalog.checkin.accepted", oldRequest)
	item, err := f.s.Get(context.Background(), f.reg.ID, f.a)
	if err != nil || item.Status != "cancelled" || item.CheckinStatus != "rejected" {
		t.Fatalf("cancelled registration resurrected: %+v %v", item, err)
	}
	f.now = f.now.Add(time.Second)
	f.reg.ID = "new-registration-after-cancellation"
	f.reg.Status = "confirmed"
	f.send(t, "registration.updated", f.reg)
	// Existing publisher duplicates the trigger event at the same timestamp.
	f.send(t, "registration.confirmed", f.reg)
	request := f.request(t)
	f.send(t, "catalog.checkin.accepted", request)
	d := f.doc(t)
	if d.CheckinStatus != "confirmed" || d.AttendanceRegistrationID != f.reg.ID ||
		len(d.Registrations) != 2 || d.Registrations[cancelled.ID].Status != "cancelled" {
		t.Fatalf("new registration or history corrupted: %+v", d)
	}
	count := 0
	for _, e := range d.Outbox {
		if e.Type == "attendance.checked_in" {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("duplicate attendance outbox: %d", count)
	}
}

func TestOpenAPIGatewayBearerContract(t *testing.T) {
	var spec struct {
		Security   []map[string][]string `json:"security"`
		Components struct {
			SecuritySchemes map[string]struct {
				Type   string `json:"type"`
				Scheme string `json:"scheme"`
			} `json:"securitySchemes"`
		} `json:"components"`
	}
	if err := json.Unmarshal(openAPI, &spec); err != nil {
		t.Fatal(err)
	}
	if len(spec.Security) != 1 || spec.Security[0]["bearerAuth"] == nil {
		t.Fatal("global Bearer authorization missing")
	}
	scheme := spec.Components.SecuritySchemes["bearerAuth"]
	if scheme.Type != "http" || scheme.Scheme != "bearer" {
		t.Fatalf("wrong security scheme: %+v", scheme)
	}
	if strings.Contains(string(openAPI), `"in": "header"`) {
		t.Fatal("Swagger must not ask clients to forge internal identity headers")
	}
}

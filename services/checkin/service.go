package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

type Service struct {
	repo       Repository
	now        func() time.Time
	pendingTTL time.Duration
}

func NewService(repo Repository, ttl time.Duration) *Service { return &Service{repo, time.Now, ttl} }

func authorize(a Actor) error {
	if a.ID == "" || a.OrganizationID == "" {
		return problem(401, "identity headers required")
	}
	allowed := false
	for _, role := range a.Roles {
		if role == "organizer" || role == "staff" {
			allowed = true
		}
	}
	if !allowed {
		return problem(403, "organizer or staff required")
	}
	return nil
}

func (s *Service) target(ctx context.Context, id string, a Actor) (Target, error) {
	if err := authorize(a); err != nil {
		return Target{}, err
	}
	d, err := s.repo.Get(ctx, "target:"+id)
	if err == errNotFound {
		return Target{}, problem(503, "target snapshot unavailable; retry after Catalog replay")
	}
	if err != nil {
		return Target{}, err
	}
	if d.Target == nil {
		return Target{}, problem(503, "target snapshot incomplete")
	}
	if d.Target.OrganizationID != a.OrganizationID {
		return Target{}, problem(403, "organization mismatch")
	}
	return *d.Target, nil
}

func (s *Service) find(ctx context.Context, registrationID string) (Document, error) {
	docs, err := s.repo.List(ctx, "attendance:")
	if err != nil {
		return Document{}, err
	}
	for _, d := range docs {
		if r, ok := registrations(d)[registrationID]; ok {
			d.Registration = r
			return d, nil
		}
	}
	return Document{}, problem(404, "registration snapshot not found")
}

func registrations(d Document) map[string]Registration {
	if d.Registrations != nil {
		return d.Registrations
	}
	if d.Registration.ID != "" {
		return map[string]Registration{d.Registration.ID: d.Registration}
	}
	return map[string]Registration{}
}

func selectRegistration(d Document, id string) Document {
	d.Registration = registrations(d)[id]
	return d
}

func (s *Service) item(ctx context.Context, d Document) (Item, error) {
	r := d.Registration
	p, err := s.repo.Get(ctx, "profile:"+r.ParticipantID)
	if err == errNotFound || (err == nil && (p.Profile == nil || p.Profile.Name == "" || p.Profile.Email == "")) {
		return Item{}, problem(503, "participant profile snapshot unavailable; retry after Identity replay")
	}
	if err != nil {
		return Item{}, err
	}
	status := d.CheckinStatus
	reason, checkedAt := d.Reason, d.CheckedInAt
	if (status == "confirmed" && d.AttendanceRegistrationID != r.ID) ||
		(status != "confirmed" && d.Request != nil && d.Request.RegistrationID != r.ID) {
		status, reason, checkedAt = "none", "", ""
	}
	if status == "" {
		status = "none"
	}
	return Item{r.ID, r.ParticipantID, p.Profile.Name, p.Profile.Email, r.EventID, r.targetID(), r.Kind, r.Status, status, reason, checkedAt}, nil
}

func (s *Service) expire(ctx context.Context, id string) error {
	return mutate(ctx, s.repo, id, func(d *Document) (bool, error) {
		if d.CheckinStatus != "pending" || d.Request == nil {
			return false, nil
		}
		at, err := time.Parse(time.RFC3339Nano, d.Request.RequestedAt)
		if err != nil {
			return false, err
		}
		if s.now().Before(at.Add(s.pendingTTL)) {
			return false, nil
		}
		d.CheckinStatus, d.Reason = "rejected", "validation_timeout"
		s.removeRequest(d)
		return true, nil
	})
}

func (s *Service) removeRequest(d *Document) {
	if d.Request == nil {
		return
	}
	events := make([]Envelope, 0, len(d.Outbox))
	for _, e := range d.Outbox {
		if e.EventID != d.Request.RequestID {
			events = append(events, e)
		}
	}
	d.Outbox = events
}

func (s *Service) List(ctx context.Context, targetID string, a Actor) ([]Item, error) {
	if _, err := s.target(ctx, targetID, a); err != nil {
		return nil, err
	}
	docs, err := s.repo.List(ctx, "attendance:")
	if err != nil {
		return nil, err
	}
	items := make([]Item, 0)
	for _, d := range docs {
		if d.Registration.targetID() != targetID {
			continue
		}
		if err := s.expire(ctx, d.ID); err != nil {
			return nil, err
		}
		d, err = s.repo.Get(ctx, d.ID)
		if err != nil {
			return nil, err
		}
		for _, r := range registrations(d) {
			selected := d
			selected.Registration = r
			item, err := s.item(ctx, selected)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
	}
	return items, nil
}

func (s *Service) Get(ctx context.Context, id string, a Actor) (Item, error) {
	if err := authorize(a); err != nil {
		return Item{}, err
	}
	d, err := s.find(ctx, id)
	if err != nil {
		return Item{}, err
	}
	if _, err := s.target(ctx, d.Registration.targetID(), a); err != nil {
		return Item{}, err
	}
	if err := s.expire(ctx, d.ID); err != nil {
		return Item{}, err
	}
	d, err = s.repo.Get(ctx, d.ID)
	if err != nil {
		return Item{}, err
	}
	return s.item(ctx, selectRegistration(d, id))
}

func (s *Service) Checkin(ctx context.Context, id string, a Actor, trace string) (Item, bool, error) {
	if err := authorize(a); err != nil {
		return Item{}, false, err
	}
	d, err := s.find(ctx, id)
	if err != nil {
		return Item{}, false, err
	}
	target, err := s.target(ctx, d.Registration.targetID(), a)
	if err != nil {
		return Item{}, false, err
	}
	if target.EventID != d.Registration.EventID || target.Kind != d.Registration.Kind {
		return Item{}, false, problem(503, "target and registration snapshots disagree")
	}
	if _, err := s.item(ctx, d); err != nil {
		return Item{}, false, err
	}
	if err := s.expire(ctx, d.ID); err != nil {
		return Item{}, false, err
	}
	replay := false
	// Generate once per command, outside CAS retries.
	// Pydantic datetime serialization preserves microseconds, not Go nanoseconds.
	event := envelope("checkin.attendance.requested", nil, s.now().UTC().Truncate(time.Microsecond), trace)
	err = mutate(ctx, s.repo, d.ID, func(current *Document) (bool, error) {
		r, ok := registrations(*current)[id]
		if !ok {
			return false, problem(409, "registration replaced")
		}
		if !strings.EqualFold(r.Status, "confirmed") {
			return false, problem(409, "registration must be confirmed")
		}
		if current.CheckinStatus == "confirmed" {
			if current.AttendanceRegistrationID != id {
				return false, problem(409, "participant already checked in for this target")
			}
			replay = true
			return false, nil
		}
		if current.CheckinStatus == "pending" {
			if current.Request == nil || current.Request.RegistrationID != id {
				return false, problem(409, "another registration for this participant and target has a pending request")
			}
			replay = true
			return false, nil
		}
		request := Request{event.EventID, r.ID, r.ParticipantID, r.EventID, r.targetID(), r.Kind, target.OrganizationID, event.OccurredAt}
		event.Payload, _ = json.Marshal(request)
		current.Request = &request
		current.CheckinStatus, current.Reason = "pending", ""
		current.Outbox = append(current.Outbox, event)
		return true, nil
	})
	if err != nil {
		return Item{}, false, err
	}
	d, err = s.repo.Get(ctx, d.ID)
	if err != nil {
		return Item{}, false, err
	}
	item, err := s.item(ctx, selectRegistration(d, id))
	return item, replay, err
}

type invalidEvent struct{ error }

func invalid(format string, args ...any) error { return invalidEvent{fmt.Errorf(format, args...)} }

func newer(a, b string) bool {
	at, ea := time.Parse(time.RFC3339Nano, a)
	bt, eb := time.Parse(time.RFC3339Nano, b)
	return ea == nil && (eb != nil || at.After(bt))
}

func sameRequestedInstant(actual, expected string) bool {
	if actual == "" {
		return true
	} // Optional in the Catalog response contract.
	a, errA := time.Parse(time.RFC3339Nano, actual)
	b, errB := time.Parse(time.RFC3339Nano, expected)
	return errA == nil && errB == nil && a.UTC().Truncate(time.Microsecond).Equal(b.UTC().Truncate(time.Microsecond))
}

func correlationMismatches(expected, actual Request) []string {
	fields := []struct{ name, expected, actual string }{
		{"registrationId", expected.RegistrationID, actual.RegistrationID},
		{"participantId", expected.ParticipantID, actual.ParticipantID},
		{"eventId", expected.EventID, actual.EventID},
		{"targetId", expected.TargetID, actual.TargetID},
		{"kind", expected.Kind, actual.Kind},
		{"organizationId", expected.OrganizationID, actual.OrganizationID},
	}
	mismatches := []string{}
	for _, field := range fields {
		if field.expected != field.actual {
			mismatches = append(mismatches, field.name)
		}
	}
	if !sameRequestedInstant(actual.RequestedAt, expected.RequestedAt) {
		mismatches = append(mismatches, "requestedAt")
	}
	return mismatches
}

func (s *Service) Handle(ctx context.Context, e Envelope) error {
	if e.EventID == "" || e.Version != 1 || e.Type == "" {
		return invalid("invalid event envelope")
	}
	if _, err := time.Parse(time.RFC3339Nano, e.OccurredAt); err != nil {
		return invalid("invalid occurredAt")
	}
	switch {
	case e.Type == "registration.confirmed" || e.Type == "registration.cancelled" || e.Type == "registration.updated":
		var r Registration
		if json.Unmarshal(e.Payload, &r) != nil || r.ID == "" || r.ParticipantID == "" || r.EventID == "" ||
			(r.Kind != "event" && r.Kind != "activity") || (r.Kind == "activity" && (r.ActivityID == nil || *r.ActivityID == "")) ||
			(r.Kind == "event" && r.ActivityID != nil) {
			return invalid("invalid registration")
		}
		if e.Type == "registration.confirmed" {
			r.Status = "confirmed"
		} else if e.Type == "registration.cancelled" {
			r.Status = "cancelled"
		}
		switch r.Status {
		case "pending_payment", "pending_catalog", "waitlisted", "confirmed", "cancelled", "expired", "declined":
		default:
			return invalid("unknown registration status")
		}
		return mutate(ctx, s.repo, aggregateID(r.ParticipantID, r.targetID()), func(d *Document) (bool, error) {
			if d.Processed == nil {
				d.Processed = map[string]bool{}
			}
			if d.Processed[e.EventID] {
				return false, nil
			}
			d.Processed[e.EventID] = true
			if d.Registrations == nil {
				d.Registrations = registrations(*d)
			}
			if d.RegistrationTimes == nil {
				d.RegistrationTimes = map[string]string{}
				if d.Registration.ID != "" {
					d.RegistrationTimes[d.Registration.ID] = d.RegistrationAt
				}
			}
			previous := d.Registrations[r.ID]
			at := d.RegistrationTimes[r.ID]
			if at != "" && !newer(e.OccurredAt, at) {
				if e.OccurredAt != at || r.Status != "cancelled" {
					return true, nil
				}
			}
			// Cancellation is terminal for this registration, even if a stale
			// confirmed event is replayed later with a fresh envelope timestamp.
			if previous.Status == "cancelled" && r.Status != "cancelled" {
				return true, nil
			}
			if previous.ID != "" && (previous.EventID != r.EventID || previous.Kind != r.Kind) {
				return false, invalid("registration identity changed")
			}
			d.Registrations[r.ID] = r
			d.RegistrationTimes[r.ID] = e.OccurredAt
			d.Type = "attendance"
			if d.CheckinStatus == "pending" && d.Request != nil && d.Request.RegistrationID == r.ID && r.Status != "confirmed" {
				s.removeRequest(d)
				d.CheckinStatus, d.Reason = "rejected", "registration_cancelled_or_replaced"
			}
			// A cancellation belongs to its registration, never to a later registration
			// of the same participant. Boot replay can share one occurredAt across rows.
			if d.Registration.ID != "" && d.Registration.ID != r.ID &&
				strings.EqualFold(d.Registration.Status, "confirmed") && r.Status == "cancelled" {
				return true, nil
			}
			if d.RegistrationAt != "" && !newer(e.OccurredAt, d.RegistrationAt) {
				// Same-registration cancellation wins ties; across registrations the
				// active confirmed row wins over cancelled historical rows.
				tied := e.OccurredAt == d.RegistrationAt
				winsTie := tied && ((d.Registration.ID == r.ID && r.Status == "cancelled") ||
					(d.Registration.ID != r.ID && r.Status == "confirmed" && !strings.EqualFold(d.Registration.Status, "confirmed")))
				if !winsTie {
					return true, nil
				}
			}
			d.Registration, d.RegistrationAt, d.RegistrationEventID = r, e.OccurredAt, e.EventID
			return true, nil
		})
	case e.Type == "identity.user.updated":
		var p Profile
		if json.Unmarshal(e.Payload, &p) != nil || p.ID == "" || strings.TrimSpace(p.Name) == "" || strings.TrimSpace(p.Email) == "" {
			return invalid("invalid profile")
		}
		if p.UpdatedAt == "" {
			p.UpdatedAt = e.OccurredAt
		}
		return mutate(ctx, s.repo, "profile:"+p.ID, func(d *Document) (bool, error) {
			if d.Profile != nil && !newer(p.UpdatedAt, d.Profile.UpdatedAt) {
				return false, nil
			}
			d.Type, d.Profile = "profile", &p
			return true, nil
		})
	case e.Type == "catalog.checkin.accepted" || e.Type == "catalog.checkin.rejected":
		return s.reply(ctx, e)
	case strings.HasPrefix(e.Type, "catalog.event.") || strings.HasPrefix(e.Type, "catalog.activity."):
		return s.snapshot(ctx, e)
	default:
		return nil
	}
}

func (s *Service) snapshot(ctx context.Context, e Envelope) error {
	type entity struct {
		ID             string `json:"id"`
		EventID        string `json:"event_id"`
		OrganizationID string `json:"organization_id"`
		Title          string `json:"title"`
		Status         string `json:"status"`
		UpdatedAt      string `json:"updated_at"`
	}
	var p struct {
		Event          entity `json:"event"`
		Activity       entity `json:"activity"`
		OrganizationID string `json:"organizationId"`
		EventStatus    string `json:"eventStatus"`
	}
	if json.Unmarshal(e.Payload, &p) != nil {
		return invalid("invalid target")
	}
	t := Target{Kind: "event", ID: p.Event.ID, EventID: p.Event.ID, OrganizationID: p.Event.OrganizationID, Title: p.Event.Title, Status: p.Event.Status, UpdatedAt: p.Event.UpdatedAt}
	if strings.HasPrefix(e.Type, "catalog.activity.") {
		t = Target{Kind: "activity", ID: p.Activity.ID, EventID: p.Activity.EventID, OrganizationID: p.OrganizationID, Title: p.Activity.Title, Status: p.Activity.Status, UpdatedAt: p.Activity.UpdatedAt}
	}
	if t.ID == "" || t.EventID == "" || t.OrganizationID == "" {
		return invalid("incomplete target snapshot")
	}
	if t.UpdatedAt == "" {
		t.UpdatedAt = e.OccurredAt
	}
	return mutate(ctx, s.repo, "target:"+t.ID, func(d *Document) (bool, error) {
		if d.Target != nil && !newer(t.UpdatedAt, d.Target.UpdatedAt) {
			return false, nil
		}
		d.Type, d.Target = "target", &t
		return true, nil
	})
}

func (s *Service) reply(ctx context.Context, e Envelope) error {
	var p struct {
		Request
		Reason string `json:"reason"`
	}
	if json.Unmarshal(e.Payload, &p) != nil || p.RequestID == "" || p.RegistrationID == "" || p.ParticipantID == "" || p.TargetID == "" || p.EventID == "" || p.OrganizationID == "" {
		return invalid("incomplete Catalog response")
	}
	target, err := s.repo.Get(ctx, "target:"+p.TargetID)
	if err == errNotFound {
		return errors.New("target snapshot unavailable for Catalog response")
	}
	if err != nil {
		return err
	}
	if target.Target == nil || target.Target.OrganizationID != p.OrganizationID || target.Target.EventID != p.EventID || target.Target.Kind != p.Kind {
		return invalid("Catalog response target mismatch")
	}
	// Freeze the attendance event ID across local CAS retries too.
	attendance := envelope("attendance.checked_in", nil, s.now(), e.Traceparent)
	return mutate(ctx, s.repo, aggregateID(p.ParticipantID, p.TargetID), func(d *Document) (bool, error) {
		if d.Request == nil || d.CheckinStatus != "pending" {
			return false, nil
		}
		r := d.Request
		if r.RequestID != p.RequestID {
			return false, nil
		}
		if fields := correlationMismatches(*r, p.Request); len(fields) != 0 {
			return false, invalid("Catalog response correlation mismatch: %s", strings.Join(fields, ","))
		}
		at, err := time.Parse(time.RFC3339Nano, r.RequestedAt)
		if err != nil {
			return false, err
		}
		s.removeRequest(d)
		if !s.now().Before(at.Add(s.pendingTTL)) {
			d.CheckinStatus, d.Reason = "rejected", "validation_timeout"
			return true, nil
		}
		registration, ok := registrations(*d)[r.RegistrationID]
		if !ok || !strings.EqualFold(registration.Status, "confirmed") {
			d.CheckinStatus, d.Reason = "rejected", "registration_not_confirmed"
			return true, nil
		}
		if e.Type == "catalog.checkin.rejected" {
			d.CheckinStatus, d.Reason = "rejected", p.Reason
			if p.Reason == "" {
				d.Reason = "catalog_rejected"
			}
			return true, nil
		}
		item, err := s.item(ctx, selectRegistration(*d, r.RegistrationID))
		if err != nil {
			return false, err
		}
		d.CheckinStatus, d.Reason, d.CheckedInAt, d.AttendanceRegistrationID = "confirmed", "", r.RequestedAt, r.RegistrationID
		attendance.Payload, _ = json.Marshal(map[string]string{
			"registrationId": r.RegistrationID, "participantId": r.ParticipantID, "targetId": r.TargetID,
			"eventId": r.EventID, "kind": r.Kind, "checkedInAt": r.RequestedAt,
			"participantName": item.ParticipantName, "participantEmail": item.ParticipantEmail,
		})
		d.Outbox = append(d.Outbox, attendance)
		return true, nil
	})
}

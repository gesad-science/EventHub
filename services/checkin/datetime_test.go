package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestPydanticReserializedRequestedAtContract(t *testing.T) {
	// AwareDatetime.model_dump(mode="json") parses RFC3339 nanos as microseconds,
	// e.g. 2026-11-13T12:00:00.123456789Z -> 2026-11-13T12:00:00.123456Z.
	for _, responseAt := range []string{
		"2026-11-13T12:00:00.123456Z",
		"2026-11-13T12:00:00.123456+00:00",
		"2026-11-13T09:00:00.123456-03:00",
	} {
		t.Run(responseAt, func(t *testing.T) {
			f := setup(t)
			f.now = time.Date(2026, 11, 13, 12, 0, 0, 123456789, time.UTC)
			request := f.request(t)
			if request.RequestedAt != "2026-11-13T12:00:00.123456Z" {
				t.Fatalf("producer must emit UTC microseconds: %s", request.RequestedAt)
			}
			// Simulate an existing pre-fix request persisted with nanoseconds.
			legacyAt := "2026-11-13T12:00:00.123456789Z"
			err := mutate(context.Background(), f.repo, aggregateID(f.reg.ParticipantID, f.reg.targetID()), func(d *Document) (bool, error) {
				d.Request.RequestedAt = legacyAt
				return true, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			request.RequestedAt = responseAt
			f.send(t, "catalog.checkin.accepted", request)
			d := f.doc(t)
			if d.CheckinStatus != "confirmed" || d.CheckedInAt != legacyAt {
				t.Fatalf("Pydantic response rejected or authoritative timestamp changed: %+v", d)
			}
			var attendance map[string]string
			if err := json.Unmarshal(d.Outbox[0].Payload, &attendance); err != nil {
				t.Fatal(err)
			}
			if attendance["checkedInAt"] != legacyAt {
				t.Fatal("response changed persisted check-in instant")
			}
		})
	}
}

func TestRequestedAtRejectsDifferentMicrosecondAndNamesMismatch(t *testing.T) {
	f := setup(t)
	f.now = time.Date(2026, 11, 13, 12, 0, 0, 123456789, time.UTC)
	request := f.request(t)
	request.RequestedAt = "2026-11-13T12:00:00.123457Z"
	err := f.s.Handle(context.Background(), envelope("catalog.checkin.accepted", request, f.now, ""))
	if err == nil || !strings.Contains(err.Error(), "correlation mismatch: requestedAt") {
		t.Fatalf("timestamp mismatch diagnostic: %v", err)
	}
	if f.doc(t).CheckinStatus != "pending" {
		t.Fatal("different requestedAt confirmed attendance")
	}
	request.ParticipantID = "different-participant"
	fields := correlationMismatches(*f.doc(t).Request, request)
	if strings.Join(fields, ",") != "participantId,requestedAt" {
		t.Fatalf("mismatch fields: %v", fields)
	}
}

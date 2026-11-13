package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"
)

var (
	errNotFound = errors.New("document not found")
	errConflict = errors.New("document revision conflict")
	errCAS      = errors.New("CAS retry limit exceeded")
)

type Envelope struct {
	EventID     string          `json:"eventId"`
	Type        string          `json:"type"`
	Version     int             `json:"version"`
	OccurredAt  string          `json:"occurredAt"`
	Traceparent string          `json:"traceparent"`
	Payload     json.RawMessage `json:"payload"`
}

func envelope(typ string, payload any, at time.Time, trace string) Envelope {
	b, _ := json.Marshal(payload)
	return Envelope{newID(), typ, 1, at.UTC().Format(time.RFC3339Nano), trace, b}
}

func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	s := hex.EncodeToString(b[:])
	return s[:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:]
}

func aggregateID(participant, target string) string {
	h := sha256.Sum256([]byte(participant + "\x00" + target))
	return "attendance:" + hex.EncodeToString(h[:])
}

type Registration struct {
	ID            string  `json:"id"`
	ParticipantID string  `json:"participantId"`
	EventID       string  `json:"eventId"`
	ActivityID    *string `json:"activityId"`
	Kind          string  `json:"kind"`
	Status        string  `json:"status"`
	CreatedAt     string  `json:"createdAt,omitempty"`
}

func (r Registration) targetID() string {
	if r.ActivityID != nil {
		return *r.ActivityID
	}
	return r.EventID
}

type Request struct {
	RequestID      string `json:"requestId"`
	RegistrationID string `json:"registrationId"`
	ParticipantID  string `json:"participantId"`
	EventID        string `json:"eventId"`
	TargetID       string `json:"targetId"`
	Kind           string `json:"kind"`
	OrganizationID string `json:"organizationId"`
	RequestedAt    string `json:"requestedAt"`
}

type Document struct {
	ID                       string                  `json:"_id"`
	Rev                      string                  `json:"_rev,omitempty"`
	Type                     string                  `json:"docType"`
	Registration             Registration            `json:"registration,omitempty"`
	RegistrationAt           string                  `json:"registrationAt,omitempty"`
	RegistrationEventID      string                  `json:"registrationEventId,omitempty"`
	Registrations            map[string]Registration `json:"registrations,omitempty"`
	RegistrationTimes        map[string]string       `json:"registrationTimes,omitempty"`
	Request                  *Request                `json:"request,omitempty"`
	CheckinStatus            string                  `json:"checkinStatus,omitempty"`
	Reason                   string                  `json:"reason,omitempty"`
	CheckedInAt              string                  `json:"checkedInAt,omitempty"`
	AttendanceRegistrationID string                  `json:"attendanceRegistrationId,omitempty"`
	Outbox                   []Envelope              `json:"outbox,omitempty"`
	Processed                map[string]bool         `json:"processed,omitempty"`
	Target                   *Target                 `json:"target,omitempty"`
	Profile                  *Profile                `json:"profile,omitempty"`
}

type Target struct {
	ID             string `json:"id"`
	EventID        string `json:"eventId"`
	Kind           string `json:"kind"`
	OrganizationID string `json:"organizationId"`
	Title          string `json:"title"`
	Status         string `json:"status"`
	UpdatedAt      string `json:"updatedAt"`
}

type Profile struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Email     string `json:"email"`
	UpdatedAt string `json:"updatedAt"`
}

type Item struct {
	RegistrationID   string `json:"registrationId"`
	ParticipantID    string `json:"participantId"`
	ParticipantName  string `json:"participantName"`
	ParticipantEmail string `json:"participantEmail"`
	EventID          string `json:"eventId"`
	TargetID         string `json:"targetId"`
	Kind             string `json:"kind"`
	Status           string `json:"status"`
	CheckinStatus    string `json:"checkinStatus"`
	Reason           string `json:"reason,omitempty"`
	CheckedInAt      string `json:"checkedInAt,omitempty"`
}

type Actor struct {
	ID, OrganizationID string
	Roles              []string
}

type Problem struct {
	Status int
	Detail string
}

func (p *Problem) Error() string              { return p.Detail }
func problem(status int, detail string) error { return &Problem{status, detail} }

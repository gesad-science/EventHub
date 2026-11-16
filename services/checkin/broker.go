package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync/atomic"
	"time"

	amqp "github.com/rabbitmq/amqp091-go"
)

type Broker struct {
	url     string
	service *Service
	ready   atomic.Bool
}

func (b *Broker) Run(ctx context.Context) {
	for ctx.Err() == nil {
		err := b.session(ctx)
		b.ready.Store(false)
		if ctx.Err() != nil {
			break
		}
		slog.Error("rabbitmq disconnected; reconnecting", "error", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func (b *Broker) session(ctx context.Context) error {
	conn, err := amqp.DialConfig(b.url, amqp.Config{Heartbeat: 10 * time.Second, Dial: amqp.DefaultDial(8 * time.Second)})
	if err != nil {
		return errors.New("rabbitmq connection unavailable")
	} // Do not leak credentials from the URL.
	defer conn.Close()
	consumer, err := conn.Channel()
	if err != nil {
		return err
	}
	defer consumer.Close()
	_, err = consumer.QueueDeclarePassive("q.checkin", true, false, false, false, nil)
	if err != nil {
		return fmt.Errorf("existing q.checkin required: %w", err)
	}
	for _, key := range []string{"registration.confirmed", "registration.cancelled", "registration.updated", "catalog.event.*", "catalog.activity.*", "catalog.checkin.*", "identity.user.updated"} {
		if err := consumer.QueueBind("q.checkin", key, "eventhub.events", false, nil); err != nil {
			return err
		}
	}
	if err := consumer.Qos(16, 0, false); err != nil {
		return err
	}
	deliveries, err := consumer.Consume("q.checkin", "", false, false, false, false, nil)
	if err != nil {
		return err
	}
	publisher, err := conn.Channel()
	if err != nil {
		return err
	}
	defer publisher.Close()
	if err := publisher.Confirm(false); err != nil {
		return err
	}
	returns := publisher.NotifyReturn(make(chan amqp.Return, 1))
	closed := conn.NotifyClose(make(chan *amqp.Error, 1))
	consumeErr := make(chan error, 1)
	workCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	consumeDone := make(chan struct{})
	go func() {
		defer close(consumeDone)
		for {
			select {
			case <-workCtx.Done():
				return
			case delivery, ok := <-deliveries:
				if !ok {
					select {
					case consumeErr <- errors.New("consumer channel closed"):
					default:
					}
					return
				}
				var e Envelope
				err := json.Unmarshal(delivery.Body, &e)
				if err != nil {
					err = invalid("invalid JSON")
				} else {
					err = b.service.Handle(workCtx, e)
				}
				var malformed invalidEvent
				if err == nil {
					err = delivery.Ack(false)
				} else if errors.As(err, &malformed) {
					slog.Warn("event rejected to DLQ", "eventId", e.EventID, "error", err)
					err = delivery.Reject(false)
				} else {
					slog.Warn("event processing failed", "eventId", e.EventID, "error", err)
					// Quorum delivery limit is configured by the broker; avoid an unbounded hot retry loop.
					select {
					case <-workCtx.Done():
						return
					case <-time.After(500 * time.Millisecond):
					}
					err = delivery.Nack(false, true)
				}
				if err != nil {
					select {
					case consumeErr <- err:
					default:
					}
					return
				}
			}
		}
	}()
	defer func() { cancel(); <-consumeDone }()
	b.ready.Store(true)
	defer b.ready.Store(false)
	slog.Info("rabbitmq consumer and confirmed outbox publisher ready")
	tick := time.NewTicker(300 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-closed:
			return fmt.Errorf("rabbitmq connection closed: %v", err)
		case err := <-consumeErr:
			return err
		case <-tick.C:
			if err := b.relay(ctx, func(ctx context.Context, e Envelope) error {
				body, err := json.Marshal(e)
				if err != nil {
					return err
				}
				publishCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
				defer cancel()
				confirm, err := publisher.PublishWithDeferredConfirmWithContext(publishCtx, "eventhub.events", e.Type, true, false, amqp.Publishing{
					ContentType: "application/json", DeliveryMode: amqp.Persistent, MessageId: e.EventID,
					Type: e.Type, Body: body, Timestamp: time.Now().UTC(),
				})
				if err != nil {
					return err
				}
				ack, err := confirm.WaitContext(publishCtx)
				if err != nil {
					return err
				}
				if !ack {
					return errors.New("broker nacked outbox event")
				}
				select {
				case returned := <-returns:
					return fmt.Errorf("outbox event unroutable: %s", returned.ReplyText)
				default:
				}
				return nil
			}); err != nil {
				return err
			}
		}
	}
}

func (b *Broker) relay(ctx context.Context, publish func(context.Context, Envelope) error) error {
	docs, err := b.service.repo.List(ctx, "attendance:")
	if err != nil {
		return err
	}
	for _, doc := range docs {
		if err := b.service.expire(ctx, doc.ID); err != nil {
			return err
		}
		current, err := b.service.repo.Get(ctx, doc.ID)
		if err != nil {
			return err
		}
		for _, event := range current.Outbox {
			if err := publish(ctx, event); err != nil {
				return err
			}
			if err := mutate(ctx, b.service.repo, doc.ID, func(d *Document) (bool, error) {
				for i, pending := range d.Outbox {
					if pending.EventID == event.EventID {
						d.Outbox = append(d.Outbox[:i], d.Outbox[i+1:]...)
						return true, nil
					}
				}
				return false, nil
			}); err != nil {
				return err
			}
		}
	}
	return nil
}

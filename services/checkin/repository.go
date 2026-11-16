package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Repository interface {
	Get(context.Context, string) (Document, error)
	Put(context.Context, Document) error
	List(context.Context, string) ([]Document, error)
	Ping(context.Context) error
}

type CouchRepository struct {
	base, user, password string
	client               *http.Client
}

func NewCouchRepository(base, user, password string) *CouchRepository {
	return &CouchRepository{strings.TrimRight(base, "/") + "/checkin", user, password, &http.Client{Timeout: 8 * time.Second}}
}

func (c *CouchRepository) do(ctx context.Context, method, path string, body any) ([]byte, int, error) {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return nil, 0, err
	}
	req.SetBasicAuth(c.user, c.password)
	req.Header.Set("Content-Type", "application/json")
	res, err := c.client.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("couchdb request: %w", err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if err != nil {
		return nil, res.StatusCode, err
	}
	switch res.StatusCode {
	case 404:
		return b, res.StatusCode, errNotFound
	case 409:
		return b, res.StatusCode, errConflict
	}
	if res.StatusCode >= 300 {
		return nil, res.StatusCode, fmt.Errorf("couchdb HTTP %d", res.StatusCode)
	}
	return b, res.StatusCode, nil
}

func (c *CouchRepository) Init(ctx context.Context) error {
	_, status, err := c.do(ctx, "PUT", "", nil)
	if err != nil && status != 412 {
		return err
	}
	security := map[string]any{
		"admins":  map[string]any{"names": []string{c.user}, "roles": []string{}},
		"members": map[string]any{"names": []string{c.user}, "roles": []string{}},
	}
	_, _, err = c.do(ctx, "PUT", "/_security", security)
	return err
}

func (c *CouchRepository) Ping(ctx context.Context) error {
	_, _, err := c.do(ctx, "GET", "", nil)
	return err
}
func (c *CouchRepository) Get(ctx context.Context, id string) (Document, error) {
	b, _, err := c.do(ctx, "GET", "/"+url.PathEscape(id), nil)
	var d Document
	if err == nil {
		err = json.Unmarshal(b, &d)
	}
	return d, err
}
func (c *CouchRepository) Put(ctx context.Context, d Document) error {
	_, _, err := c.do(ctx, "PUT", "/"+url.PathEscape(d.ID), d)
	return err
}
func (c *CouchRepository) List(ctx context.Context, prefix string) ([]Document, error) {
	// Prefix scan uses CouchDB's primary index; no unbounded in-memory counters or secondary DB access.
	start, _ := json.Marshal(prefix)
	end, _ := json.Marshal(prefix + "\ufff0")
	q := url.Values{"include_docs": {"true"}, "startkey": {string(start)}, "endkey": {string(end)}}
	b, _, err := c.do(ctx, "GET", "/_all_docs?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	var result struct {
		Rows []struct {
			Doc Document `json:"doc"`
		} `json:"rows"`
	}
	if err := json.Unmarshal(b, &result); err != nil {
		return nil, err
	}
	docs := make([]Document, 0, len(result.Rows))
	for _, row := range result.Rows {
		docs = append(docs, row.Doc)
	}
	return docs, nil
}

func mutate(ctx context.Context, repo Repository, id string, fn func(*Document) (bool, error)) error {
	for attempt := 0; attempt < 20; attempt++ {
		d, err := repo.Get(ctx, id)
		if err == errNotFound {
			d = Document{ID: id}
		} else if err != nil {
			return err
		}
		changed, err := fn(&d)
		if err != nil || !changed {
			return err
		}
		err = repo.Put(ctx, d)
		if err != errConflict {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Duration(attempt+1) * time.Millisecond):
		}
	}
	return errCAS
}

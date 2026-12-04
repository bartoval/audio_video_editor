// Package events formats the Server-Sent Events that the agent bridge sends to the Studio tab.
package events

import (
	"encoding/json"
	"fmt"
	"time"
)

// Message formats an event in the schema the frontend expects:
// event "message", data {type, payload, timestamp}.
func Message(typ string, payload any) ([]byte, error) {
	data, err := json.Marshal(map[string]any{
		"type":      typ,
		"payload":   payload,
		"timestamp": time.Now().UnixMilli(),
	})
	if err != nil {
		return nil, err
	}
	return fmt.Appendf(nil, "event: message\ndata: %s\n\n", data), nil
}

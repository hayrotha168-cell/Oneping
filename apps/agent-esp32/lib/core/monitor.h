#pragma once
// DOWN / UNSTABLE / UP rules: a port of DeviceState::apply in apps/agent/src-tauri/src/pinger.rs.
// Keep the two in step.
#include <cstdint>

namespace core {

enum class Status : uint8_t { Unknown = 0, Up = 1, Down = 2, Unstable = 3 };
enum class EventKind : uint8_t { None = 0, Down = 1, Up = 2, Unstable = 3 };

const char* statusName(Status s);    // "up" | "down" | "unstable" | "unknown"
const char* eventName(EventKind e);  // "DOWN" | "UP" | "UNSTABLE"

struct Rules {
  uint32_t threshold = 3;      // consecutive failures before DOWN
  uint32_t window = 5;         // pings looked at for UNSTABLE (at most 32)
  uint32_t unstableFails = 0;  // failures in the window that make a device UNSTABLE; 0 = off
};

struct Transition {
  EventKind kind = EventKind::None;
  int32_t latencyMs = -1;    // -1 = null
  int64_t downtimeSec = -1;  // -1 = null
};

struct DeviceState {
  Status status = Status::Unknown;
  uint32_t fails = 0;
  int64_t downSince = 0;  // unix ms; 0 = not down
  int32_t latencyMs = -1;
  uint32_t recent = 0;  // last results, newest in bit 0 (1 = failed)
  uint8_t recentCount = 0;

  // Applies one ping result (rttMs < 0 = failed). Returns an event on a state change only.
  Transition apply(int32_t rttMs, const Rules& rules, int64_t now);
};

}  // namespace core

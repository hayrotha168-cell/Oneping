#include "monitor.h"

#include <algorithm>

namespace core {

const char* statusName(Status s) {
  switch (s) {
    case Status::Up: return "up";
    case Status::Down: return "down";
    case Status::Unstable: return "unstable";
    default: return "unknown";
  }
}

const char* eventName(EventKind e) {
  switch (e) {
    case EventKind::Down: return "DOWN";
    case EventKind::Up: return "UP";
    case EventKind::Unstable: return "UNSTABLE";
    default: return "";
  }
}

Transition DeviceState::apply(int32_t rttMs, const Rules& rules, int64_t now) {
  const bool failed = rttMs < 0;
  const uint32_t window = std::min<uint32_t>(32, std::max<uint32_t>(1, rules.window));
  const uint32_t mask = window == 32 ? 0xFFFFFFFFu : ((1u << window) - 1);
  recent = ((recent << 1) | (failed ? 1u : 0u)) & mask;
  recentCount = static_cast<uint8_t>(std::min<uint32_t>(window, recentCount + 1u));
  const uint32_t failedRecently = static_cast<uint32_t>(__builtin_popcount(recent));

  Transition t;
  if (failed) {
    if (fails < UINT32_MAX) fails++;
    latencyMs = -1;
    if (status != Status::Down && fails >= std::max<uint32_t>(1, rules.threshold)) {
      status = Status::Down;
      downSince = now;
      t.kind = EventKind::Down;
    }
    return t;
  }

  fails = 0;
  latencyMs = rttMs;
  switch (status) {
    case Status::Down:
      status = Status::Up;
      // A fresh start: the outage's failures do not count towards UNSTABLE.
      recent = 0;
      recentCount = 0;
      t.kind = EventKind::Up;
      t.latencyMs = rttMs;
      if (downSince > 0) t.downtimeSec = std::max<int64_t>(0, now - downSince) / 1000;
      downSince = 0;
      break;
    case Status::Unstable:
      if (recentCount >= window && failedRecently == 0) {
        status = Status::Up;
        t.kind = EventKind::Up;
        t.latencyMs = rttMs;
      }
      break;
    default:
      // Checked on a success, so a real outage goes straight to DOWN.
      if (rules.unstableFails > 0 && failedRecently >= rules.unstableFails) {
        status = Status::Unstable;
        t.kind = EventKind::Unstable;
        t.latencyMs = rttMs;
      } else {
        status = Status::Up;  // unknown -> up is silent
      }
  }
  return t;
}

}  // namespace core

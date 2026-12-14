#include "timebase.h"

#include <Arduino.h>
#include <esp_timer.h>
#include <sys/time.h>
#include <time.h>

namespace timebase {

static const int64_t MIN_VALID_MS = 1767225600000LL;  // 2026-01-01

void begin() { configTime(0, 0, "time.cloudflare.com", "pool.ntp.org", "time.google.com"); }

int64_t nowMs() {
  timeval tv;
  gettimeofday(&tv, nullptr);
  return static_cast<int64_t>(tv.tv_sec) * 1000 + tv.tv_usec / 1000;
}

bool valid() { return nowMs() >= MIN_VALID_MS; }

int64_t uptimeMs() { return esp_timer_get_time() / 1000; }

void offerHttpDate(const char* httpDate) {
  if (valid()) return;
  tm t = {};
  if (!strptime(httpDate, "%a, %d %b %Y %H:%M:%S", &t)) return;
  timeval tv = {};
  tv.tv_sec = mktime(&t);  // the board's time zone is UTC
  if (static_cast<int64_t>(tv.tv_sec) * 1000 >= MIN_VALID_MS) settimeofday(&tv, nullptr);
}

}  // namespace timebase

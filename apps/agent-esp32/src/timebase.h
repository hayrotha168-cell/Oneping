#pragma once
#include <cstdint>

namespace timebase {
void begin();                              // starts NTP
bool valid();                              // false until the first time sync after power-on
int64_t nowMs();                           // unix ms
int64_t uptimeMs();                        // monotonic
void offerHttpDate(const char* httpDate);  // fallback when NTP is blocked at the site
}  // namespace timebase

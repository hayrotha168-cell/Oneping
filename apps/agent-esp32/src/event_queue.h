#pragma once
#include <payload.h>

#include <cstdint>
#include <vector>

// Offline event queue on flash: small segment files, sent oldest first and deleted once the API
// accepted them. Events carry their own UUID, so a batch sent twice is stored once.
namespace event_queue {
constexpr size_t EVENTS_PER_SEGMENT = 50;
constexpr size_t MAX_SEGMENTS = 80;  // 4000 events; then the oldest are dropped

void begin();
void push(const core::EventRecord& e);
size_t pending();
// The oldest segment; `segment` is passed back to drop(). Empty = nothing to send.
std::vector<core::EventRecord> peek(uint32_t& segment);
void drop(uint32_t segment);
void clear();
}  // namespace event_queue

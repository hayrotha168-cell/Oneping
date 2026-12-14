#include "event_queue.h"

#include <LittleFS.h>

#include <map>

#include "lock.h"

namespace event_queue {

static const char* DIR_PATH = "/queue";
static Mutex mutex;
static std::map<uint32_t, size_t> segments;  // number -> events in it
static uint32_t writing = 0;                 // segment being appended to; 0 = start a new one

static String pathOf(uint32_t n) { return String(DIR_PATH) + "/" + String(n); }

static void removeSegment(uint32_t n) {
  LittleFS.remove(pathOf(n));
  segments.erase(n);
  if (writing == n) writing = 0;
}

void begin() {
  Lock l(mutex);
  LittleFS.mkdir(DIR_PATH);
  File dir = LittleFS.open(DIR_PATH);
  std::vector<uint32_t> empty;
  for (File f = dir.openNextFile(); f; f = dir.openNextFile()) {
    const uint32_t n = strtoul(f.name(), nullptr, 10);
    // A power cut can leave half a record at the end; only whole ones count, and nothing is
    // appended to an old segment.
    const size_t count = f.size() / sizeof(core::EventRecord);
    if (n > 0 && count > 0) {
      segments[n] = count;
    } else if (n > 0) {
      empty.push_back(n);
    }
  }
  dir.close();
  for (uint32_t n : empty) LittleFS.remove(pathOf(n));
}

void push(const core::EventRecord& e) {
  Lock l(mutex);
  if (writing == 0 || segments[writing] >= EVENTS_PER_SEGMENT) {
    while (segments.size() >= MAX_SEGMENTS) removeSegment(segments.begin()->first);
    writing = segments.empty() ? 1 : segments.rbegin()->first + 1;
    segments[writing] = 0;
  }
  File f = LittleFS.open(pathOf(writing), "a", true);
  const bool ok = f && f.write(reinterpret_cast<const uint8_t*>(&e), sizeof e) == sizeof e;
  if (f) f.close();
  if (ok) {
    segments[writing]++;
  } else {
    log_e("could not store an event");
    if (segments[writing] == 0) removeSegment(writing);
    writing = 0;  // the file may end in half a record
  }
}

size_t pending() {
  Lock l(mutex);
  size_t n = 0;
  for (const auto& s : segments) n += s.second;
  return n;
}

std::vector<core::EventRecord> peek(uint32_t& segment) {
  Lock l(mutex);
  std::vector<core::EventRecord> out;
  while (!segments.empty()) {
    segment = segments.begin()->first;
    File f = LittleFS.open(pathOf(segment), "r");
    core::EventRecord e;
    while (f && f.read(reinterpret_cast<uint8_t*>(&e), sizeof e) == sizeof e)
      if (core::validEvent(e)) out.push_back(e);
    if (f) f.close();
    if (!out.empty()) {
      // New events go to the next segment, so this one can be deleted as a whole.
      if (writing == segment) writing = 0;
      break;
    }
    removeSegment(segment);
  }
  return out;
}

void drop(uint32_t segment) {
  Lock l(mutex);
  removeSegment(segment);
}

void clear() {
  Lock l(mutex);
  while (!segments.empty()) removeSegment(segments.begin()->first);
}

}  // namespace event_queue

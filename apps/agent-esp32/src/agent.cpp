#include "agent.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <lwip/netdb.h>
#include <netutil.h>

#include <algorithm>
#include <atomic>
#include <map>

#include "event_queue.h"
#include "icmp.h"
#include "lock.h"
#include "net.h"
#include "timebase.h"

namespace agent {

static const char* CONFIG_FILE = "/config.json";
static const char* STATES_FILE = "/states.bin";

// Only what must survive a restart: an outage in progress neither alerts again nor loses its start.
struct SavedState {
  char id[37];
  uint8_t status;
  int64_t downSince;
};

struct PingResult {
  std::string deviceId;
  int32_t rttMs;  // -1 = failed
};

static Mutex mutex;
static Config cfg;
static std::vector<Device> list;
static std::atomic<bool> statusChanged{false};
static std::atomic<uint32_t> roundAtSec{0};

static void saveStatesLocked() {
  File f = LittleFS.open("/states.tmp", "w", true);
  if (!f) return;
  for (const Device& d : list) {
    if (d.state.status == core::Status::Unknown) continue;
    SavedState s = {};
    strlcpy(s.id, d.id.c_str(), sizeof s.id);
    s.status = static_cast<uint8_t>(d.state.status);
    s.downSince = d.state.downSince;
    f.write(reinterpret_cast<const uint8_t*>(&s), sizeof s);
  }
  f.close();
  LittleFS.rename("/states.tmp", STATES_FILE);
}

void begin() {
  if (!LittleFS.exists(CONFIG_FILE)) return;
  File f = LittleFS.open(CONFIG_FILE, "r");
  const String json = f.readString();
  f.close();
  if (!applyConfig(json.c_str(), json.length(), false)) return;
  if (!LittleFS.exists(STATES_FILE)) return;
  File st = LittleFS.open(STATES_FILE, "r");
  Lock l(mutex);
  SavedState s;
  while (st.read(reinterpret_cast<uint8_t*>(&s), sizeof s) == sizeof s) {
    s.id[36] = 0;
    for (Device& d : list) {
      if (d.id != s.id || s.status > 3) continue;
      d.state.status = static_cast<core::Status>(s.status);
      d.state.downSince = s.downSince;
    }
  }
  st.close();
}

Config config() {
  Lock l(mutex);
  return cfg;
}

std::vector<Device> devices() {
  Lock l(mutex);
  return list;
}

std::vector<core::StatusView> statuses() {
  Lock l(mutex);
  std::vector<core::StatusView> out;
  out.reserve(list.size());
  for (const Device& d : list) out.push_back({d.id, d.state.status, d.state.latencyMs});
  return out;
}

static bool parseConfig(const char* json, size_t length, Config& next,
                        std::vector<Device>& devices) {
  JsonDocument doc;
  if (deserializeJson(doc, json, length)) return false;
  next.version = doc["version"] | int64_t(0);
  JsonObjectConst st = doc["settings"];
  if (next.version <= 0 || st.isNull() || !doc["devices"].is<JsonArrayConst>()) return false;
  next.siteName = doc["site_name"] | "";
  next.intervalSec = std::max<uint32_t>(1, st["interval"] | 30u);
  next.timeoutMs = std::max<uint32_t>(100, st["timeout"] | 1000u);
  next.rules.threshold = st["threshold"] | 3u;
  next.rules.window = st["unstable_window"] | 5u;
  next.rules.unstableFails = st["unstable_fails"] | 0u;
  JsonArrayConst all = doc["devices"];
  next.total = all.size();
  devices.reserve(next.total < MAX_DEVICES ? next.total : MAX_DEVICES);
  for (JsonObjectConst d : all) {
    if (devices.size() >= MAX_DEVICES) break;
    Device dev;
    dev.id = d["id"] | "";
    dev.name = d["name"] | "";
    dev.address = d["ip"] | "";
    if (core::isUuid(dev.id.c_str()) && !dev.address.empty()) devices.push_back(std::move(dev));
  }
  return true;
}

bool applyConfig(const char* json, size_t length, bool save) {
  Config next;
  std::vector<Device> devices;
  if (!parseConfig(json, length, next, devices)) return false;
  Lock l(mutex);
  // A device keeps its state when only its name or address changed.
  std::map<std::string, core::DeviceState> old;
  for (const Device& d : list) old[d.id] = d.state;
  for (Device& d : devices) {
    const auto it = old.find(d.id);
    if (it != old.end()) d.state = it->second;
  }
  cfg = next;
  list.swap(devices);
  if (save) {
    File f = LittleFS.open("/config.tmp", "w", true);
    const bool ok = f && f.write(reinterpret_cast<const uint8_t*>(json), length) == length;
    if (f) f.close();
    if (ok) LittleFS.rename("/config.tmp", CONFIG_FILE);
    saveStatesLocked();
  }
  return true;
}

void clear() {
  Lock l(mutex);
  cfg = Config();
  list.clear();
  LittleFS.remove(CONFIG_FILE);
  LittleFS.remove(STATES_FILE);
}

static void applyResults(const std::vector<PingResult>& results, int64_t now) {
  Lock l(mutex);
  bool changed = false;
  for (const PingResult& r : results) {
    const auto d = std::find_if(list.begin(), list.end(),
                                [&](const Device& x) { return x.id == r.deviceId; });
    if (d == list.end()) continue;  // removed while this round ran
    const core::Status before = d->state.status;
    const core::Transition t = d->state.apply(r.rttMs, cfg.rules, now);
    if (t.kind != core::EventKind::None) {
      uint8_t random[16];
      esp_fill_random(random, sizeof random);
      core::EventRecord e = {};
      strlcpy(e.id, core::uuidV4(random).c_str(), sizeof e.id);
      strlcpy(e.deviceId, d->id.c_str(), sizeof e.deviceId);
      e.kind = static_cast<uint8_t>(t.kind);
      e.latencyMs = t.latencyMs;
      e.downtimeSec = t.downtimeSec;
      e.occurredAt = now;
      event_queue::push(e);
      Serial.printf("%s %s\n", core::eventName(t.kind), d->name.c_str());
    }
    changed |= d->state.status != before;
  }
  if (changed) {
    saveStatesLocked();
    statusChanged = true;
  }
}

bool takeStatusChanged() { return statusChanged.exchange(false); }

int64_t lastRoundAt() { return int64_t(roundAtSec.load()) * 1000; }

enum class Lookup { Ok, Failed, Unsupported };

// `dnsDead`: a lookup already timed out in this round, so the others would only hold it up.
static Lookup resolve(std::string host, uint32_t& ip, bool& dnsDead) {
  while (!host.empty() && host.back() == '.') host.pop_back();
  if (core::parseIpv4(host, ip)) return Lookup::Ok;
  if (host == "gateway") {
    ip = net::gateway();
    return ip ? Lookup::Ok : Lookup::Failed;
  }
  if (host.find(':') != std::string::npos) return Lookup::Unsupported;  // IPv6
  if (dnsDead) return Lookup::Failed;
  addrinfo hints = {};
  hints.ai_family = AF_INET;
  addrinfo* res = nullptr;
  const int64_t started = timebase::uptimeMs();
  if (getaddrinfo(host.c_str(), nullptr, &hints, &res) != 0 || !res) {
    if (res) freeaddrinfo(res);
    dnsDead = timebase::uptimeMs() - started > 3000;
    return Lookup::Failed;
  }
  ip = ntohl(reinterpret_cast<sockaddr_in*>(res->ai_addr)->sin_addr.s_addr);
  freeaddrinfo(res);
  return Lookup::Ok;
}

static void pingRound() {
  const uint32_t timeoutMs = config().timeoutMs;
  std::vector<PingResult> results;
  std::vector<icmp::Target> targets;
  std::vector<size_t> resultOf;
  bool dnsDead = false;
  for (const Device& d : devices()) {
    icmp::Target t;
    const Lookup r = resolve(d.address, t.ip, dnsDead);
    if (r == Lookup::Unsupported) continue;  // stays "unknown" rather than a false DOWN
    if (r == Lookup::Ok) {
      targets.push_back(t);
      resultOf.push_back(results.size());
    }
    results.push_back({d.id, -1});
  }
  if (!targets.empty() && !icmp::pingAll(targets, timeoutMs)) return;
  // The board's own network went away during the round: that says nothing about the devices.
  if (!net::online()) return;
  for (size_t i = 0; i < targets.size(); i++) results[resultOf[i]].rttMs = targets[i].rttMs;
  applyResults(results, timebase::nowMs());
}

void pingTask(void*) {
  for (;;) {
    roundAtSec = static_cast<uint32_t>(timebase::uptimeMs() / 1000);
    const Config c = config();
    // Events need the real time, so the first round after power-on waits for it.
    if (c.version == 0 || !net::online() || !timebase::valid()) {
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }
    const int64_t started = timebase::uptimeMs();
    pingRound();
    while (timebase::uptimeMs() - started < int64_t(c.intervalSec) * 1000 &&
           config().version == c.version) {
      roundAtSec = static_cast<uint32_t>(timebase::uptimeMs() / 1000);
      vTaskDelay(pdMS_TO_TICKS(200));
    }
  }
}

}  // namespace agent

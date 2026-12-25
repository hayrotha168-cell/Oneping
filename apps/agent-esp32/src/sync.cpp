// Timings and rules follow apps/agent/src-tauri/src/sync.rs.
#include "sync.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <netutil.h>
#include <payload.h>

#include <algorithm>
#include <atomic>
#include <memory>

#include "agent.h"
#include "board.h"
#include "event_queue.h"
#include "firmware.h"
#include "lock.h"
#include "net.h"
#include "roots.h"
#include "scanner.h"
#include "settings.h"
#include "timebase.h"
#include "version.h"

// Development only (ignored by git): may define DEV_API_URL, the API for QR codes.
#if __has_include("dev_capture.h")
#include "dev_capture.h"
#endif
#ifndef DEV_API_URL
#define DEV_API_URL DEFAULT_API_URL
#endif

namespace syncer {

static const int64_t HEARTBEAT_EVERY = 60 * 1000;
static const int64_t HEARTBEAT_MIN_GAP = 5 * 1000;
static const int64_t CONFIG_RETRY = 15 * 1000;
static const int64_t FLUSH_EVERY = 10 * 1000;
static const int64_t MAX_BACKOFF = 300 * 1000;
static const int64_t RESET_AFTER_REJECTED = 5 * 60 * 1000;
static const int64_t PAIR_EVERY = 4 * 1000;
static const int64_t PAIR_EVERY_IDLE = 20 * 1000;  // nobody touched the screen for PAIR_BUSY_FOR
static const int64_t PAIR_BUSY_FOR = 10 * 60 * 1000;
static const int MAX_RESPONSE = 100 * 1024;

static Mutex mutex;
static View state;
static std::string wantedUrl, wantedKey;
static bool registerWanted = false;
static std::atomic<bool> disconnectWanted{false};
static std::atomic<uint32_t> passAtSec{0};
static int64_t rejectedSince = -1;
static std::atomic<uint32_t> userAtSec{0};

struct Reply {
  int status = 0;  // 0 = no connection
  String body;
  String error;  // the API's {error}, or why there is no reply
  bool ok() const { return status >= 200 && status < 300; }
};

static Reply call(const std::string& base, const std::string& token, const char* method,
                  const std::string& path, const std::string& body) {
  Reply r;
  const core::ApiUrl url = core::parseApiUrl(base);
  if (!url.ok) {
    r.error = url.error.c_str();
    return r;
  }
  std::unique_ptr<WiFiClient> client;
  if (url.tls) {
    auto* tls = new WiFiClientSecure();
    tls->setCACert(ROOT_CERTS);
    tls->setHandshakeTimeout(20);
    client.reset(tls);
  } else {
    client.reset(new WiFiClient());
  }
  HTTPClient http;
  http.setReuse(false);
  http.setConnectTimeout(10000);
  http.setTimeout(15000);
  http.setUserAgent("OnePing-Agent/" AGENT_VERSION);
  if (!http.begin(*client, (url.base + path).c_str())) {
    r.error = "Bad API URL";
    return r;
  }
  const char* wanted[] = {"Date"};
  http.collectHeaders(wanted, 1);
  if (!token.empty()) http.addHeader("Authorization", ("Bearer " + token).c_str());
  if (!body.empty()) http.addHeader("Content-Type", "application/json");
  const int code = http.sendRequest(
      method, reinterpret_cast<uint8_t*>(const_cast<char*>(body.data())), body.size());
  if (code <= 0) {
    r.error = "Cannot reach the API: " + HTTPClient::errorToString(code);
  } else if (http.getSize() > MAX_RESPONSE) {
    r.error = "The API's answer is too big for this board";
  } else {
    r.status = code;
    timebase::offerHttpDate(http.header("Date").c_str());
    if (code != 204 && code != 304) r.body = http.getString();
  }
  http.end();
  if (r.status >= 400) {
    JsonDocument doc;
    deserializeJson(doc, r.body);
    const char* message = doc["error"] | "";
    r.error = *message ? String(message) : "API error " + String(r.status);
  }
  return r;
}

static Reply authed(const char* method, const std::string& path, const std::string& body = "") {
  const Settings s = settings::get();
  return call(s.apiUrl, s.token, method, path, body);
}

static void forgetSite() {
  settings::clearRegistration();
  agent::clear();
  event_queue::clear();
  rejectedSince = -1;
}

// Records the outcome; resets the agent when its site was deleted or it was disconnected (at once
// when the API says so, after 5 minutes of any other 401). Returns false on failure.
static bool note(const Reply& r) {
  const int64_t up = timebase::uptimeMs();
  const bool ok = r.ok() || r.status == 304;
  bool reset = false;
  if (r.status == 401) {
    if (rejectedSince < 0) rejectedSince = up;
    reset = r.error == "Agent disconnected" || up - rejectedSince >= RESET_AFTER_REJECTED;
  } else if (ok) {
    rejectedSince = -1;
  }
  if (reset) {
    forgetSite();
    Serial.println("agent disconnected: waiting for a new install key");
  }
  Lock l(mutex);
  state.connected = ok;
  if (ok) {
    state.message.clear();
    state.lastSyncAt = timebase::nowMs();
  } else if (reset) {
    state.message =
        "This agent was disconnected: its site was deleted or the agent was removed. Connect "
        "it to a site again.";
  } else {
    state.message = r.error.c_str();
  }
  return ok;
}

// Disconnect on the touchscreen; works without a network too. The API is not told: the site goes
// offline, and its old token stays valid until the agent is disconnected on the dashboard.
static void doDisconnect() {
  if (!disconnectWanted.exchange(false) || !settings::get().registered()) return;
  forgetSite();
  Serial.println("disconnected on the touchscreen");
  Lock l(mutex);
  // OnePing answered, so this firmware is good: the time without a site must not undo an update.
  if (state.connected) firmware::confirm();
  state.connected = false;
  state.message.clear();
}

static void doRegister() {
  std::string base, key;
  {
    Lock l(mutex);
    if (!registerWanted) return;
    registerWanted = false;
    base = core::parseApiUrl(wantedUrl).base;
    key.swap(wantedKey);
  }
  const Reply r = call(base, "", "POST", "/api/agent/register",
                       core::registerBody(key, net::hostname(), AGENT_VERSION));
  std::string error;
  if (r.ok()) {
    JsonDocument doc;
    deserializeJson(doc, r.body);
    const std::string id = doc["agent_id"] | "";
    const std::string token = doc["agent_token"] | "";
    if (id.empty() || token.empty()) {
      error = "The API sent an unexpected answer";
    } else {
      agent::clear();
      event_queue::clear();
      settings::saveRegistration(base, id, token);
      Serial.println("registered");
    }
  } else {
    error = r.status == 401 ? "Invalid install key" : r.error.c_str();
  }
  Lock l(mutex);
  state.registering = false;
  state.message = error;
}

#if HAS_SCREEN
static std::string randomText(const char* alphabet, size_t length) {
  const size_t n = strlen(alphabet);
  std::string out;
  // 32 random bits over at most 32 characters: no noticeable bias.
  while (out.size() < length) out += alphabet[esp_random() % n];
  return out;
}

// Asks for this board's QR code, and with the same secret whether a user linked it to a site.
static void pair(const std::string& savedUrl) {
  static std::string secret;
  if (secret.empty()) secret = randomText("0123456789abcdef", 64);
  const std::string base = savedUrl.empty() ? DEV_API_URL : savedUrl;
  const uint32_t ip = net::ip();
  const Reply r = call(base, "", "POST", "/api/agent/pair",
                       core::pairBody(secret, net::hostname(), ip ? core::ipv4ToString(ip) : "",
                                      AGENT_VERSION));
  JsonDocument doc;
  if (r.ok()) deserializeJson(doc, r.body);
  const std::string status = doc["status"] | "";
  const std::string id = doc["agent_id"] | "";
  const std::string token = doc["agent_token"] | "";
  if (status == "linked" && !id.empty() && !token.empty()) {
    agent::clear();
    event_queue::clear();
    // The page must not stay open to everyone on the network; the screen shows this password.
    if (settings::get().adminPassword.empty())
      settings::saveAdminPassword(randomText("abcdefghjkmnpqrstuvwxyz23456789", 10), true);
    settings::saveRegistration(core::parseApiUrl(base).base, id, token);
    secret.clear();
    Serial.println("registered with the QR code");
  }
  Lock l(mutex);
  state.pairUrl = status == "pending" ? doc["url"] | "" : "";
  state.pairCode = status == "pending" ? doc["code"] | "" : "";
  state.pairError = r.ok() ? "" : r.status == 404 ? "This OnePing server has no QR connect yet"
                                                  : std::string(r.error.c_str());
  if (status == "linked") state.message.clear();
}
#endif

static bool fetchConfig() {
  const int64_t have = agent::config().version;
  const Reply r = authed("GET", "/api/agent/config?v=" + std::to_string(have));
  if (!note(r)) return false;
  if (r.status == 304) return true;
  if (agent::applyConfig(r.body.c_str(), r.body.length(), true)) return true;
  Lock l(mutex);
  state.message = "The API sent a config this board cannot read";
  return false;
}

static void restart(const char* why) {
  Serial.printf("restarting: %s\n", why);
  // OnePing just answered, so this firmware is good (else the restart would undo an update).
  firmware::confirm();
  delay(300);
  ESP.restart();
}

// The owner chose Force update on the dashboard.
static void updateFirmware() {
  const Reply r = authed("GET", "/api/agent/update?current=" AGENT_VERSION "&board=" UPDATE_BOARD);
  if (!note(r) || r.status != 200) return;
  JsonDocument doc;
  if (deserializeJson(doc, r.body)) return;
  firmware::Offer offer;
  offer.url = doc["url"] | "";
  offer.sha256 = doc["sha256"] | "";
  offer.size = doc["size"] | size_t(0);
  Serial.printf("new firmware %s\n", doc["version"] | "?");
  const std::string error = firmware::install(offer, [](int percent) {
    passAtSec = static_cast<uint32_t>(timebase::uptimeMs() / 1000);
    Lock l(mutex);
    state.updatePercent = percent;
  });
  if (error.empty()) {
    Serial.println("new firmware installed: restarting");
    delay(300);
    ESP.restart();  // not restart(): the new image is on trial
  }
  Serial.printf("firmware not updated: %s\n", error.c_str());
  Lock l(mutex);
  state.updatePercent = -1;
}

// Sets configWanted when the site's settings or devices changed.
static void heartbeat(bool& configWanted) {
  const uint32_t ip = net::ip();
  const Reply r = authed("POST", "/api/agent/heartbeat",
                         core::heartbeatBody(agent::statuses(), net::hostname(),
                                             ip ? core::ipv4ToString(ip) : "", AGENT_VERSION));
  if (!note(r)) return;
  JsonDocument doc;
  if (deserializeJson(doc, r.body)) return;
  const int64_t version = doc["config_version"] | int64_t(0);
  if (version != agent::config().version) configWanted = true;
  const std::string scan = doc["scan"]["id"] | "";
  if (!scan.empty()) scanner::start(scan, doc["scan"]["range"] | "");
  if (doc["restart"] | false) restart("asked by the dashboard");
  if (doc["update_now"] | false) updateFirmware();
}

// True when the queue is empty or a batch was accepted.
static bool flushOne() {
  uint32_t segment = 0;
  const std::vector<core::EventRecord> events = event_queue::peek(segment);
  if (events.empty()) return true;
  const Reply r = authed("POST", "/api/agent/events", core::eventsBody(events));
  if (r.status == 400) {
    // Never accepted, however often it is sent: do not let it block the queue.
    log_e("the API refused a batch of %u events", events.size());
    event_queue::drop(segment);
  }
  if (!note(r)) return false;
  event_queue::drop(segment);
  return true;
}

static void sendScanReports() {
  std::string id, body;
  while (scanner::nextReport(id, body)) {
    const Reply r = authed("POST", "/api/agent/scans/" + id, body);
    // 4xx: the scan is gone or no longer wanted.
    if (r.ok() || (r.status >= 400 && r.status < 500 && r.status != 401)) {
      scanner::reportSent();
      continue;
    }
    note(r);
    return;
  }
}

void task(void*) {
  bool configWanted = true;
  bool statusChanged = false;
  int64_t nextConfig = 0, nextHeartbeat = 0, lastHeartbeat = -HEARTBEAT_MIN_GAP;
  int64_t nextFlush = 0, flushDelay = FLUSH_EVERY, nextReport = 0;
  std::string agentId;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(200));
    const int64_t now = timebase::uptimeMs();
    passAtSec = static_cast<uint32_t>(now / 1000);
    doDisconnect();
    if (!net::online()) {
      Lock l(mutex);
      state.connected = false;
      continue;
    }
    doRegister();
    const Settings s = settings::get();
    if (!s.registered()) {
#if HAS_SCREEN
      static int64_t nextPair = 0;
      if (now >= nextPair) {
        pair(s.apiUrl);
        const bool busy = now - int64_t(userAtSec.load()) * 1000 < PAIR_BUSY_FOR;
        nextPair = timebase::uptimeMs() + (busy ? PAIR_EVERY : PAIR_EVERY_IDLE);
      }
#endif
      continue;
    }
    if (s.agentId != agentId) {  // just started, or registered again
      agentId = s.agentId;
      configWanted = true;
      nextConfig = nextHeartbeat = nextFlush = 0;
      flushDelay = FLUSH_EVERY;
    }
    statusChanged |= agent::takeStatusChanged();
    if (configWanted && now >= nextConfig) {
      configWanted = !fetchConfig();
      nextConfig = now + CONFIG_RETRY;
    } else if (now >= nextHeartbeat ||
               (statusChanged && now - lastHeartbeat >= HEARTBEAT_MIN_GAP)) {
      lastHeartbeat = now;
      nextHeartbeat = now + HEARTBEAT_EVERY;
      statusChanged = false;
      heartbeat(configWanted);
    } else if (now >= nextFlush && event_queue::pending() > 0) {
      if (flushOne()) {
        flushDelay = FLUSH_EVERY;
        nextFlush = now + 500;
      } else {
        nextFlush = now + flushDelay;
        flushDelay = std::min(flushDelay * 2, MAX_BACKOFF);
      }
    } else if (now >= nextReport) {
      nextReport = now + 5000;
      sendScanReports();
    }
  }
}

void requestRegister(const std::string& apiUrl, const std::string& installKey) {
  Lock l(mutex);
  wantedUrl = apiUrl;
  wantedKey = installKey;
  registerWanted = true;
  state.registering = true;
  state.message.clear();
}

void requestDisconnect() { disconnectWanted = true; }

void userIsHere() { userAtSec = static_cast<uint32_t>(timebase::uptimeMs() / 1000); }

View view() {
  Lock l(mutex);
  return state;
}

int64_t lastPassAt() { return int64_t(passAtSec.load()) * 1000; }

}  // namespace syncer

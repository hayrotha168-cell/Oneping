#include "web.h"

#include <ArduinoJson.h>
#include <Update.h>
#include <WebServer.h>
#include <netutil.h>

#include "agent.h"
#include "board.h"
#include "event_queue.h"
#include "logo.h"
#include "net.h"
#include "page.h"
#include "settings.h"
#include "setup.h"
#include "sync.h"
#include "timebase.h"
#include "version.h"

// Development only: with an (ignored) file src/dev_capture.h, GET /screen.raw returns the picture on
// the touchscreen (1024x600 RGB565), without a login.
#if __has_include("dev_capture.h")
#include "screen.h"
#endif

namespace web {

static WebServer server(80);
static int64_t restartAt = 0;
static String uploadError;
static bool uploadAllowed = false;

static void sendJson(int status, JsonDocument& doc) {
  String out;
  serializeJson(doc, out);
  server.sendHeader("Cache-Control", "no-store");
  server.send(status, "application/json", out);
}

static void sendOk() {
  JsonDocument doc;
  doc["ok"] = true;
  sendJson(200, doc);
}

static void sendError(int status, const String& message) {
  JsonDocument doc;
  doc["error"] = message;
  sendJson(status, doc);
}

// The page asks for a login as soon as a password was set, also after the agent is disconnected.
static bool loggedIn() {
  const Settings s = settings::get();
  return s.adminPassword.empty() || server.authenticate("admin", s.adminPassword.c_str());
}

static bool requireLogin() {
  if (loggedIn()) return true;
  delay(300);
  server.requestAuthentication(BASIC_AUTH, "OnePing agent (user: admin)");
  return false;
}

// Other websites cannot send this header without the browser asking this board first, so they
// cannot use a saved login to change anything here.
static bool fromOurPage() { return server.header("X-OnePing") == "1"; }

static bool requireAction() {
  if (!requireLogin()) return false;
  if (fromOurPage()) return true;
  sendError(403, "Use the OnePing page");
  return false;
}

static bool readBody(JsonDocument& doc) {
  if (server.hasArg("plain") && !deserializeJson(doc, server.arg("plain"))) return true;
  sendError(400, "Bad request");
  return false;
}

static void handleStatus() {
  if (!requireLogin()) return;
  const Settings s = settings::get();
  const syncer::View v = syncer::view();
  const agent::Config c = agent::config();
  JsonDocument doc;
  doc["version"] = AGENT_VERSION;
  doc["hostname"] = net::hostname();
  doc["link"] = net::linkName();
  doc["ip"] = net::ip() ? core::ipv4ToString(net::ip()) : "";
  doc["registered"] = s.registered();
  doc["has_password"] = !s.adminPassword.empty();
  doc["api_url"] = s.apiUrl.empty() ? std::string(DEFAULT_API_URL) : s.apiUrl;
  doc["wifi_ssid"] = s.wifiSsid;
  doc["connected"] = v.connected;
  doc["registering"] = v.registering;
  doc["message"] = v.message;
  doc["time_ok"] = timebase::valid();
  doc["last_sync_at"] = v.lastSyncAt;
  doc["pending_events"] = event_queue::pending();
  doc["site_name"] = c.siteName;
  doc["device_total"] = c.total;
  doc["free_memory"] = ESP.getFreeHeap();
  doc["min_free_memory"] = ESP.getMinFreeHeap();
  doc["uptime_sec"] = timebase::uptimeMs() / 1000;
  JsonArray list = doc["devices"].to<JsonArray>();
  for (const agent::Device& d : agent::devices()) {
    JsonObject o = list.add<JsonObject>();
    o["name"] = d.name;
    o["ip"] = d.address;
    o["status"] = core::statusName(d.state.status);
    if (d.state.latencyMs >= 0) o["latency_ms"] = d.state.latencyMs;
  }
  sendJson(200, doc);
}

static void handleSetup() {
  if (!requireAction()) return;
  if (settings::get().registered())
    return sendError(409, "Already connected. Disconnect it on the dashboard first.");
  JsonDocument body;
  if (!readBody(body)) return;
  setup_form::Input in;
  in.apiUrl = body["api_url"] | "";
  in.installKey = body["install_key"] | "";
  in.password = body["password"] | "";
  in.wifiSsid = body["wifi_ssid"] | "";
  in.wifiPassword = body["wifi_password"] | "";
  const std::string error = setup_form::submit(in);
  if (!error.empty()) return sendError(400, error.c_str());
  sendOk();
}

static void handleWifi() {
  if (!requireAction()) return;
  JsonDocument body;
  if (!readBody(body)) return;
  const std::string ssid = body["wifi_ssid"] | "";
  const std::string password = body["wifi_password"] | "";
  const std::string error = setup_form::checkWifi(ssid, password);
  if (!error.empty()) return sendError(400, error.c_str());
  settings::saveWifi(ssid, ssid.empty() ? "" : password);
  net::wifiSettingsChanged();
  sendOk();
}

static void handleRestart() {
  if (!requireAction()) return;
  sendOk();
  restartAt = timebase::uptimeMs() + 1000;
}

static void handleFirmwareData() {
  HTTPUpload& up = server.upload();
  if (up.status == UPLOAD_FILE_START) {
    uploadError = "";
    // Never before the first setup: without a password anyone on the network could do it.
    uploadAllowed = !settings::get().adminPassword.empty() && loggedIn() && fromOurPage();
    if (uploadAllowed && !Update.begin(UPDATE_SIZE_UNKNOWN)) uploadError = Update.errorString();
  } else if (!uploadAllowed) {
    return;
  } else if (up.status == UPLOAD_FILE_WRITE) {
    if (!uploadError.length() && Update.write(up.buf, up.currentSize) != up.currentSize)
      uploadError = Update.errorString();
  } else if (up.status == UPLOAD_FILE_END) {
    if (!uploadError.length() && !Update.end(true)) uploadError = Update.errorString();
  } else if (up.status == UPLOAD_FILE_ABORTED) {
    Update.abort();
    uploadError = "Upload stopped";
  }
}

static void handleFirmwareDone() {
  if (!requireAction()) return;
  if (!uploadAllowed) return sendError(403, "Connect the agent to a site first");
  uploadAllowed = false;
  if (uploadError.length()) return sendError(400, uploadError);
  sendOk();
  restartAt = timebase::uptimeMs() + 1500;
}

void begin() {
  static const char* headers[] = {"X-OnePing"};
  server.collectHeaders(headers, 1);
  server.on("/", HTTP_GET, [] {
    if (!requireLogin()) return;
    server.sendHeader("Cache-Control", "no-store");
    server.sendHeader("X-Frame-Options", "DENY");
    server.send_P(200, "text/html; charset=utf-8", PAGE);
  });
  server.on("/logo.png", HTTP_GET, [] {
    server.sendHeader("Cache-Control", "max-age=86400");
    server.send_P(200, "image/png", reinterpret_cast<const char*>(LOGO_PNG), sizeof LOGO_PNG);
  });
  server.on("/api/status", HTTP_GET, handleStatus);
  server.on("/api/setup", HTTP_POST, handleSetup);
  server.on("/api/wifi", HTTP_POST, handleWifi);
  server.on("/api/restart", HTTP_POST, handleRestart);
  server.on("/api/firmware", HTTP_POST, handleFirmwareDone, handleFirmwareData);
#if __has_include("dev_capture.h") && HAS_SCREEN
  server.on("/screen.raw", HTTP_GET, [] {
    const uint8_t* p = screen::pixels();
    if (!p) return server.send(503, "text/plain", "no screen");
    const size_t size = screen::WIDTH * screen::HEIGHT * 2;
    server.setContentLength(size);
    server.send(200, "application/octet-stream", "");
    for (size_t i = 0; i < size; i += 4096)
      server.sendContent(reinterpret_cast<const char*>(p + i), std::min<size_t>(4096, size - i));
  });
#endif
  server.onNotFound([] { server.send(404, "text/plain", "Not found"); });
  server.begin();
}

void loop() {
  server.handleClient();
  if (restartAt && timebase::uptimeMs() >= restartAt) ESP.restart();
}

}  // namespace web

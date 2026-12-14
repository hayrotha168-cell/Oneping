#include "web.h"

#include <ArduinoJson.h>
#include <Update.h>
#include <WebServer.h>
#include <netutil.h>

#include "agent.h"
#include "event_queue.h"
#include "net.h"
#include "page.h"
#include "settings.h"
#include "sync.h"
#include "timebase.h"
#include "version.h"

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

// "" = fine. An empty name means "no WiFi".
static String checkWifi(const std::string& ssid, const std::string& password) {
  if (ssid.size() > 32) return "WiFi name is too long";
  if (!password.empty() && (password.size() < 8 || password.size() > 63))
    return "WiFi password must have 8 to 63 characters";
  return "";
}

static void handleSetup() {
  if (!requireAction()) return;
  const Settings s = settings::get();
  if (s.registered())
    return sendError(409, "Already connected. Disconnect it on the dashboard first.");
  JsonDocument body;
  if (!readBody(body)) return;
  const std::string apiUrl = body["api_url"] | "";
  const std::string key = body["install_key"] | "";
  const std::string password = body["password"] | "";
  const std::string ssid = body["wifi_ssid"] | "";
  const std::string wifiPassword = body["wifi_password"] | "";
  const core::ApiUrl url = core::parseApiUrl(apiUrl);
  if (!url.ok) return sendError(400, url.error.c_str());
  if (key.empty() || key.size() > 64) return sendError(400, "Enter the install key");
  if (s.adminPassword.empty() && (password.size() < 8 || password.size() > 63))
    return sendError(400, "Choose a page password with 8 to 63 characters");
  const String wifiError = checkWifi(ssid, wifiPassword);
  if (wifiError.length()) return sendError(400, wifiError);
  if (s.adminPassword.empty()) settings::saveAdminPassword(password);
  // Same name and no password typed (a second try with another key): keep the saved password.
  if (!ssid.empty() && (ssid != s.wifiSsid || !wifiPassword.empty())) {
    settings::saveWifi(ssid, wifiPassword);
    net::wifiSettingsChanged();
  }
  syncer::requestRegister(apiUrl, key);
  sendOk();
}

static void handleWifi() {
  if (!requireAction()) return;
  JsonDocument body;
  if (!readBody(body)) return;
  const std::string ssid = body["wifi_ssid"] | "";
  const std::string password = body["wifi_password"] | "";
  const String error = checkWifi(ssid, password);
  if (error.length()) return sendError(400, error);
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
  server.on("/api/status", HTTP_GET, handleStatus);
  server.on("/api/setup", HTTP_POST, handleSetup);
  server.on("/api/wifi", HTTP_POST, handleWifi);
  server.on("/api/restart", HTTP_POST, handleRestart);
  server.on("/api/firmware", HTTP_POST, handleFirmwareDone, handleFirmwareData);
  server.onNotFound([] { server.send(404, "text/plain", "Not found"); });
  server.begin();
}

void loop() {
  server.handleClient();
  if (restartAt && timebase::uptimeMs() >= restartAt) ESP.restart();
}

}  // namespace web

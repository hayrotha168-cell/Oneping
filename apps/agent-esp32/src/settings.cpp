#include "settings.h"

#include <LittleFS.h>
#include <Preferences.h>

#include "lock.h"

namespace settings {

static Mutex mutex;
static Settings current;
static Preferences prefs;

static std::string load(const char* key) {
  return prefs.isKey(key) ? prefs.getString(key, "").c_str() : "";
}

static void store(const char* key, const std::string& value) {
  if (!value.empty()) {
    prefs.putString(key, value.c_str());
  } else if (prefs.isKey(key)) {
    prefs.remove(key);
  }
}

void begin() {
  Lock l(mutex);
  prefs.begin("oneping", false);
  current.apiUrl = load("api_url");
  current.agentId = load("agent_id");
  current.token = load("token");
  current.adminPassword = load("admin_pw");
  current.generatedPassword = !load("pw_auto").empty();
  current.doubleTap = load("dbl_tap") != "off";
  current.wifiSsid = load("wifi_ssid");
  current.wifiPassword = load("wifi_pw");
}

Settings get() {
  Lock l(mutex);
  return current;
}

void saveRegistration(const std::string& apiUrl, const std::string& agentId,
                      const std::string& token) {
  Lock l(mutex);
  current.apiUrl = apiUrl;
  current.agentId = agentId;
  current.token = token;
  store("api_url", apiUrl);
  store("agent_id", agentId);
  store("token", token);
}

void clearRegistration() {
  Lock l(mutex);
  current.agentId.clear();
  current.token.clear();
  store("agent_id", "");
  store("token", "");
}

void saveAdminPassword(const std::string& password, bool generated) {
  Lock l(mutex);
  current.adminPassword = password;
  store("admin_pw", password);
  current.generatedPassword = generated;
  store("pw_auto", generated ? "1" : "");
}

void saveDoubleTap(bool on) {
  Lock l(mutex);
  current.doubleTap = on;
  store("dbl_tap", on ? "" : "off");
}

void saveWifi(const std::string& ssid, const std::string& password) {
  Lock l(mutex);
  current.wifiSsid = ssid;
  current.wifiPassword = password;
  store("wifi_ssid", ssid);
  store("wifi_pw", password);
}

int firmwareTries(const std::string& sha256) {
  Lock l(mutex);
  return load("fw_sha") == sha256 ? prefs.getInt("fw_tries", 0) : 0;
}

void countFirmwareTry(const std::string& sha256) {
  const int tries = firmwareTries(sha256) + 1;
  Lock l(mutex);
  store("fw_sha", sha256);
  prefs.putInt("fw_tries", tries);
}

void factoryReset() {
  Lock l(mutex);
  prefs.clear();
  current = Settings();
  LittleFS.format();
}

}  // namespace settings

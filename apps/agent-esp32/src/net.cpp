#include "net.h"

#include <ETH.h>
#include <ESPmDNS.h>
#include <WiFi.h>
#include <esp_mac.h>

#include "settings.h"
#include "timebase.h"

namespace net {

static const int64_t WIFI_AFTER_MS = 20 * 1000;             // no cable network for this long
static const int64_t SETUP_WIFI_AFTER_MS = 30 * 1000;       // not set up yet
static const int64_t RESCUE_WIFI_AFTER_MS = 5 * 60 * 1000;  // set up, but no network at all
static const int64_t SETUP_WIFI_LINGER_MS = 3 * 60 * 1000;  // so the setup page can finish

static volatile bool ethIp = false;
static volatile bool wifiIp = false;
static volatile bool wifiChanged = false;
static bool wifiStarted = false;
static bool apOn = false;
static int64_t ethLostAt = 0;
static int64_t offlineSince = 0;
static int64_t onlineSince = 0;
static std::string name;

static uint32_t hostOrder(const IPAddress& a) {
  return (uint32_t(a[0]) << 24) | (uint32_t(a[1]) << 16) | (uint32_t(a[2]) << 8) | a[3];
}

static void onEvent(WiFiEvent_t event) {
  switch (event) {
    case ARDUINO_EVENT_ETH_START: ETH.setHostname(name.c_str()); break;
    case ARDUINO_EVENT_ETH_GOT_IP: ethIp = true; break;
    case ARDUINO_EVENT_ETH_DISCONNECTED:
    case ARDUINO_EVENT_ETH_STOP: ethIp = false; break;
    case ARDUINO_EVENT_WIFI_STA_GOT_IP: wifiIp = true; break;
    case ARDUINO_EVENT_WIFI_STA_LOST_IP:
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED:
    case ARDUINO_EVENT_WIFI_STA_STOP: wifiIp = false; break;
    default: break;
  }
}

void begin() {
  uint8_t mac[6];
  esp_efuse_mac_get_default(mac);  // every chip has it; on the ESP32 it is also the WiFi address
  char buf[24];
  snprintf(buf, sizeof buf, "oneping-esp32-%02x%02x", mac[4], mac[5]);
  name = buf;
  WiFi.persistent(false);
  WiFi.setHostname(name.c_str());
  WiFi.onEvent(onEvent);
  if (!ETH.begin()) log_e("Ethernet did not start");
  MDNS.begin(name.c_str());
  MDNS.addService("http", "tcp", 80);
}

static void stopWifi() {
  if (!wifiStarted) return;
  WiFi.disconnect(false);
  if (!apOn) WiFi.mode(WIFI_OFF);
  wifiStarted = false;
  wifiIp = false;
}

static void startAp(const Settings& s) {
  WiFi.mode(wifiStarted ? WIFI_AP_STA : WIFI_AP);
  // Open only until the first setup; afterwards it needs the page's password.
  apOn = s.adminPassword.empty() ? WiFi.softAP(name.c_str())
                                 : WiFi.softAP(name.c_str(), s.adminPassword.c_str());
  if (apOn) Serial.printf("setup WiFi \"%s\": open http://192.168.4.1\n", name.c_str());
}

static void stopAp() {
  WiFi.softAPdisconnect(false);
  apOn = false;
  WiFi.mode(wifiStarted ? WIFI_STA : WIFI_OFF);
}

void loop() {
  static int64_t last = 0;
  const int64_t now = timebase::uptimeMs();
  if (now - last < 1000) return;
  last = now;
  const Settings s = settings::get();

  if (wifiChanged) {
    wifiChanged = false;
    stopWifi();
    if (!ethIp) ethLostAt = now - WIFI_AFTER_MS;
  }
  if (ethIp) {
    ethLostAt = now;
    stopWifi();
  } else if (!wifiStarted && !s.wifiSsid.empty() && now - ethLostAt >= WIFI_AFTER_MS) {
    WiFi.mode(apOn ? WIFI_AP_STA : WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(s.wifiSsid.c_str(), s.wifiPassword.c_str());
    wifiStarted = true;
  }

  if (online()) {
    if (onlineSince == 0) {
      onlineSince = now;
      Serial.printf("network: %s, open http://%s.local or http://%s\n", linkName(), name.c_str(),
                    (ethIp ? ETH.localIP() : WiFi.localIP()).toString().c_str());
    }
    offlineSince = now;
    if (apOn && now - onlineSince > SETUP_WIFI_LINGER_MS) stopAp();
  } else {
    onlineSince = 0;
    const int64_t wait = s.registered() ? RESCUE_WIFI_AFTER_MS : SETUP_WIFI_AFTER_MS;
    if (!apOn && now - offlineSince > wait) startAp(s);
  }
}

bool online() { return ethIp || wifiIp; }
const char* linkName() { return ethIp ? "lan" : wifiIp ? "wifi" : "none"; }
uint32_t ip() { return ethIp ? hostOrder(ETH.localIP()) : wifiIp ? hostOrder(WiFi.localIP()) : 0; }
uint32_t mask() {
  return ethIp ? hostOrder(ETH.subnetMask()) : wifiIp ? hostOrder(WiFi.subnetMask()) : 0;
}
uint32_t gateway() {
  return ethIp ? hostOrder(ETH.gatewayIP()) : wifiIp ? hostOrder(WiFi.gatewayIP()) : 0;
}
std::string hostname() { return name; }
void wifiSettingsChanged() { wifiChanged = true; }

}  // namespace net

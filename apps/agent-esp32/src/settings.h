#pragma once
#include <string>

// Settings kept in NVS. The token and passwords are never logged or sent to the web page.
struct Settings {
  std::string apiUrl;
  std::string agentId;
  std::string token;
  std::string adminPassword;  // web page login (user "admin") and the setup WiFi's password
  std::string wifiSsid;
  std::string wifiPassword;
  bool registered() const { return !token.empty(); }
};

namespace settings {
void begin();
Settings get();
void saveRegistration(const std::string& apiUrl, const std::string& agentId,
                      const std::string& token);
void clearRegistration();
void saveAdminPassword(const std::string& password);
void saveWifi(const std::string& ssid, const std::string& password);
void factoryReset();  // settings, cached config and queue
}  // namespace settings

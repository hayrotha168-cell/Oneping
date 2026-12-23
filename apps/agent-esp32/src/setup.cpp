#include "setup.h"

#include <netutil.h>

#include "net.h"
#include "settings.h"
#include "sync.h"

namespace setup_form {

std::string checkWifi(const std::string& ssid, const std::string& password) {
  if (ssid.size() > 32) return "WiFi name is too long";
  if (!password.empty() && (password.size() < 8 || password.size() > 63))
    return "WiFi password must have 8 to 63 characters";
  return "";
}

std::string submit(const Input& in) {
  const Settings s = settings::get();
  const core::ApiUrl url = core::parseApiUrl(in.apiUrl);
  if (!url.ok) return url.error.c_str();
  if (in.installKey.empty() || in.installKey.size() > 64) return "Enter the install key";
  if (s.adminPassword.empty() && (in.password.size() < 8 || in.password.size() > 63))
    return "Choose a page password with 8 to 63 characters";
  const std::string wifiError = checkWifi(in.wifiSsid, in.wifiPassword);
  if (!wifiError.empty()) return wifiError;
  if (s.adminPassword.empty()) settings::saveAdminPassword(in.password);
  // Same name and no password typed (a second try with another key): keep the saved password.
  if (!in.wifiSsid.empty() && (in.wifiSsid != s.wifiSsid || !in.wifiPassword.empty())) {
    settings::saveWifi(in.wifiSsid, in.wifiPassword);
    net::wifiSettingsChanged();
  }
  syncer::requestRegister(in.apiUrl, in.installKey);
  return "";
}

}  // namespace setup_form

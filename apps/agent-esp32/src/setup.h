#pragma once
#include <string>

// First setup, from the web page or the touchscreen.
namespace setup_form {

struct Input {
  std::string apiUrl;
  std::string installKey;
  std::string password;  // for the web page; only needed when none is saved yet
  std::string wifiSsid;
  std::string wifiPassword;
};

// Checks and saves the input and starts registering. "" = started, otherwise what is wrong.
std::string submit(const Input& in);
// "" = fine. An empty name means "no WiFi".
std::string checkWifi(const std::string& ssid, const std::string& password);

}  // namespace setup_form

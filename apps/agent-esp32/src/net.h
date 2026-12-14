#pragma once
#include <cstdint>
#include <string>

// LAN cable first; the saved WiFi only while the cable has no network. With neither, the board opens
// its own WiFi for setup.
namespace net {
void begin();
void loop();  // call often from the main loop
bool online();
const char* linkName();  // "lan" | "wifi" | "none"
uint32_t ip();           // host order; 0 = none
uint32_t mask();
uint32_t gateway();
std::string hostname();  // "oneping-esp32-a1b2"
void wifiSettingsChanged();
}  // namespace net

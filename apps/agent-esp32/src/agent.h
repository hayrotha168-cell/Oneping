#pragma once
#include <monitor.h>
#include <payload.h>

#include <cstdint>
#include <string>
#include <vector>

// The monitored devices and their states, shared by the ping, sync and web tasks.
namespace agent {

constexpr size_t MAX_DEVICES = 250;

struct Device {
  std::string id;
  std::string name;
  std::string address;
  core::DeviceState state;
};

struct Config {
  int64_t version = 0;  // 0 = none yet
  std::string siteName;
  uint32_t intervalSec = 30;
  uint32_t timeoutMs = 1000;
  core::Rules rules;
  size_t total = 0;  // devices in the config, also those over MAX_DEVICES
};

void begin();  // loads the cached config and the last states
Config config();
std::vector<Device> devices();
std::vector<core::StatusView> statuses();
// Parses and stores GET /api/agent/config; false = not a usable config.
bool applyConfig(const char* json, size_t length, bool save);
void clear();               // the agent was disconnected
bool takeStatusChanged();   // set by status changes, cleared by the sync task
void pingTask(void*);
int64_t lastRoundAt();  // uptime ms, for the watchdog

}  // namespace agent

#pragma once
// Request bodies of the agent API (packages/shared/src/agent.ts, pairing.ts and scan.ts). Built by appending to
// one string: a JSON document in memory next to it would not fit for big sites.
#include <cstdint>
#include <string>
#include <vector>

#include "monitor.h"

namespace core {

// One event as stored in the offline queue on flash (fixed size).
struct EventRecord {
  char id[37];
  char deviceId[37];
  uint8_t kind;  // EventKind
  uint8_t reserved = 0;
  int32_t latencyMs;    // -1 = null
  int64_t downtimeSec;  // -1 = null
  int64_t occurredAt;   // unix ms
};
bool validEvent(const EventRecord& e);
bool isUuid(const char* s);

// RFC 4122 v4 from 16 random bytes.
std::string uuidV4(const uint8_t random[16]);

struct StatusView {
  std::string deviceId;
  Status status;
  int32_t latencyMs;
};

extern const uint16_t SCAN_PORTS[15];
constexpr size_t SCAN_PORT_COUNT = 15;

struct ScanHost {
  uint32_t ip;
  uint8_t mac[6];
  bool hasMac;
  bool isGateway;
  int32_t latencyMs;  // -1 = only answered ARP or a port
  uint16_t ports;     // bit i = SCAN_PORTS[i] is open
};

void appendJsonString(std::string& out, const std::string& s);
std::string registerBody(const std::string& installKey, const std::string& hostname,
                         const std::string& version);
std::string pairBody(const std::string& secret, const std::string& hostname,
                     const std::string& localIp, const std::string& version);
std::string heartbeatBody(const std::vector<StatusView>& statuses, const std::string& hostname,
                          const std::string& localIp, const std::string& version);
std::string eventsBody(const std::vector<EventRecord>& events);
std::string scanRunningBody(const std::string& network);
std::string scanDoneBody(const std::string& network, const std::vector<ScanHost>& hosts);
std::string scanFailedBody(const std::string& error);

}  // namespace core

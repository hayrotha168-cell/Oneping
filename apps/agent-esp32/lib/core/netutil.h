#pragma once
// IPv4 and scan-range helpers (same rules as packages/shared/src/scan.ts). Addresses are host order.
#include <cstdint>
#include <string>

namespace core {

bool parseIpv4(const std::string& s, uint32_t& out);
std::string ipv4ToString(uint32_t ip);
bool isPrivateIpv4(uint32_t ip);

constexpr uint32_t MAX_SCAN_ADDRESSES = 1024;

struct ScanRange {
  bool ok = false;
  uint32_t first = 0;
  uint32_t last = 0;
  std::string network;  // what the dashboard shows, e.g. "192.168.1.0/24"
  std::string error;
};
// "192.168.1.0/24", "192.168.1.10-192.168.1.50", "192.168.1.10-50" or one address.
ScanRange parseScanRange(const std::string& input);
// The board's own network, cut to /24 when it is bigger than /22.
ScanRange ownNetwork(uint32_t ip, uint32_t mask);

// True when plain http is acceptable: only a test API on the local network.
bool isLocalHttpHost(const std::string& host);

struct ApiUrl {
  bool ok = false;
  bool tls = true;
  std::string host;
  uint16_t port = 443;
  std::string base;  // normalised, no trailing slash
  std::string error;
};
ApiUrl parseApiUrl(const std::string& input);

}  // namespace core

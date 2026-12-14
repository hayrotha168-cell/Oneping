#pragma once
#include <cstdint>
#include <vector>

namespace icmp {

struct Target {
  uint32_t ip = 0;     // host order
  int32_t rttMs = -1;  // -1 = no reply
  bool hasMac = false;
  uint8_t mac[6] = {0};
};

// Pings every target once, at most 6 at a time: the network stack remembers only 10 LAN addresses,
// and more would push each other out and look like lost pings. One caller at a time.
// With `arp`, also looks up who answered ARP (finds hosts that block ping).
// Returns false when the socket could not be opened (then nothing is known about the targets).
bool pingAll(std::vector<Target>& targets, uint32_t timeoutMs, bool arp = false);

}  // namespace icmp

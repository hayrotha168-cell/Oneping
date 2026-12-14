#include "netutil.h"

#include <cctype>
#include <cstdio>

namespace core {

static std::string trim(const std::string& s) {
  size_t a = 0, b = s.size();
  while (a < b && isspace(static_cast<unsigned char>(s[a]))) a++;
  while (b > a && isspace(static_cast<unsigned char>(s[b - 1]))) b--;
  return s.substr(a, b - a);
}

// Digits only, at most maxDigits; -1 when it is anything else.
static int parseSmall(const std::string& s, size_t maxDigits) {
  if (s.empty() || s.size() > maxDigits) return -1;
  int v = 0;
  for (char c : s) {
    if (c < '0' || c > '9') return -1;
    v = v * 10 + (c - '0');
  }
  return v;
}

bool parseIpv4(const std::string& s, uint32_t& out) {
  uint32_t n = 0;
  size_t start = 0;
  for (int i = 0; i < 4; i++) {
    const size_t dot = s.find('.', start);
    if ((i < 3) == (dot == std::string::npos)) return false;
    const size_t end = i < 3 ? dot : s.size();
    const int v = parseSmall(s.substr(start, end - start), 3);
    if (v < 0 || v > 255) return false;
    n = (n << 8) | static_cast<uint32_t>(v);
    start = end + 1;
  }
  out = n;
  return true;
}

std::string ipv4ToString(uint32_t ip) {
  char buf[16];
  snprintf(buf, sizeof buf, "%u.%u.%u.%u", static_cast<unsigned>(ip >> 24),
           static_cast<unsigned>((ip >> 16) & 255), static_cast<unsigned>((ip >> 8) & 255),
           static_cast<unsigned>(ip & 255));
  return buf;
}

bool isPrivateIpv4(uint32_t ip) {
  return (ip >> 24) == 10 || (ip >> 20) == ((172u << 4) | 1u) || (ip >> 16) == ((192u << 8) | 168u);
}

static ScanRange fail(const char* message) {
  ScanRange r;
  r.error = message;
  return r;
}

static ScanRange cidr(uint32_t ip, int prefix) {
  ScanRange r;
  const uint64_t size = 1ull << (32 - prefix);
  const uint32_t net = static_cast<uint32_t>(ip / size * size);
  r.first = size > 2 ? net + 1 : net;
  r.last = static_cast<uint32_t>(net + (size > 2 ? size - 2 : size - 1));
  r.network = ipv4ToString(net) + "/" + std::to_string(prefix);
  r.ok = true;
  return r;
}

ScanRange parseScanRange(const std::string& input) {
  static const char* kBad = "Enter a range like 192.168.1.0/24 or 192.168.1.10-50";
  const std::string s = trim(input);
  ScanRange r;
  const size_t slash = s.find('/');
  const size_t dash = s.find('-');
  if (slash != std::string::npos) {
    uint32_t ip;
    const int prefix = parseSmall(s.substr(slash + 1), 2);
    if (!parseIpv4(s.substr(0, slash), ip) || prefix < 0 || prefix > 32) return fail(kBad);
    r = cidr(ip, prefix);
  } else {
    const std::string a = dash == std::string::npos ? s : trim(s.substr(0, dash));
    const std::string b = dash == std::string::npos ? s : trim(s.substr(dash + 1));
    if (!parseIpv4(a, r.first)) return fail(kBad);
    const int tail = parseSmall(b, 3);
    if (tail > 255) return fail(kBad);
    if (tail >= 0) {
      r.last = (r.first & 0xFFFFFF00u) | static_cast<uint32_t>(tail);
    } else if (!parseIpv4(b, r.last)) {
      return fail(kBad);
    }
    r.network = r.first == r.last ? ipv4ToString(r.first)
                                  : ipv4ToString(r.first) + "-" + ipv4ToString(r.last);
    r.ok = true;
  }
  if (r.last < r.first) return fail(kBad);
  if (r.last - r.first + 1ull > MAX_SCAN_ADDRESSES) return fail("At most 1,024 addresses per scan");
  if (!isPrivateIpv4(r.first) || !isPrivateIpv4(r.last))
    return fail("Only private addresses can be scanned");
  return r;
}

ScanRange ownNetwork(uint32_t ip, uint32_t mask) {
  if (!isPrivateIpv4(ip)) return fail("This board has no private network address");
  int prefix = __builtin_popcount(mask);
  if (prefix < 22) prefix = 24;
  return cidr(ip, prefix);
}

bool isLocalHttpHost(const std::string& host) {
  uint32_t ip;
  return parseIpv4(host, ip) && isPrivateIpv4(ip);
}

ApiUrl parseApiUrl(const std::string& input) {
  ApiUrl u;
  u.error = "API URL must look like https://oneping.1dev.biz";
  std::string s = trim(input);
  while (!s.empty() && s.back() == '/') s.pop_back();
  size_t skip;
  if (s.compare(0, 8, "https://") == 0) {
    skip = 8;
  } else if (s.compare(0, 7, "http://") == 0) {
    skip = 7;
    u.tls = false;
    u.port = 80;
  } else {
    return u;
  }
  const std::string rest = s.substr(skip);
  const size_t colon = rest.find(':');
  u.host = rest.substr(0, colon);
  if (u.host.empty() || u.host.size() > 253) return u;
  for (char c : u.host)
    if (!isalnum(static_cast<unsigned char>(c)) && c != '.' && c != '-') return u;
  if (colon != std::string::npos) {
    const int port = parseSmall(rest.substr(colon + 1), 5);
    if (port < 1 || port > 65535) return u;
    u.port = static_cast<uint16_t>(port);
  }
  // The agent token must never cross the internet unencrypted.
  if (!u.tls && !isLocalHttpHost(u.host)) {
    u.error = "Use https:// (plain http works only with a private IP address, for testing)";
    return u;
  }
  u.base = s;
  u.ok = true;
  u.error.clear();
  return u;
}

}  // namespace core

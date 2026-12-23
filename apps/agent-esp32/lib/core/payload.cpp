#include "payload.h"

#include <cstdio>
#include <cstring>

#include "netutil.h"

namespace core {

// Same list as SCAN_PORTS in packages/shared/src/scan.ts.
const uint16_t SCAN_PORTS[15] = {21,  22,   23,   53,   80,   443,  445,  554,
                                 3389, 8000, 8080, 8291, 8443, 9100, 37777};

bool isUuid(const char* s) {
  if (strnlen(s, 37) != 36) return false;
  for (int i = 0; i < 36; i++) {
    const char c = s[i];
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (c != '-') return false;
    } else if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) {
      return false;
    }
  }
  return true;
}

bool validEvent(const EventRecord& e) {
  return isUuid(e.id) && isUuid(e.deviceId) && e.kind >= 1 && e.kind <= 3 && e.occurredAt > 0;
}

std::string uuidV4(const uint8_t random[16]) {
  uint8_t b[16];
  memcpy(b, random, 16);
  b[6] = (b[6] & 0x0F) | 0x40;
  b[8] = (b[8] & 0x3F) | 0x80;
  static const char* hex = "0123456789abcdef";
  std::string out;
  out.reserve(36);
  for (int i = 0; i < 16; i++) {
    if (i == 4 || i == 6 || i == 8 || i == 10) out += '-';
    out += hex[b[i] >> 4];
    out += hex[b[i] & 15];
  }
  return out;
}

void appendJsonString(std::string& out, const std::string& s) {
  out += '"';
  for (char ch : s) {
    const unsigned char c = static_cast<unsigned char>(ch);
    if (c == '"' || c == '\\') {
      out += '\\';
      out += ch;
    } else if (c < 0x20) {
      char buf[8];
      snprintf(buf, sizeof buf, "\\u%04x", c);
      out += buf;
    } else {
      out += ch;
    }
  }
  out += '"';
}

// int64 by hand: %lld is not reliable in every libc used here.
static std::string number(int64_t v) {
  if (v == 0) return "0";
  std::string s;
  const bool negative = v < 0;
  uint64_t u = negative ? 0 - static_cast<uint64_t>(v) : static_cast<uint64_t>(v);
  while (u > 0) {
    s.insert(s.begin(), static_cast<char>('0' + u % 10));
    u /= 10;
  }
  return negative ? "-" + s : s;
}

static std::string numberOrNull(int64_t v) { return v < 0 ? "null" : number(v); }

std::string registerBody(const std::string& installKey, const std::string& hostname,
                         const std::string& version) {
  std::string out = "{\"install_key\":";
  appendJsonString(out, installKey);
  out += ",\"hostname\":";
  appendJsonString(out, hostname);
  out += ",\"version\":";
  appendJsonString(out, version);
  return out + "}";
}

std::string pairBody(const std::string& secret, const std::string& hostname,
                     const std::string& localIp, const std::string& version) {
  std::string out = "{\"secret\":";
  appendJsonString(out, secret);
  out += ",\"hostname\":";
  appendJsonString(out, hostname);
  if (!localIp.empty()) {
    out += ",\"local_ip\":";
    appendJsonString(out, localIp);
  }
  out += ",\"version\":";
  appendJsonString(out, version);
  return out + "}";
}

std::string heartbeatBody(const std::vector<StatusView>& statuses, const std::string& hostname,
                          const std::string& localIp, const std::string& version) {
  std::string out;
  out.reserve(160 + statuses.size() * 100);
  out += "{\"agent_version\":";
  appendJsonString(out, version);
  out += ",\"hostname\":";
  appendJsonString(out, hostname);
  out += ",\"local_ip\":";
  if (localIp.empty()) {
    out += "null";
  } else {
    appendJsonString(out, localIp);
  }
  out += ",\"statuses\":[";
  bool first = true;
  for (const auto& s : statuses) {
    if (!first) out += ',';
    first = false;
    out += "{\"device_id\":";
    appendJsonString(out, s.deviceId);
    out += ",\"status\":\"";
    out += statusName(s.status);
    out += "\",\"latency_ms\":";
    out += numberOrNull(s.latencyMs);
    out += '}';
  }
  out += "]}";
  return out;
}

std::string eventsBody(const std::vector<EventRecord>& events) {
  std::string out;
  out.reserve(16 + events.size() * 220);
  out += "{\"events\":[";
  bool first = true;
  for (const auto& e : events) {
    if (!first) out += ',';
    first = false;
    out += "{\"id\":";
    appendJsonString(out, e.id);
    out += ",\"device_id\":";
    appendJsonString(out, e.deviceId);
    out += ",\"event\":\"";
    out += eventName(static_cast<EventKind>(e.kind));
    out += "\",\"latency_ms\":";
    out += numberOrNull(e.latencyMs);
    out += ",\"downtime_sec\":";
    out += numberOrNull(e.downtimeSec);
    out += ",\"occurred_at\":";
    out += number(e.occurredAt);
    out += '}';
  }
  out += "]}";
  return out;
}

std::string scanRunningBody(const std::string& network) {
  std::string out = "{\"status\":\"running\",\"network\":";
  appendJsonString(out, network);
  return out + "}";
}

std::string scanFailedBody(const std::string& error) {
  std::string out = "{\"status\":\"failed\",\"error\":";
  appendJsonString(out, error);
  return out + "}";
}

std::string scanDoneBody(const std::string& network, const std::vector<ScanHost>& hosts) {
  std::string out;
  out.reserve(80 + hosts.size() * 130);
  out += "{\"status\":\"done\",\"network\":";
  appendJsonString(out, network);
  out += ",\"hosts\":[";
  bool first = true;
  for (const auto& h : hosts) {
    if (!first) out += ',';
    first = false;
    out += "{\"ip\":\"" + ipv4ToString(h.ip) + "\",\"name\":null,\"mac\":";
    if (h.hasMac) {
      char mac[20];
      snprintf(mac, sizeof mac, "\"%02x:%02x:%02x:%02x:%02x:%02x\"", h.mac[0], h.mac[1], h.mac[2],
               h.mac[3], h.mac[4], h.mac[5]);
      out += mac;
    } else {
      out += "null";
    }
    out += ",\"latency_ms\":" + numberOrNull(h.latencyMs) + ",\"ports\":[";
    bool firstPort = true;
    for (size_t i = 0; i < SCAN_PORT_COUNT; i++) {
      if (!(h.ports & (1u << i))) continue;
      if (!firstPort) out += ',';
      firstPort = false;
      out += number(SCAN_PORTS[i]);
    }
    out += "],\"is_gateway\":";
    out += h.isGateway ? "true" : "false";
    out += '}';
  }
  out += "]}";
  return out;
}

}  // namespace core

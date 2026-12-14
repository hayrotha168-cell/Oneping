#include "scanner.h"

#include <Arduino.h>
#include <lwip/sockets.h>
#include <netutil.h>
#include <payload.h>

#include <algorithm>
#include <atomic>
#include <deque>

#include "icmp.h"
#include "lock.h"
#include "net.h"

namespace scanner {

static const uint32_t PING_TIMEOUT_MS = 800;
static const uint32_t PORT_TIMEOUT_MS = 400;
static const size_t PORTS_AT_ONCE = 5;
static const size_t PING_BATCH = 24;  // the monitoring pings get their turn in between
static const size_t MAX_HOSTS = 400;  // what fits in memory as one report

static Mutex mutex;
static std::deque<std::string> reports;
static std::string scanId;
static std::string range;
static std::atomic<bool> running{false};

static void report(const std::string& body) {
  Lock l(mutex);
  reports.push_back(body);
}

// Which of SCAN_PORTS accept a TCP connection.
static uint16_t openPorts(uint32_t ip) {
  uint16_t open = 0;
  for (size_t base = 0; base < core::SCAN_PORT_COUNT; base += PORTS_AT_ONCE) {
    int socks[PORTS_AT_ONCE];
    fd_set pending;
    FD_ZERO(&pending);
    int maxFd = -1;
    size_t waiting = 0;
    for (size_t i = 0; i < PORTS_AT_ONCE; i++) {
      socks[i] = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
      if (socks[i] < 0) continue;
      fcntl(socks[i], F_SETFL, fcntl(socks[i], F_GETFL, 0) | O_NONBLOCK);
      sockaddr_in to = {};
      to.sin_family = AF_INET;
      to.sin_port = htons(core::SCAN_PORTS[base + i]);
      to.sin_addr.s_addr = htonl(ip);
      if (connect(socks[i], reinterpret_cast<sockaddr*>(&to), sizeof to) == 0) {
        open |= 1u << (base + i);
      } else if (errno == EINPROGRESS) {
        FD_SET(socks[i], &pending);
        maxFd = std::max(maxFd, socks[i]);
        waiting++;
      }
    }
    const uint32_t started = millis();
    while (waiting > 0) {
      const uint32_t elapsed = millis() - started;
      if (elapsed >= PORT_TIMEOUT_MS) break;
      fd_set writable = pending;
      timeval tv = {0, static_cast<suseconds_t>((PORT_TIMEOUT_MS - elapsed) * 1000)};
      if (select(maxFd + 1, nullptr, &writable, nullptr, &tv) <= 0) break;
      for (size_t i = 0; i < PORTS_AT_ONCE; i++) {
        if (socks[i] < 0 || !FD_ISSET(socks[i], &writable)) continue;
        int err = 1;
        socklen_t len = sizeof err;
        getsockopt(socks[i], SOL_SOCKET, SO_ERROR, &err, &len);
        if (err == 0) open |= 1u << (base + i);
        FD_CLR(socks[i], &pending);
        waiting--;
      }
    }
    for (int s : socks)
      if (s >= 0) close(s);
  }
  return open;
}

static void run() {
  const core::ScanRange r =
      range.empty() ? core::ownNetwork(net::ip(), net::mask()) : core::parseScanRange(range);
  if (!r.ok) return report(core::scanFailedBody(r.error));
  report(core::scanRunningBody(r.network));
  const uint32_t gateway = net::gateway();
  std::vector<core::ScanHost> hosts;
  for (uint32_t ip = r.first; ip <= r.last;) {
    std::vector<icmp::Target> batch;
    for (; ip <= r.last && batch.size() < PING_BATCH; ip++) {
      if (ip == net::ip()) continue;
      icmp::Target t;
      t.ip = ip;
      batch.push_back(t);
    }
    if (!icmp::pingAll(batch, PING_TIMEOUT_MS, true))
      return report(core::scanFailedBody("The scan could not open a network socket"));
    for (const icmp::Target& t : batch) {
      if (t.rttMs < 0 && !t.hasMac) continue;
      if (hosts.size() >= MAX_HOSTS)
        return report(core::scanFailedBody(
            "More than 400 hosts answered: scan a smaller range with the ESP32 agent"));
      core::ScanHost h = {};
      h.ip = t.ip;
      h.latencyMs = t.rttMs;
      h.hasMac = t.hasMac;
      memcpy(h.mac, t.mac, 6);
      h.isGateway = t.ip == gateway;
      hosts.push_back(h);
    }
    vTaskDelay(pdMS_TO_TICKS(50));
  }
  for (core::ScanHost& h : hosts) h.ports = openPorts(h.ip);
  if (!net::online()) return report(core::scanFailedBody("The network went away during the scan"));
  report(core::scanDoneBody(r.network, hosts));
}

static void task(void*) {
  run();
  running = false;
  vTaskDelete(nullptr);
}

void start(const std::string& id, const std::string& wanted) {
  {
    // The heartbeat repeats a scan until the API hears that it runs.
    Lock l(mutex);
    if (running || !reports.empty() || id == scanId) return;
    scanId = id;
    range = wanted;
    running = true;
  }
  if (xTaskCreatePinnedToCore(task, "scan", 8192, nullptr, 1, nullptr, 1) != pdPASS) {
    running = false;
    report(core::scanFailedBody("Not enough memory to scan"));
  }
}

bool nextReport(std::string& id, std::string& body) {
  Lock l(mutex);
  if (reports.empty()) return false;
  id = scanId;
  body = reports.front();
  return true;
}

void reportSent() {
  Lock l(mutex);
  if (!reports.empty()) reports.pop_front();
}

}  // namespace scanner

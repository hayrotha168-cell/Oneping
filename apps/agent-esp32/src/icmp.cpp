#include "icmp.h"

#include <Arduino.h>
#include <esp_timer.h>
#include <lwip/etharp.h>
#include <lwip/icmp.h>
#include <lwip/inet_chksum.h>
#include <lwip/ip4.h>
#include <lwip/sockets.h>
#include <lwip/tcpip.h>

#include <algorithm>

#include "lock.h"

namespace icmp {

static const size_t IN_FLIGHT = 6;
static Mutex mutex;

struct Echo {
  icmp_echo_hdr header;
  uint8_t data[32];
};

struct Slot {
  Target* target = nullptr;
  uint16_t seq = 0;
  int64_t sentUs = 0;
};

struct ArpQuery {
  Target* target;
  SemaphoreHandle_t done;
};

// The ARP table belongs to the network task, so it is read from there.
static void arpLookup(void* arg) {
  auto* q = static_cast<ArpQuery*>(arg);
  ip4_addr_t addr;
  addr.addr = htonl(q->target->ip);
  netif* n = ip4_route(&addr);
  eth_addr* mac = nullptr;
  const ip4_addr_t* found = nullptr;
  if (n && etharp_find_addr(n, &addr, &mac, &found) >= 0 && mac) {
    memcpy(q->target->mac, mac->addr, 6);
    q->target->hasMac = true;
  }
  xSemaphoreGive(q->done);
}

static void findMac(Target& t) {
  ArpQuery q{&t, xSemaphoreCreateBinary()};
  if (!q.done) return;
  if (tcpip_callback(arpLookup, &q) == ERR_OK) xSemaphoreTake(q.done, portMAX_DELAY);
  vSemaphoreDelete(q.done);
}

static bool sendEcho(int sock, uint32_t ip, uint16_t id, uint16_t seq) {
  Echo echo;
  memset(&echo, 0x4F, sizeof echo);
  ICMPH_TYPE_SET(&echo.header, ICMP_ECHO);
  ICMPH_CODE_SET(&echo.header, 0);
  echo.header.chksum = 0;
  echo.header.id = htons(id);
  echo.header.seqno = htons(seq);
  echo.header.chksum = inet_chksum(&echo, sizeof echo);
  sockaddr_in to = {};
  to.sin_family = AF_INET;
  to.sin_addr.s_addr = htonl(ip);
  return sendto(sock, &echo, sizeof echo, 0, reinterpret_cast<sockaddr*>(&to), sizeof to) >= 0;
}

// Waits up to waitUs for a packet; true when it is an echo reply to us.
static bool receiveReply(int sock, int64_t waitUs, uint16_t id, uint16_t& seq, uint32_t& ip) {
  timeval tv;
  tv.tv_sec = static_cast<time_t>(waitUs / 1000000);
  tv.tv_usec = static_cast<suseconds_t>(waitUs % 1000000);
  setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  uint8_t buf[128];
  sockaddr_in from = {};
  socklen_t fromLen = sizeof from;
  const int n = recvfrom(sock, buf, sizeof buf, 0, reinterpret_cast<sockaddr*>(&from), &fromLen);
  if (n < static_cast<int>(sizeof(ip_hdr))) return false;
  const int headerLength = IPH_HL_BYTES(reinterpret_cast<ip_hdr*>(buf));
  if (n < headerLength + static_cast<int>(sizeof(icmp_echo_hdr))) return false;
  icmp_echo_hdr h;
  memcpy(&h, buf + headerLength, sizeof h);
  seq = ntohs(h.seqno);
  ip = ntohl(from.sin_addr.s_addr);
  return ICMPH_TYPE(&h) == ICMP_ER && ntohs(h.id) == id;
}

bool pingAll(std::vector<Target>& targets, uint32_t timeoutMs, bool arp) {
  Lock l(mutex);
  const int sock = socket(AF_INET, SOCK_RAW, IPPROTO_ICMP);
  if (sock < 0) return false;
  static uint16_t nextSeq = 0;
  const uint16_t id = static_cast<uint16_t>(esp_random());
  const int64_t timeoutUs = static_cast<int64_t>(timeoutMs) * 1000;
  Slot slots[IN_FLIGHT];
  size_t next = 0, busy = 0;

  auto finish = [&](Slot& s) {
    if (arp) findMac(*s.target);
    s.target = nullptr;
    busy--;
  };

  while (next < targets.size() || busy > 0) {
    for (Slot& s : slots) {
      if (s.target || next >= targets.size()) continue;
      Target& t = targets[next++];
      t.rttMs = -1;
      s.target = &t;
      s.seq = ++nextSeq;
      s.sentUs = esp_timer_get_time();
      busy++;
      if (!sendEcho(sock, t.ip, id, s.seq)) finish(s);
    }
    if (busy == 0) continue;

    // At most until the oldest ping times out.
    int64_t now = esp_timer_get_time();
    int64_t wait = timeoutUs;
    for (const Slot& s : slots)
      if (s.target) wait = std::min(wait, s.sentUs + timeoutUs - now);
    uint16_t seq = 0;
    uint32_t from = 0;
    const bool reply = receiveReply(sock, std::max<int64_t>(1000, wait), id, seq, from);
    now = esp_timer_get_time();
    for (Slot& s : slots) {
      if (!s.target) continue;
      const int64_t elapsed = now - s.sentUs;
      if (reply && s.seq == seq && s.target->ip == from) {
        if (elapsed <= timeoutUs) s.target->rttMs = static_cast<int32_t>(elapsed / 1000);
        finish(s);
      } else if (elapsed >= timeoutUs) {
        finish(s);
      }
    }
  }
  close(sock);
  return true;
}

}  // namespace icmp

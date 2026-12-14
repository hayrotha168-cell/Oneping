#pragma once
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

class Mutex {
 public:
  Mutex() : h_(xSemaphoreCreateMutex()) {}
  void lock() { xSemaphoreTake(h_, portMAX_DELAY); }
  void unlock() { xSemaphoreGive(h_); }

 private:
  SemaphoreHandle_t h_;
};

class Lock {
 public:
  explicit Lock(Mutex& m) : m_(m) { m_.lock(); }
  ~Lock() { m_.unlock(); }
  Lock(const Lock&) = delete;
  Lock& operator=(const Lock&) = delete;

 private:
  Mutex& m_;
};

package com.rewild.common

import org.slf4j.Logger
import java.time.Duration
import java.time.Instant

class StartupTimer(private val log: Logger) {
    private var last = System.nanoTime()

    init {
        log.info("Startup: module start at ${processAgeMs()} ms after process start")
    }

    fun mark(step: String) {
        val now = System.nanoTime()
        log.info("Startup: $step took ${(now - last) / 1_000_000} ms")
        last = now
    }

    fun ready() {
        mark("engine start until ready")
        log.info("Startup: ready at ${processAgeMs()} ms after process start")
    }

    private fun processAgeMs(): Long? = ProcessHandle.current().info().startInstant()
        .map { Duration.between(it, Instant.now()).toMillis() }
        .orElse(null)
}

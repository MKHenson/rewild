package com.rewild

import com.rewild.assets.S3Client
import com.typesafe.config.ConfigFactory
import com.zaxxer.hikari.HikariConfig
import io.ktor.server.config.HoconApplicationConfig
import io.ktor.server.engine.*
import io.ktor.server.netty.*
import kotlinx.coroutines.runBlocking
import org.flywaydb.core.Flyway
import java.net.HttpURLConnection
import java.net.URI

// Runs once at image build time under -XX:ArchiveClassesAtExit to record the classes a cold start loads.
fun main() {
    HoconApplicationConfig(ConfigFactory.load())
    Class.forName("org.postgresql.Driver")
    HikariConfig().driverClassName = "org.postgresql.Driver"
    Flyway.configure().locations("classpath:db/migration").validateMigrationNaming(true)
    S3Client(endpoint = "http://localhost:9000", accessKey = "cds", secretKey = "cds")

    val server = embeddedServer(Netty, port = 0) { cdsTrainingModule() }.start(wait = false)
    val port = runBlocking { server.engine.resolvedConnectors().first().port }

    listOf("GET" to "/health", "GET" to "/api/projects", "POST" to "/api/auth/refresh").forEach { (method, path) ->
        val conn = URI("http://localhost:$port$path").toURL().openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.setRequestProperty("Origin", "http://localhost")
        conn.responseCode
        conn.disconnect()
    }

    server.stop(0, 0)
}

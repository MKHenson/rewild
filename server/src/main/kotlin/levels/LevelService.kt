package com.rewild.levels

import com.rewild.assets.AssetCleanupService
import com.rewild.common.DeleteResult
import com.rewild.db.tables.LevelsTable
import com.rewild.db.tables.ProjectsTable
import com.rewild.models.Level
import com.rewild.models.SceneGraph
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.jetbrains.exposed.sql.*
import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
import org.jetbrains.exposed.sql.SqlExpressionBuilder.greater
import org.jetbrains.exposed.sql.SqlExpressionBuilder.isNull
import org.jetbrains.exposed.sql.transactions.transaction

private val json = Json { ignoreUnknownKeys = true }

class LevelService(private val cleanup: AssetCleanupService? = null) {

    fun getAll(userId: String): List<Level> = transaction {
        LevelsTable.selectAll()
            .where { (LevelsTable.userId eq userId) and LevelsTable.deletedAt.isNull() }
            .map { it.toLevel() }
    }

    fun getLiveByProject(projectId: String): List<Level> = transaction {
        LevelsTable.selectAll()
            .where { (LevelsTable.projectId eq projectId) and LevelsTable.deletedAt.isNull() }
            .map { it.toLevel() }
    }

    fun getById(userId: String, id: String): Level? = transaction {
        LevelsTable.selectAll()
            .where { (LevelsTable.id eq id) and (LevelsTable.userId eq userId) }
            .firstOrNull()
            ?.toLevel()
    }

    // Returns null if the id is already owned by a different user.
    fun upsert(userId: String, level: Level): Level? = transaction {
        val existing = LevelsTable.selectAll()
            .where { LevelsTable.id eq level.id }
            .firstOrNull()

        if (existing != null && existing[LevelsTable.userId] != userId) return@transaction null

        val record = level.copy(userId = userId)

        if (existing == null) {
            LevelsTable.insert {
                it[id] = record.id
                it[LevelsTable.userId] = userId
                it[projectId] = record.projectId
                it[name] = record.name
                it[hasTerrain] = record.hasTerrain
                it[startEvent] = record.startEvent
                it[sceneGraph] = json.encodeToString(record.sceneGraph)
                it[graph] = record.graph?.toString()
                it[updatedAt] = record.updatedAt
                it[syncedAt] = record.syncedAt
                it[deletedAt] = record.deletedAt
                it[syncError] = record.syncError
                it[chunksClearedAt] = record.chunksClearedAt
            }
        } else {
            LevelsTable.update({ LevelsTable.id eq record.id }) {
                it[projectId] = record.projectId
                it[name] = record.name
                it[hasTerrain] = record.hasTerrain
                it[startEvent] = record.startEvent
                it[sceneGraph] = json.encodeToString(record.sceneGraph)
                it[graph] = record.graph?.toString()
                it[updatedAt] = record.updatedAt
                it[syncedAt] = record.syncedAt
                it[deletedAt] = record.deletedAt
                it[syncError] = record.syncError
                // A clear never moves back: a device that has not seen it yet
                // can push an older value.
                it[chunksClearedAt] = laterOf(existing[chunksClearedAt], record.chunksClearedAt)
            }
        }

        record
    }

    fun getAllNewerThan(userId: String, since: Long): List<Level> = transaction {
        LevelsTable.selectAll()
            .where { (LevelsTable.userId eq userId) and (LevelsTable.updatedAt greater since) }
            .map { it.toLevel() }
    }

    // Tombstones the level, so the owner's other devices drop it on their next sync.
    // A project's start level cannot be deleted.
    fun delete(userId: String, id: String): DeleteResult {
        var projectId = ""
        val result = transaction {
            val existing = LevelsTable.selectAll()
                .where { LevelsTable.id eq id }
                .firstOrNull()

            if (existing == null || existing[LevelsTable.deletedAt] != null) return@transaction DeleteResult.NotFound
            if (existing[LevelsTable.userId] != userId) return@transaction DeleteResult.Forbidden

            projectId = existing[LevelsTable.projectId]
            val isStartLevel = ProjectsTable.selectAll()
                .where { (ProjectsTable.id eq projectId) and (ProjectsTable.levelId eq id) }
                .any()
            if (isStartLevel) return@transaction DeleteResult.Conflict

            val now = System.currentTimeMillis()
            LevelsTable.update({ LevelsTable.id eq id }) {
                it[deletedAt] = now
                it[updatedAt] = now
                it[syncedAt] = now
            }
            DeleteResult.Success
        }

        // Only once the tombstone is committed — a rolled-back delete must not lose blobs.
        if (result == DeleteResult.Success) cleanup?.cleanupLevel(userId, projectId, id)
        return result
    }

    private fun ResultRow.toLevel() = Level(
        id = this[LevelsTable.id],
        userId = this[LevelsTable.userId],
        projectId = this[LevelsTable.projectId],
        name = this[LevelsTable.name],
        hasTerrain = this[LevelsTable.hasTerrain],
        startEvent = this[LevelsTable.startEvent],
        sceneGraph = json.decodeFromString<SceneGraph>(this[LevelsTable.sceneGraph]),
        graph = this[LevelsTable.graph]?.let { json.parseToJsonElement(it) },
        updatedAt = this[LevelsTable.updatedAt],
        syncedAt = this[LevelsTable.syncedAt],
        deletedAt = this[LevelsTable.deletedAt],
        syncError = this[LevelsTable.syncError],
        chunksClearedAt = this[LevelsTable.chunksClearedAt]
    )
}

private fun laterOf(a: Long?, b: Long?): Long? = if (a == null) b else if (b == null) a else maxOf(a, b)


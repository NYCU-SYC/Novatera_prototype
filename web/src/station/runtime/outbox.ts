/**
 * Session records wait here until the server has them.
 *
 * A session can finish while the station is offline. The record is written to
 * the browser's own database on this device first and sent afterwards; it is
 * removed only after the server confirms it. Sending the same record twice is
 * safe: the server recognises the id.
 */
import { openDB, type IDBPDatabase } from 'idb'
import { ApiError, request } from '@/data/api'
import type { SessionRecord } from '@/core/session/types'

interface Pending {
  id: string
  record: SessionRecord
  pose: Blob | null
  poseFrames: number
  poseHz: number
  recordSent: boolean
  savedAt: number
}

export class Outbox {
  private db: Promise<IDBPDatabase> | null = null
  private memory = new Map<string, Pending>()
  private flushing = false
  private listeners = new Set<(pending: number) => void>()
  private sentListeners = new Set<(record: SessionRecord) => void>()

  private open(): Promise<IDBPDatabase> | null {
    if (this.db) return this.db
    try {
      this.db = openDB('novatera-station', 1, {
        upgrade(db) {
          db.createObjectStore('outbox', { keyPath: 'id' })
        },
      })
      return this.db
    } catch {
      return null
    }
  }

  onChange(cb: (pending: number) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  /** Called once the server has confirmed a record. */
  onSent(cb: (record: SessionRecord) => void): () => void {
    this.sentListeners.add(cb)
    return () => this.sentListeners.delete(cb)
  }

  async add(record: SessionRecord, pose: Blob | null, poseFrames: number, poseHz: number): Promise<void> {
    const item: Pending = { id: record.id, record, pose, poseFrames, poseHz, recordSent: false, savedAt: Date.now() }
    this.memory.set(item.id, item)
    try {
      await (await this.open())?.put('outbox', item)
    } catch {
      /* storage refused (private mode, full disk): the copy in memory is still sent while this page stays open */
    }
    await this.announce()
    void this.flush()
  }

  async pending(): Promise<Pending[]> {
    try {
      const db = await this.open()
      if (db) for (const item of (await db.getAll('outbox')) as Pending[]) if (!this.memory.has(item.id)) this.memory.set(item.id, item)
    } catch {
      /* fall back to what is in memory */
    }
    return [...this.memory.values()].sort((a, b) => a.savedAt - b.savedAt)
  }

  private async announce(): Promise<void> {
    const n = this.memory.size
    for (const cb of this.listeners) cb(n)
  }

  /** Tries to send everything waiting. Stops at the first network failure and leaves the rest for next time. */
  async flush(): Promise<void> {
    if (this.flushing) return
    this.flushing = true
    try {
      for (const item of await this.pending()) {
        try {
          if (!item.recordSent) {
            await request('/station/sessions', { method: 'POST', body: item.record, realm: 'station' })
            item.recordSent = true
            for (const cb of this.sentListeners) cb(item.record)
          }
          if (item.pose && item.poseFrames > 0) {
            await request(`/station/sessions/${item.id}/pose?hz=${item.poseHz}&frames=${item.poseFrames}`, { method: 'POST', raw: item.pose, realm: 'station', timeoutMs: 60_000 })
          }
        } catch (e) {
          if (e instanceof ApiError && (e.problem === 'offline' || e.problem === 'server' || e.problem === 'signedOut')) return
          // The server understood and refused (the person was archived, the record is malformed). Retrying cannot help;
          // the record is kept on this device, marked, so nothing is lost silently.
          if (!(e instanceof ApiError)) return
          if (!item.recordSent) continue
        }
        this.memory.delete(item.id)
        try {
          await (await this.open())?.delete('outbox', item.id)
        } catch {
          /* nothing to remove */
        }
        await this.announce()
      }
    } finally {
      this.flushing = false
    }
  }
}

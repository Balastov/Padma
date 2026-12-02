import { canChatWith, isManagerRoles, messageThreadKey } from './store.mjs'

// Read marks: the newest message time each user has seen in each thread.
// Messages sent before this feature appeared count as read (unreadSince).
export function initUnread(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS message_reads (
    userId TEXT NOT NULL REFERENCES users(id),
    threadKey TEXT NOT NULL,
    lastRead TEXT NOT NULL,
    PRIMARY KEY (userId, threadKey)
  );
  CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
  db.prepare(
    `INSERT OR IGNORE INTO app_meta (key, value) VALUES ('unreadSince', ?)`,
  ).run(new Date().toISOString())
  splitStudentThreads(db)
}

/**
 * Earlier a student's chat was one thread (key = student id) shared by all
 * staff, so an admin could read the student's talk with the teacher. Each
 * message moves to the thread of the pair that wrote it: staff messages to
 * the sender and the student, the student's own to their current teacher
 * (a student could write only to the teacher). Messages of a former teacher
 * stay with the current teacher, as the student and the teacher saw them.
 * Without a teacher the student's messages wait in the old thread.
 */
function splitStudentThreads(db) {
  const keys = db
    .prepare(
      `SELECT DISTINCT threadKey FROM messages WHERE instr(threadKey, ':') = 0`,
    )
    .all()
    .map((row) => row.threadKey)
  if (!keys.length) return
  const userOf = db.prepare('SELECT id, roles, teacherId FROM users WHERE id=?')
  const pair = (a, b) => [a, b].sort().join(':')
  const move = db.prepare('UPDATE messages SET threadKey=? WHERE id=?')
  const keepRead = db.prepare(
    `INSERT INTO message_reads (userId, threadKey, lastRead) VALUES (?,?,?)
     ON CONFLICT(userId, threadKey) DO UPDATE SET lastRead=max(lastRead, excluded.lastRead)`,
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const studentId of keys) {
      const teacherId = userOf.get(studentId)?.teacherId || ''
      const messages = db
        .prepare('SELECT id, senderId FROM messages WHERE threadKey=?')
        .all(studentId)
      const created = new Set()
      for (const { id, senderId } of messages) {
        let peerId = teacherId
        if (senderId !== studentId) {
          const roles = JSON.parse(userOf.get(senderId)?.roles || '[]')
          if (senderId === teacherId || isManagerRoles(roles) || !teacherId)
            peerId = senderId
        }
        if (!peerId) continue
        move.run(pair(studentId, peerId), id)
        created.add(peerId)
      }
      // Read marks follow the messages into the new threads.
      const reads = db
        .prepare('SELECT userId, lastRead FROM message_reads WHERE threadKey=?')
        .all(studentId)
      for (const { userId, lastRead } of reads) {
        if (userId !== studentId)
          keepRead.run(userId, pair(studentId, userId), lastRead)
        else
          for (const peerId of created)
            keepRead.run(studentId, pair(studentId, peerId), lastRead)
      }
      const left = db
        .prepare('SELECT 1 FROM messages WHERE threadKey=? LIMIT 1')
        .get(studentId)
      if (!left)
        db.prepare('DELETE FROM message_reads WHERE threadKey=?').run(studentId)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const fullName = (user) => [user.name, user.surname].filter(Boolean).join(' ')

export function markRead(db, userId, threadKey, upTo) {
  if (!upTo) return
  db.prepare(
    `INSERT INTO message_reads (userId, threadKey, lastRead) VALUES (?,?,?)
     ON CONFLICT(userId, threadKey) DO UPDATE SET lastRead=max(lastRead, excluded.lastRead)`,
  ).run(userId, threadKey, upTo)
}

/** Unread counts per chat peer and the newest unread message. */
export function unreadSummary(db, viewer, peers, getUser) {
  const since = db
    .prepare(`SELECT value FROM app_meta WHERE key='unreadSince'`)
    .get().value
  const readOf = db.prepare(
    'SELECT lastRead FROM message_reads WHERE userId=? AND threadKey=?',
  )
  const result = { total: 0, peers: {}, latest: null }
  for (const peer of peers) {
    if (!canChatWith(viewer, peer, db)) continue
    const threadKey = messageThreadKey(viewer, peer)
    const read = readOf.get(viewer.id, threadKey)?.lastRead
    const after = read && read > since ? read : since
    const where = 'threadKey=? AND senderId=? AND created>?'
    const count = db
      .prepare(`SELECT count(*) AS n FROM messages WHERE ${where}`)
      .get(threadKey, peer.id, after).n
    if (!count) continue
    result.peers[peer.id] = count
    result.total += count
    const last = db
      .prepare(
        `SELECT id, senderId, text, created FROM messages WHERE ${where}
         ORDER BY created DESC, rowid DESC LIMIT 1`,
      )
      .get(threadKey, peer.id, after)
    if (!result.latest || last.created > result.latest.created)
      result.latest = {
        ...last,
        peerId: peer.id,
        text: last.text.slice(0, 160),
        senderName: fullName(getUser(last.senderId) || peer),
      }
  }
  return result
}

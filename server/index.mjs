import { createServer } from 'node:http'
import {
  initHomework,
  homeworkRoute,
  canReadHomework,
  purgeDoneHomework,
} from './homework.mjs'
import {
  initFiles,
  filesRoute,
  purgeFiles,
  attachFiles,
  listFiles,
} from './files.mjs'
import { initLibrary, libraryRoute, canSeeLibraryItem } from './library.mjs'
import { initLessons, lessonsRoute } from './lessons.mjs'
import {
  canSeePlanFile,
  initPlans,
  issuePlanHomework,
  lessonPlanInfo,
  plansRoute,
} from './plans.mjs'
import { initVocab, vocabRoute } from './vocab.mjs'
import { initLexicon, lexiconRoute } from './lexicon.mjs'
import { initLexiconStudent, lexiconStudentRoute } from './lexiconStudent.mjs'
import { lexiconMetricsRoute } from './lexiconMetrics.mjs'
import {
  initAppearance,
  appearancePublicRoute,
  appearanceRoute,
} from './appearance.mjs'
import { readFile, stat } from 'node:fs/promises'
import { resolve, extname, sep, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  openStore,
  publicUser,
  privileged,
  staff,
  ROLES,
  hashPassword,
  verifyPassword,
  tokenHash,
  normalizePhone,
  canChatWith,
  messageThreadKey,
  isManagerRoles,
} from './store.mjs'
import { loadVapidKeys, sendPushToUser } from './push.mjs'
import { initUnread, markRead, unreadSummary } from './unread.mjs'
import { assignStudentAvatars, photoProblem, studentPhoto } from './avatars.mjs'
import { DEFAULT_TIME_ZONE, isTimeZone } from './timezone.mjs'
import { PHONE_INVALID } from './phone.mjs'
import {
  accessRoute,
  erasePasswords,
  initAccess,
  passwordDeadline,
  passwordsClosed,
  rpIdOf,
} from './access.mjs'
import {
  initQuazar,
  quazarConfig,
  quazarRoute,
  unlinkQuazar,
} from './quazar.mjs'

const fail = (status, message) => {
  throw Object.assign(new Error(message), { status })
}
const text = (value, max = 200) =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''
// Absent in the request keeps the current zone.
function timeZoneOf(data, current = DEFAULT_TIME_ZONE) {
  if (data.timeZone === undefined) return current
  if (!isTimeZone(data.timeZone)) fail(400, 'Выберите часовой пояс')
  return data.timeZone
}
const passwordValid = (value) =>
  typeof value === 'string' && value.length >= 8 && value.length <= 128
const QUAZAR_PHONE = 'Телефон привязан к Квазару и меняется только там'
const QUAZAR_PASSWORD = 'Аккаунт привязан к Квазару: вход только через Квазар'
const PASSWORDS_OFF = 'Вход по паролю отключён: войдите через Квазар'
const SESSION_TTL_SECONDS = 60 * 24 * 60 * 60
const SELF_SIGN_UP =
  'Пользователи регистрируются сами: «Зарегистрироваться» на странице входа'
const emailValid = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
export function createApp({
  dbPath = process.env.PADMA_DB || '.data/padma.sqlite',
  origins = (
    process.env.APP_ORIGIN ||
    'http://localhost:5173,http://127.0.0.1:5173,http://localhost:3001,http://127.0.0.1:3001'
  ).split(','),
  secure = process.env.NODE_ENV === 'production',
  filesDir = process.env.PADMA_FILES || join(dirname(dbPath), 'files'),
  quazar = quazarConfig(process.env, origins),
  rpID = rpIdOf(origins),
} = {}) {
  const db = openStore(dbPath)
  initQuazar(db)
  initAccess(db)
  initLessons(db)
  initHomework(db)
  initUnread(db)
  assignStudentAvatars(db)
  initVocab(db)
  initLexicon(db)
  initLexiconStudent(db)
  initAppearance(db)
  initLibrary(db)
  initPlans(db)
  const store = initFiles(db, filesDir)
  const vapid = loadVapidKeys(dbPath)
  const attempts = new Map()
  const getUser = (id) =>
    publicUser(
      db.prepare('SELECT * FROM users WHERE id=? AND archived=0').get(id),
    )
  const applyNotificationsFlag = (actor, target, data) => {
    if (typeof data.notificationsEnabled !== 'boolean') return undefined
    if (isManagerRoles(target.roles) && !privileged(actor))
      fail(403, 'Уведомления администратора может менять только администратор')
    return data.notificationsEnabled ? 1 : 0
  }
  const users = () =>
    db
      .prepare('SELECT * FROM users WHERE archived=0 ORDER BY name')
      .all()
      .map(publicUser)
  const canStudent = (user, student) =>
    student &&
    student.roles.includes('student') &&
    (privileged(user) ||
      student.teacherId === user.id ||
      student.id === user.id)
  // A chat file is readable by whoever can read its thread.
  const canReadThread = (viewer, key) => {
    const pair = key.split(':')
    if (pair.length !== 2 || !pair.includes(viewer.id)) return false
    const peer = getUser(pair.find((id) => id !== viewer.id))
    return (
      canChatWith(viewer, peer, db) && messageThreadKey(viewer, peer) === key
    )
  }
  store.access = {
    homework: (viewer, id) =>
      canReadHomework(db, viewer, getUser, { homeworkId: id }),
    submission: (viewer, id) =>
      canReadHomework(db, viewer, getUser, { submissionId: id }),
    library: (viewer, id) => canSeeLibraryItem(db, viewer, getUser, id),
    plan: (viewer, id) => canSeePlanFile(db, viewer, getUser, id),
    chat: (viewer, id) => {
      const message = db
        .prepare('SELECT threadKey FROM messages WHERE id=?')
        .get(id)
      return Boolean(message && canReadThread(viewer, message.threadKey))
    },
  }
  const purge = () =>
    Promise.all([
      purgeFiles(db, store).catch((error) =>
        console.error('Не удалось удалить устаревшие файлы', error),
      ),
      purgeDoneHomework(db, store).catch((error) =>
        console.error('Не удалось удалить выполненные задания', error),
      ),
    ])
  void purge()
  const purgeTimer = setInterval(purge, 36e5)
  purgeTimer.unref()
  // Study plans give homework when a lesson ends; one run at a time.
  let issuing = null
  const issuePlans = (now) => {
    issuing ??= issuePlanHomework(db, store, now).finally(() => {
      issuing = null
    })
    return issuing
  }
  const issueQuietly = () =>
    issuePlans().catch((error) =>
      console.error('Не удалось выдать задания по плану', error),
    )
  void issueQuietly()
  const planTimer = setInterval(issueQuietly, 6e4)
  planTimer.unref()
  // Stage 3.4: from the deadline on, passwords are off (only with Quazar set up:
  // a local copy without it keeps password sign-in). Hashes go once.
  const closed = () => {
    if (!quazar || !passwordsClosed(db)) return false
    erasePasswords(db, dbPath)
    return true
  }
  closed()
  const passwordTimer = setInterval(closed, 6e4)
  passwordTimer.unref()
  const cookie = (token) =>
    `padma_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? SESSION_TTL_SECONDS : 0}${secure ? '; Secure' : ''}`

  const dummyHash = hashPassword(randomBytes(24).toString('hex'))
  // Password attempts per connection address: 20 in 15 minutes.
  function countAttempt(key) {
    const now = Date.now()
    for (const [address, value] of attempts)
      if (now - value.since > 900000) attempts.delete(address)
    const attempt = attempts.get(key) || { count: 0, since: now }
    if (attempt.count >= 20)
      fail(429, 'Слишком много попыток. Повторите через 15 минут.')
    attempt.count++
    attempts.set(key, attempt)
  }
  /** New session for the user; returns its Set-Cookie value. */
  function startSession(userId, previous = '') {
    const now = Date.now()
    const nextToken = randomBytes(32).toString('hex')
    db.prepare('DELETE FROM sessions WHERE expires<?').run(now)
    if (previous)
      db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash(previous))
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(
      tokenHash(nextToken),
      userId,
      now + SESSION_TTL_SECONDS * 1000,
    )
    return cookie(nextToken)
  }
  // Account without a password (created through Quazar) never matches.
  async function checkPassword(userId, password, req) {
    countAttempt(req.socket.remoteAddress)
    if (closed()) return false
    if (typeof password !== 'string' || password.length > 128) return false
    const hash = db.prepare('SELECT password FROM users WHERE id=?').get(userId)
      ?.password
    const valid = await verifyPassword(password, hash || (await dummyHash))
    if (valid && hash) attempts.delete(req.socket.remoteAddress)
    return valid && Boolean(hash)
  }
  async function body(req, limit = 3500000) {
    if (!req.headers['content-type']?.startsWith('application/json'))
      fail(415, 'Ожидается JSON')
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit) fail(413, 'Слишком большой запрос')
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        fail(400, 'Некорректный запрос')
      return parsed
    } catch {
      fail(400, 'Некорректный запрос')
    }
  }
  const server = createServer(async (req, res) => {
    const send = (status, data, headers = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      })
      res.end(JSON.stringify(data))
    }
    try {
      const path = new URL(req.url, 'http://localhost').pathname
      if (!path.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method))
          fail(405, 'Метод не поддерживается')
        const root = resolve('dist')
        let file = resolve(root, '.' + decodeURIComponent(path))
        if (!file.startsWith(root + sep) && file !== root)
          fail(403, 'Нет доступа')
        try {
          if (!(await stat(file)).isFile()) file = resolve(root, 'index.html')
        } catch {
          file = resolve(root, 'index.html')
        }
        // Missing assets must not become SPA HTML (breaks /sw.js registration).
        if (
          file.endsWith(`${sep}index.html`) &&
          path !== '/' &&
          path !== '/index.html' &&
          extname(path)
        )
          fail(404, 'Не найдено')
        const content = await readFile(file)
        const mime = {
          '.html': 'text/html',
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.svg': 'image/svg+xml',
          '.woff2': 'font/woff2',
          '.ttf': 'font/ttf',
        }
        res.writeHead(200, {
          'Content-Type': mime[extname(file)] || 'application/octet-stream',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'same-origin',
          'Content-Security-Policy':
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        })
        return res.end(req.method === 'HEAD' ? undefined : content)
      }
      if (path === '/api/health' && req.method === 'GET') {
        db.prepare('SELECT 1').get()
        return send(200, { ok: true })
      }
      if (appearancePublicRoute({ path, req, res, db, send })) return
      if (
        !['GET', 'HEAD'].includes(req.method) &&
        !origins.includes(req.headers.origin)
      )
        fail(403, 'Недопустимый источник запроса')
      const token =
        /(?:^|;\s*)padma_session=([^;]*)/.exec(req.headers.cookie || '')?.[1] ||
        ''
      const session = db
        .prepare('SELECT userId FROM sessions WHERE token=? AND expires>?')
        .get(tokenHash(token), Date.now())
      const user = session ? getUser(session.userId) : null
      if (
        await quazarRoute({
          path,
          req,
          res,
          db,
          user,
          body,
          send,
          config: quazar,
          secure,
          startSession,
          checkPassword,
          deadline: passwordDeadline(db),
          closed: closed(),
        })
      )
        return
      if (
        await accessRoute({
          path,
          req,
          res,
          db,
          user,
          body,
          send,
          origins,
          rpID,
          startSession,
          countAttempt,
        })
      )
        return
      if (path === '/api/login' && req.method === 'POST') {
        const data = await body(req)
        const key = req.socket.remoteAddress
        countAttempt(key)
        if (closed()) fail(403, PASSWORDS_OFF)
        if (typeof data.password !== 'string' || data.password.length > 128)
          fail(401, 'Неверный логин или пароль')
        const email = text(data.email).toLowerCase()
        const phone = normalizePhone(text(data.phone, 32))
        if (!email && !phone) fail(401, 'Неверный логин или пароль')
        const row = email
          ? db
              .prepare('SELECT * FROM users WHERE email=? AND archived=0')
              .get(email)
          : db
              .prepare('SELECT * FROM users WHERE phone=? AND archived=0')
              .get(phone)
        const valid = await verifyPassword(
          data.password,
          row?.password || (await dummyHash),
        )
        if (!row || !valid) fail(401, 'Неверный логин или пароль')
        attempts.delete(key)
        // Told only after the right password: no hint which numbers are linked.
        if (row.quazarId) fail(403, QUAZAR_PASSWORD)
        return send(200, publicUser(row), {
          'Set-Cookie': startSession(row.id, token),
        })
      }
      if (!user) fail(401, 'Войдите в свой аккаунт')
      if (
        await homeworkRoute({
          path,
          req,
          res,
          db,
          user,
          body,
          send,
          getUser,
          store,
        })
      )
        return
      if (
        await lessonsRoute({
          path,
          req,
          db,
          user,
          body,
          send,
          getUser,
          planInfo: () => lessonPlanInfo(db),
          onPlanChange: issueQuietly,
        })
      )
        return
      if (await filesRoute({ path, req, res, db, user, store, send })) return
      if (
        await libraryRoute({ path, req, db, user, body, send, getUser, store })
      )
        return
      if (
        await plansRoute({
          path,
          req,
          db,
          user,
          body,
          send,
          getUser,
          store,
          issue: issueQuietly,
        })
      )
        return
      if (await vocabRoute({ path, req, res, db, user, body, send })) return
      if (lexiconMetricsRoute({ path, req, db, user, send })) return
      if (await lexiconStudentRoute({ path, req, db, user, body, send }))
        return
      if (await lexiconRoute({ path, req, db, user, body, send })) return
      if (await appearanceRoute({ path, req, res, db, user, body, send }))
        return
      if (path === '/api/me' && req.method === 'GET') return send(200, user)
      if (path === '/api/logout' && req.method === 'POST') {
        db.prepare('DELETE FROM sessions WHERE token=?').run(tokenHash(token))
        return send(200, { ok: true }, { 'Set-Cookie': cookie('') })
      }
      if (path === '/api/profile' && req.method === 'PATCH') {
        const data = await body(req)
        const name = text(data.name, 80),
          surname = text(data.surname, 80),
          email = text(data.email).toLowerCase()
        const phone = normalizePhone(text(data.phone, 32))
        const rawPhoto = data.photo || ''
        if (!name) fail(400, 'Укажите имя')
        if (email && !emailValid(email))
          fail(400, 'Укажите корректный email')
        if (phone === null) fail(400, PHONE_INVALID)
        if (!email && !phone)
          fail(400, 'Укажите email или номер телефона')
        if (user.quazarLinked && phone !== user.phone) fail(400, QUAZAR_PHONE)
        if (photoProblem(rawPhoto))
          fail(400, 'Фото: JPG, PNG или WebP до 2 МБ')
        const photo = studentPhoto(user.roles, rawPhoto)
        const timeZone = timeZoneOf(data, user.timeZone)
        if (data.password) {
          if (closed()) fail(400, PASSWORDS_OFF)
          if (user.quazarLinked) fail(400, QUAZAR_PASSWORD)
          if (
            !passwordValid(data.password) ||
            typeof data.currentPassword !== 'string' ||
            data.currentPassword.length > 128
          )
            fail(
              400,
              'Укажите текущий пароль и новый пароль от 8 до 128 символов',
            )
          const oldHash = db
            .prepare('SELECT password FROM users WHERE id=?')
            .get(user.id).password
          if (!oldHash) fail(400, 'У аккаунта нет пароля: входите через Квазар')
          if (!(await verifyPassword(data.currentPassword, oldHash)))
            fail(400, 'Текущий пароль неверен')
          const nextHash = await hashPassword(data.password)
          db.prepare('UPDATE users SET password=? WHERE id=?').run(
            nextHash,
            user.id,
          )
          db.prepare('DELETE FROM sessions WHERE userId=?').run(user.id)
        }
        let roles = user.roles
        let teacherId = user.teacherId
        if (privileged(user)) {
          if (Array.isArray(data.roles)) {
            if (
              !data.roles.length ||
              data.roles.some((r) => !ROLES.includes(r))
            )
              fail(400, 'Выберите роль')
            if (
              user.roles.includes('owner') &&
              !data.roles.includes('owner') &&
              users().filter((u) => u.roles.includes('owner')).length === 1
            )
              fail(400, 'Нельзя убрать последнего владельца')
            if (
              user.roles.includes('teacher') &&
              !data.roles.includes('teacher') &&
              users().some((u) => u.teacherId === user.id)
            )
              fail(400, 'Сначала переназначьте учеников этого учителя')
            roles = [...new Set(data.roles)]
          }
          teacherId = data.teacherId || null
          if (teacherId && !getUser(teacherId)?.roles.includes('teacher'))
            fail(400, 'Выберите действующего учителя')
        }
        try {
          const notificationsEnabled = applyNotificationsFlag(user, user, data)
          if (notificationsEnabled === undefined) {
            db.prepare(
              'UPDATE users SET name=?,surname=?,email=?,phone=?,photo=?,roles=?,teacherId=? WHERE id=?',
            ).run(
              name,
              surname,
              email,
              phone,
              photo,
              JSON.stringify(roles),
              teacherId,
              user.id,
            )
          } else {
            db.prepare(
              'UPDATE users SET name=?,surname=?,email=?,phone=?,photo=?,roles=?,teacherId=?,notificationsEnabled=? WHERE id=?',
            ).run(
              name,
              surname,
              email,
              phone,
              photo,
              JSON.stringify(roles),
              teacherId,
              notificationsEnabled,
              user.id,
            )
          }
          db.prepare('UPDATE users SET timeZone=? WHERE id=?').run(
            timeZone,
            user.id,
          )
        } catch (error) {
          if (String(error).includes('UNIQUE'))
            fail(
              409,
              String(error).includes('phone')
                ? 'Этот телефон уже используется'
                : 'Этот email уже используется',
            )
          throw error
        }
        if (
          privileged(user) &&
          JSON.stringify(user.roles) !== JSON.stringify(roles)
        )
          db.prepare('DELETE FROM sessions WHERE userId=?').run(user.id)
        return send(200, getUser(user.id))
      }
      if (path === '/api/push/vapid-public-key' && req.method === 'GET') {
        return send(200, { publicKey: vapid.publicKey })
      }
      if (path === '/api/push/subscribe' && req.method === 'POST') {
        const data = await body(req)
        const endpoint = text(data.endpoint, 2048)
        const p256dh = text(data.keys?.p256dh, 256)
        const auth = text(data.keys?.auth, 256)
        if (!endpoint || !p256dh || !auth)
          fail(400, 'Некорректная подписка на уведомления')
        db.prepare(
          `INSERT INTO push_subscriptions (endpoint, userId, p256dh, auth, created)
           VALUES (?,?,?,?,?)
           ON CONFLICT(endpoint) DO UPDATE SET
             userId=excluded.userId,
             p256dh=excluded.p256dh,
             auth=excluded.auth,
             created=excluded.created`,
        ).run(endpoint, user.id, p256dh, auth, new Date().toISOString())
        return send(200, { ok: true })
      }
      if (path === '/api/push/subscribe' && req.method === 'DELETE') {
        const data = await body(req)
        const endpoint = text(data.endpoint, 2048)
        if (!endpoint) fail(400, 'Укажите endpoint подписки')
        db.prepare(
          'DELETE FROM push_subscriptions WHERE endpoint=? AND userId=?',
        ).run(endpoint, user.id)
        return send(200, { ok: true })
      }
      if (path === '/api/users' && req.method === 'GET') {
        if (!staff(user)) fail(403, 'Нет доступа к справочнику')
        return send(200, users())
      }
      if (path === '/api/teachers' && req.method === 'GET') {
        return send(
          200,
          users()
            .filter(
              (u) =>
                u.roles.includes('teacher') &&
                (staff(user) || u.id === user.teacherId),
            )
            .map(({ id, name, surname, photo }) => ({
              id,
              name,
              surname,
              photo,
            })),
        )
      }
      // Unlinking and resetting leave an account without a password and
      // without a link: the next sign-in through Quazar with its number links it.
      const accessPath = /^\/api\/users\/([^/]+)\/(quazar|password)$/.exec(path)
      if (accessPath && req.method === 'DELETE') {
        const [, targetId, kind] = accessPath
        if (!privileged(user))
          fail(
            403,
            kind === 'quazar'
              ? 'Отвязать Квазар может владелец или администратор'
              : 'Сбросить пароль может владелец или администратор',
          )
        const target = getUser(targetId)
        if (!target) fail(404, 'Пользователь не найден')
        if (target.id === user.id)
          fail(
            400,
            kind === 'quazar'
              ? 'Свой Квазар отвязать нельзя'
              : 'Свой пароль сбросить нельзя: привяжите Квазар в профиле',
          )
        if (kind === 'quazar') {
          if (!unlinkQuazar(db, target.id)) fail(400, 'Квазар не привязан')
        } else {
          if (target.quazarLinked)
            fail(400, 'Аккаунт привязан к Квазару: пароля у него нет')
          // The number is the only way back in: through Quazar.
          if (!target.phone || target.phoneNeedsFix)
            fail(400, 'Сначала укажите телефон: по нему пользователь войдёт через Квазар')
          const { changes } = db
            .prepare(
              "UPDATE users SET password='' WHERE id=? AND password!='' AND quazarId IS NULL",
            )
            .run(target.id)
          if (!changes) fail(400, 'Пароля у пользователя уже нет')
          db.prepare('DELETE FROM sessions WHERE userId=?').run(target.id)
        }
        return send(200, getUser(target.id))
      }
      if (path === '/api/users' && req.method === 'POST')
        fail(403, SELF_SIGN_UP)
      if (
        /^\/api\/users\/[^/]+$/.test(path) &&
        ['PATCH', 'DELETE'].includes(req.method)
      ) {
        if (!staff(user)) fail(403, 'Нет доступа')
        const id = path.split('/').pop()
        const old = getUser(id)
        if (!old) fail(404, 'Пользователь не найден')
        if (req.method === 'DELETE') {
          if (
            !privileged(user) ||
            old.roles.some((r) => ['owner', 'admin', 'teacher'].includes(r))
          )
            fail(403, 'Можно архивировать только учеников и гостей')
          db.prepare('UPDATE users SET archived=1 WHERE id=?').run(id)
          db.prepare('DELETE FROM sessions WHERE userId=?').run(id)
          return send(200, { ok: true })
        }
        if (
          !privileged(user) &&
          (!canStudent(user, old) || old.roles.some((r) => r !== 'student'))
        )
          fail(403, 'Нет доступа')
        const data = await body(req)
        const name = text(data.name, 80),
          surname = text(data.surname, 80),
          email = text(data.email).toLowerCase()
        const phone = normalizePhone(text(data.phone, 32))
        const roles = data.roles
        const teacherId = data.teacherId || null
        if (!name) fail(400, 'Укажите имя')
        if (email && !emailValid(email))
          fail(400, 'Укажите корректный email')
        if (phone === null) fail(400, PHONE_INVALID)
        if (!email && !phone)
          fail(400, 'Укажите email или номер телефона')
        if (old.quazarLinked && phone !== old.phone) fail(400, QUAZAR_PHONE)
        if (
          !Array.isArray(roles) ||
          !roles.length ||
          roles.some((r) => !ROLES.includes(r))
        )
          fail(400, 'Выберите роль')
        if (
          !privileged(user) &&
          (roles.length !== 1 ||
            roles[0] !== 'student' ||
            teacherId !== user.id)
        )
          fail(
            403,
            'Учитель изменяет только своих учеников; учителя назначает администратор',
          )
        if (teacherId && !getUser(teacherId)?.roles.includes('teacher'))
          fail(400, 'Выберите действующего учителя')
        if (
          old.roles.includes('owner') &&
          !roles.includes('owner') &&
          users().filter((u) => u.roles.includes('owner')).length === 1
        )
          fail(400, 'Нельзя убрать последнего владельца')
        if (
          old.roles.includes('teacher') &&
          !roles.includes('teacher') &&
          users().some((u) => u.teacherId === id)
        )
          fail(400, 'Сначала переназначьте учеников этого учителя')
        const problem = photoProblem(data.photo || '')
        if (problem) fail(400, problem)
        const photo = studentPhoto(roles, data.photo || '')
        const timeZone = timeZoneOf(data, old.timeZone)
        if (closed() && data.password) fail(400, PASSWORDS_OFF)
        if (old.quazarLinked && data.password) fail(400, QUAZAR_PASSWORD)
        if (data.password && !passwordValid(data.password))
          fail(400, 'Пароль должен содержать от 8 до 128 символов')
        const hash = data.password
          ? await hashPassword(data.password)
          : db.prepare('SELECT password FROM users WHERE id=?').get(id)
              ?.password
        try {
          const notificationsEnabled = applyNotificationsFlag(user, old, data)
          if (notificationsEnabled === undefined) {
            db.prepare(
              'UPDATE users SET name=?,surname=?,email=?,phone=?,password=?,roles=?,teacherId=?,photo=? WHERE id=?',
            ).run(
              name,
              surname,
              email,
              phone,
              hash,
              JSON.stringify([...new Set(roles)]),
              teacherId,
              photo,
              id,
            )
          } else {
            db.prepare(
              'UPDATE users SET name=?,surname=?,email=?,phone=?,password=?,roles=?,teacherId=?,photo=?,notificationsEnabled=? WHERE id=?',
            ).run(
              name,
              surname,
              email,
              phone,
              hash,
              JSON.stringify([...new Set(roles)]),
              teacherId,
              photo,
              notificationsEnabled,
              id,
            )
          }
          db.prepare('UPDATE users SET timeZone=? WHERE id=?').run(
            timeZone,
            id,
          )
          if (
            data.password ||
            JSON.stringify(old.roles) !== JSON.stringify(roles)
          )
            db.prepare('DELETE FROM sessions WHERE userId=?').run(id)
        } catch (error) {
          if (String(error).includes('UNIQUE'))
            fail(
              409,
              String(error).includes('phone')
                ? 'Этот телефон уже используется'
                : 'Этот email уже используется',
            )
          throw error
        }
        return send(200, getUser(id))
      }
      if (path === '/api/chat-peers' && req.method === 'GET') {
        return send(
          200,
          users()
            .filter((peer) => canChatWith(user, peer, db))
            .map((peer) => ({
              id: peer.id,
              name: peer.name,
              surname: peer.surname,
              photo: peer.photo,
              roles: peer.roles,
              teacherId: peer.teacherId,
              email: peer.email,
              phone: peer.phone,
            })),
        )
      }
      if (path === '/api/messages/unread' && req.method === 'GET')
        return send(200, unreadSummary(db, user, users(), getUser))
      if (
        /^\/api\/messages\/[^/]+$/.test(path) &&
        ['GET', 'POST'].includes(req.method)
      ) {
        const peerId = path.split('/').pop(),
          peer = getUser(peerId)
        if (!canChatWith(user, peer, db)) fail(403, 'Чат недоступен')
        const threadKey = messageThreadKey(user, peer)
        if (req.method === 'GET') {
          const thread = db
            .prepare(
              'SELECT id, studentId, senderId, text, created FROM messages WHERE threadKey=? ORDER BY created',
            )
            .all(threadKey)
          // Opening the thread reads everything shown in it.
          markRead(db, user.id, threadKey, thread.at(-1)?.created)
          return send(
            200,
            thread.map((m) => ({ ...m, files: listFiles(db, 'chat', m.id) })),
          )
        }
        const data = await body(req),
          message = text(data.text, 2000),
          fileIds = Array.isArray(data.fileIds) ? data.fileIds : []
        if (!message && !fileIds.length)
          fail(400, 'Введите сообщение или прикрепите файл')
        const anchorId = peer.roles.includes('student') ? peer.id : user.id
        const result = {
          id: randomUUID(),
          studentId: anchorId,
          senderId: user.id,
          text: message,
          created: new Date().toISOString(),
        }
        db.exec('BEGIN IMMEDIATE')
        try {
          db.prepare(
            'INSERT INTO messages (id, studentId, senderId, text, created, threadKey) VALUES (?,?,?,?,?,?)',
          ).run(
            result.id,
            result.studentId,
            result.senderId,
            result.text,
            result.created,
            threadKey,
          )
          attachFiles(db, user, fileIds, 'chat', result.id)
          // Replying means the earlier messages were read.
          markRead(db, user.id, threadKey, result.created)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        const senderName = [user.name, user.surname].filter(Boolean).join(' ')
        const openPath = staff(peer) ? '/teacher' : '/today'
        void sendPushToUser(db, peer.id, {
          title: 'Новое сообщение',
          body: `${senderName}: ${message.slice(0, 120) || 'файл'}`,
          url: `${openPath}?chat=${encodeURIComponent(user.id)}`,
          // One notification per sender; the app badge shows all unread.
          tag: 'chat-' + user.id,
          unread: unreadSummary(db, peer, users(), getUser).total,
        })
        return send(201, { ...result, files: listFiles(db, 'chat', result.id) })
      }
      fail(404, 'Не найдено')
    } catch (error) {
      send(error.status || 500, {
        error: error.status ? error.message : 'Не удалось выполнить запрос',
        ...(error.status && error.details),
      })
    }
  })
  server.on('close', () => {
    clearInterval(purgeTimer)
    clearInterval(planTimer)
    clearInterval(passwordTimer)
    db.close()
  })
  return { server, db, store, issuePlans }
}
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const { server } = createApp()
  server.listen(
    Number(process.env.PORT || 3001),
    process.env.HOST || '127.0.0.1',
    () =>
      console.log('Padma server ready on port ' + (process.env.PORT || 3001)),
  )
}

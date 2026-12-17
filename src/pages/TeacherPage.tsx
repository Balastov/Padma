import { useCallback, useEffect, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom'
import {
  CalendarDays,
  ClipboardList,
  Clock3,
  Home,
  Plus,
  Users,
  BookOpen,
  Languages,
  Library,
} from 'lucide-react'
import {
  ApiError,
  api,
  moscowToday,
  lessonIsUpcoming,
  dateKey,
  friendlyDate,
  fullName,
  isManager,
} from '../api'
import type { Lesson, LessonConflict, LessonSeries, User } from '../api'
import Logo from '../components/Logo'
import { APP_VERSION } from '../version'
import Homework from '../components/Homework'
import LessonDialog from '../components/LessonDialog'
import ProfileMenu from '../components/ProfileMenu'
import JoinLessonButton from '../components/JoinLessonButton'
import AppDownloadButton from '../components/AppDownloadButton'
import Avatar from '../components/Avatar'
import Calendar from '../components/Calendar'
import type { LessonSlot } from '../components/Calendar'
import Modal from '../components/Modal'
import ConflictNotice from '../components/ConflictNotice'
import Messages from '../components/Messages'
import { badgeText, useChatUnread } from '../chatUnread'
import UsersPage from './UsersPage'
import PasswordDeadline from '../components/PasswordDeadline'
import AppearanceSettings from '../components/AppearanceSettings'
import BackupSignIn from '../components/BackupSignIn'
import EventPage from './EventPage'
import TeacherLibraryPage from './teacher/TeacherLibraryPage'
import SeriesEditPage from './SeriesEditPage'
import SeriesFromLessonPage from './SeriesFromLessonPage'
import { moveFollowingHint } from '../lessonSeries'
import LexiconLayout from './teacher/lexicon/LexiconLayout'
import DictionaryAllPage from './teacher/lexicon/DictionaryAllPage'
import TopicsManagePage from './teacher/lexicon/TopicsManagePage'
import LessonWordsManagePage from './teacher/lexicon/LessonWordsManagePage'
import CollectionsManagePage from './teacher/lexicon/CollectionsManagePage'
import WordEditPage from './teacher/lexicon/WordEditPage'
import TrainerAssignPage from './teacher/lexicon/TrainerAssignPage'
import StudentProgressPage from './teacher/lexicon/StudentProgressPage'
import PlansPage from './teacher/plans/PlansPage'
import PlanPage from './teacher/plans/PlanPage'
import PlanLessonPage from './teacher/plans/PlanLessonPage'
import '../styles/workspace.css'

type Props = {
  user: User
  onLogout: () => Promise<void>
  onUserChange: (user: User) => void
}
type MoveScope = 'this' | 'following'

export default function TeacherPage({ user, onLogout, onUserChange }: Props) {
  const [users, setUsers] = useState<User[]>([])
  const [lessons, setLessons] = useState<Lesson[]>([])
  const [series, setSeries] = useState<LessonSeries[]>([])
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [selected, setSelected] = useState<Lesson | null>(null)
  const [moving, setMoving] = useState<{
    lesson: Lesson
    slot: LessonSlot
    conflicts: LessonConflict[]
    error: string
    /** A series lesson: «только этот / этот и следующие» is not chosen yet. */
    ask?: boolean
    scope?: MoveScope
  } | null>(null)
  const [moveBusy, setMoveBusy] = useState(false)
  const navigate = useNavigate()
  const chat = useChatUnread()
  const refresh = useCallback(async () => {
    try {
      const [u, l, s] = await Promise.all([
        api<User[]>('/users'),
        api<Lesson[]>('/lessons'),
        api<LessonSeries[]>('/lesson-series'),
      ])
      setUsers(u)
      setLessons(l)
      setSeries(s)
      setError('')
      setReady(true)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])
  useEffect(() => {
    let active = true
    Promise.all([
      api<User[]>('/users'),
      api<Lesson[]>('/lessons'),
      api<LessonSeries[]>('/lesson-series'),
    ])
      .then(([u, l, s]) => {
        if (active) {
          setUsers(u)
          setLessons(l)
          setSeries(s)
          setReady(true)
        }
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [])
  const students = users.filter((u) => u.roles.includes('student'))
  const now = moscowToday(),
    today = dateKey(now)
  const todayCount = lessons.filter(
    (l) => l.date === today && l.status === 'scheduled',
  ).length
  const lessonWord =
    todayCount % 10 === 1 && todayCount % 100 !== 11
      ? 'занятие'
      : todayCount % 10 >= 2 &&
          todayCount % 10 <= 4 &&
          (todayCount % 100 < 12 || todayCount % 100 > 14)
        ? 'занятия'
        : 'занятий'
  const next = lessons.find((l) => lessonIsUpcoming(l))
  const nextStudent = users.find((u) => u.id === next?.studentId)
  // Shown in the new place at once; refresh() restores it on failure.
  const showMoved = (lesson: Lesson, slot: LessonSlot) =>
    setLessons((prev) =>
      prev.map((l) => (l.id === lesson.id ? { ...l, ...slot } : l)),
    )
  async function moveLesson(
    lesson: Lesson,
    slot: LessonSlot,
    conflicts?: 'skip' | 'overlap',
    scope: MoveScope = 'this',
  ) {
    showMoved(lesson, slot)
    setMoveBusy(true)
    try {
      await api(`/lessons/${lesson.id}`, 'PATCH', {
        ...slot,
        title: lesson.title,
        note: lesson.note,
        scope,
        conflicts,
      })
      setMoving(null)
    } catch (e) {
      const found = e instanceof ApiError ? e.conflicts : []
      setMoving({
        lesson,
        slot,
        conflicts: found,
        error: found.length ? '' : (e as Error).message,
        scope,
      })
    } finally {
      setMoveBusy(false)
      await refresh()
    }
  }
  // A future series lesson asks whether the following lessons move too.
  function dropLesson(lesson: Lesson, slot: LessonSlot) {
    const later =
      new Date(`${lesson.date}T${lesson.start}:00+03:00`).getTime() > Date.now()
    if (!lesson.seriesId || !later) return void moveLesson(lesson, slot)
    showMoved(lesson, slot)
    setMoving({ lesson, slot, conflicts: [], error: '', ask: true })
  }
  function closeMove() {
    setMoving(null)
    void refresh()
  }
  const movingSeries = series.find((s) => s.id === moving?.lesson.seriesId)
  const moveHint =
    moving && movingSeries
      ? moveFollowingHint(movingSeries, moving.lesson.occurrence, moving.slot)
      : null
  const create = (date?: string) =>
    navigate('/teacher/new' + (date ? '?date=' + date : ''))
  return (
    <div className="workspace">
      <aside className="sidebar glass-panel">
        <Logo showVersion={false} />
        <AppDownloadButton />
        <nav aria-label="Основное меню">
          <NavLink
            to="/teacher"
            end
            aria-label={
              chat.total
                ? `Сегодня, непрочитанных сообщений: ${chat.total}`
                : 'Сегодня'
            }
            title="Сегодня"
          >
            <span className="unread-anchor">
              <Home size={23} />
              {chat.total > 0 && (
                <span className="unread-badge unread-badge--corner">
                  {badgeText(chat.total)}
                </span>
              )}
            </span>
            <span>Сегодня</span>
          </NavLink>
          <NavLink to="/teacher/students" aria-label="Ученики" title="Ученики">
            <Users size={23} />
            <span>Ученики</span>
          </NavLink>
          <NavLink
            to="/teacher/homework"
            aria-label="Домашние задания"
            title="Домашние задания"
          >
            <BookOpen size={23} />
            <span>Домашние задания</span>
          </NavLink>
          <NavLink
            to="/teacher/plans"
            aria-label="Планы обучения"
            title="Планы обучения"
          >
            <ClipboardList size={23} />
            <span>Планы</span>
          </NavLink>
          <NavLink to="/teacher/lexicon" aria-label="Лексика" title="Лексика">
            <Languages size={23} />
            <span>Лексика</span>
          </NavLink>
          <NavLink
            to="/teacher/library"
            aria-label="Библиотека"
            title="Библиотека"
          >
            <Library size={23} />
            <span>Библиотека</span>
          </NavLink>
        </nav>
        <div className="sidebar__bottom">
          <span>
            Маленькие шаги.
            <br />
            Большие открытия.
          </span>
          <small>Ваше пространство Padma</small>
          <small className="sidebar__version">v{APP_VERSION}</small>
        </div>
      </aside>
      <main className="workspace__main">
        <div className="workspace__account">
          <span className="workspace__eyebrow">ПРОСТРАНСТВО ПРЕПОДАВАТЕЛЯ</span>
          <div className="workspace__account-actions">
            <JoinLessonButton />
            <ProfileMenu user={user} onLogout={onLogout} />
          </div>
        </div>
        <PasswordDeadline user={user} settingsPath="/teacher/settings" />
        {error && (
          <div className="error" role="alert">
            {error}{' '}
            <button className="text-button" onClick={refresh}>
              Повторить загрузку
            </button>
          </div>
        )}
        {!ready ? (
          <p role="status">Загружаем расписание…</p>
        ) : (
          <Routes>
            <Route
              index
              element={
                <>
                  <header className="page-heading">
                    <div>
                      <h1>Сегодня</h1>
                      <p>
                        {now.toLocaleDateString('ru-RU', {
                          weekday: 'long',
                          day: 'numeric',
                          month: 'long',
                          year: 'numeric',
                        })}
                      </p>
                    </div>
                    <span className="subtle-badge">
                      <CalendarDays size={16} />
                      {todayCount} {lessonWord} сегодня
                    </span>
                  </header>
                  <div className="teacher-overview">
                    <section className="next-teacher glass-panel">
                      <div className="section-heading">
                        <h2>Ближайший урок</h2>
                        {next && (
                          <span className="subtle-badge">Запланирован</span>
                        )}
                      </div>
                      {next ? (
                        <>
                          <div className="next-teacher__student">
                            <Avatar user={nextStudent} large />
                            <div>
                              <h3>{fullName(nextStudent)}</h3>
                              <p>{next.title}</p>
                            </div>
                          </div>
                          <div className="lesson-meta">
                            <span>
                              <CalendarDays size={19} />
                              {friendlyDate(next.date)}
                            </span>
                            <span>
                              <Clock3 size={19} />
                              {next.start} – {next.end}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="next-teacher__empty">
                          <div className="soft-icon">
                            <BookOpen size={32} />
                          </div>
                          <h3>Здесь начнётся следующий урок</h3>
                          {students.length ? (
                            <>
                              <p>Выберите ученика и удобное время.</p>
                              <button
                                className="button-primary"
                                onClick={() => create()}
                              >
                                <Plus size={20} />
                                Запланировать занятие
                              </button>
                            </>
                          ) : (
                            <p>
                              Ученики появятся, когда администратор назначит их
                              вам.
                            </p>
                          )}
                        </div>
                      )}
                    </section>
                    <Messages
                      key={chat.target?.at}
                      user={user}
                      initialPeer={chat.target?.peerId}
                      initialOpen={Boolean(chat.target)}
                    />
                  </div>
                  <Calendar
                    lessons={lessons}
                    users={users}
                    onNew={create}
                    onSelect={setSelected}
                    onMove={dropLesson}
                  />
                </>
              }
            />
            <Route
              path="homework"
              element={
                <Homework
                  students={
                    isManager(user)
                      ? students
                      : students.filter((s) => s.teacherId === user.id)
                  }
                />
              }
            />
            <Route
              path="students"
              element={
                <UsersPage user={user} users={users} refresh={refresh} />
              }
            />
            <Route
              path="new"
              element={
                <EventPage
                  users={users}
                  lessons={lessons}
                  onSaved={async () => {
                    await refresh()
                    navigate('/teacher')
                  }}
                />
              }
            />
            <Route
              path="series/:id"
              element={
                <SeriesEditPage
                  users={users}
                  lessons={lessons}
                  series={series}
                  onSaved={async () => {
                    await refresh()
                    navigate('/teacher')
                  }}
                />
              }
            />
            <Route
              path="lessons/:id/series"
              element={
                <SeriesFromLessonPage
                  users={users}
                  lessons={lessons}
                  onSaved={async () => {
                    await refresh()
                    navigate('/teacher')
                  }}
                />
              }
            />
            <Route
              path="settings"
              element={
                <>
                  <UsersPage
                    user={user}
                    users={users}
                    refresh={refresh}
                    profile
                    onUserChange={onUserChange}
                  />
                  <AppearanceSettings />
                  {isManager(user) && <BackupSignIn />}
                </>
              }
            />
            <Route path="lexicon" element={<LexiconLayout />}>
              <Route index element={<Navigate to="dictionary" replace />} />
              <Route path="dictionary" element={<DictionaryAllPage />} />
              <Route
                path="dictionary/topics"
                element={
                  <TopicsManagePage
                    students={
                      isManager(user)
                        ? students
                        : students.filter((s) => s.teacherId === user.id)
                    }
                  />
                }
              />
              <Route
                path="dictionary/lessons"
                element={
                  <LessonWordsManagePage
                    students={
                      isManager(user)
                        ? students
                        : students.filter((s) => s.teacherId === user.id)
                    }
                  />
                }
              />
              <Route
                path="dictionary/collections"
                element={
                  <CollectionsManagePage
                    students={
                      isManager(user)
                        ? students
                        : students.filter((s) => s.teacherId === user.id)
                    }
                  />
                }
              />
              <Route
                path="dictionary/words/:wordId"
                element={<WordEditPage />}
              />
              <Route
                path="trainer"
                element={
                  <TrainerAssignPage
                    students={
                      isManager(user)
                        ? students
                        : students.filter((s) => s.teacherId === user.id)
                    }
                  />
                }
              />
              <Route
                path="progress"
                element={
                  <StudentProgressPage
                    students={
                      isManager(user)
                        ? students
                        : students.filter((s) => s.teacherId === user.id)
                    }
                  />
                }
              />
            </Route>
            <Route
              path="library"
              element={<TeacherLibraryPage user={user} students={students} />}
            />
            <Route
              path="plans"
              element={<PlansPage user={user} users={users} />}
            />
            <Route
              path="plans/:id"
              element={<PlanPage user={user} users={users} />}
            />
            <Route
              path="plans/:id/lessons/:lessonId"
              element={<PlanLessonPage />}
            />
            <Route path="*" element={<Navigate to="/teacher" replace />} />
          </Routes>
        )}
        {selected && (
          <LessonDialog
            lesson={lessons.find((l) => l.id === selected.id) ?? selected}
            series={series.find((x) => x.id === selected.seriesId)}
            users={users}
            onClose={() => setSelected(null)}
            onChanged={refresh}
          />
        )}
        {moving && (
          <Modal titleId="move-title" onClose={closeMove}>
            <p className="eyebrow">ПЕРЕНОС ЗАНЯТИЯ</p>
            <h2 id="move-title">{moving.lesson.title}</h2>
            <p>
              {fullName(users.find((u) => u.id === moving.lesson.studentId))}
            </p>
            <p>
              {friendlyDate(moving.slot.date)} · {moving.slot.start}–
              {moving.slot.end}
            </p>
            {moving.ask && (
              <>
                <div className="form-actions">
                  <button
                    className="button-primary"
                    disabled={moveBusy}
                    onClick={() => void moveLesson(moving.lesson, moving.slot)}
                  >
                    Только этот
                  </button>
                  <button
                    className="button-secondary"
                    disabled={moveBusy || moveHint?.ok === false}
                    onClick={() =>
                      void moveLesson(
                        moving.lesson,
                        moving.slot,
                        undefined,
                        'following',
                      )
                    }
                  >
                    Этот и следующие
                  </button>
                </div>
                {moveHint && (
                  <p className={moveHint.ok ? 'caption' : 'caption error'}>
                    «Этот и следующие»: {moveHint.text[0].toLowerCase()}
                    {moveHint.text.slice(1)}
                  </p>
                )}
              </>
            )}
            {moving.conflicts.length > 0 && (
              <ConflictNotice
                conflicts={moving.conflicts}
                busy={moveBusy}
                onSkip={
                  moving.scope === 'following' &&
                  !moving.conflicts.some(
                    (c) =>
                      c.date === moving.slot.date &&
                      c.start === moving.slot.start,
                  )
                    ? () =>
                        void moveLesson(
                          moving.lesson,
                          moving.slot,
                          'skip',
                          'following',
                        )
                    : undefined
                }
                onOverlap={() =>
                  void moveLesson(
                    moving.lesson,
                    moving.slot,
                    'overlap',
                    moving.scope,
                  )
                }
              />
            )}
            {moving.error && (
              <p className="error" role="alert">
                Не удалось перенести урок: {moving.error}
              </p>
            )}
            <div className="form-actions">
              <button
                className="button-secondary"
                autoFocus
                onClick={closeMove}
              >
                Оставить как было
              </button>
            </div>
          </Modal>
        )}
      </main>
    </div>
  )
}

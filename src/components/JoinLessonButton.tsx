import { useState } from 'react'
import { Video } from 'lucide-react'
import { LESSON_URL } from '../api'
import Modal from './Modal'
import './JoinLessonButton.css'

const SKIP_PROMPT_KEY = 'padma-quazar-skip-prompt'

function skipPrompt() {
  try {
    return localStorage.getItem(SKIP_PROMPT_KEY) === '1'
  } catch {
    return false
  }
}

function setSkipPrompt() {
  try {
    localStorage.setItem(SKIP_PROMPT_KEY, '1')
  } catch {
    /* ignore */
  }
}

/** Asks before leaving for Quazar; closing it forgets the checkbox. */
function QuazarPrompt({ onClose }: { onClose: () => void }) {
  const [neverAsk, setNeverAsk] = useState(false)

  return (
    <Modal titleId="join-prompt-title" onClose={onClose}>
      <div className="join-prompt">
        <div className="join-prompt__logo">
          <img
            src="/brand/quazar-logo.png"
            width="490"
            height="421"
            alt="Логотип Quazar"
          />
        </div>
        <h2 id="join-prompt-title">
          Вы будете перенаправлены на площадку для обучения Quazar
        </h2>
        <label className="join-prompt__check">
          <input
            type="checkbox"
            checked={neverAsk}
            onChange={(e) => setNeverAsk(e.target.checked)}
          />
          Больше не спрашивать
        </label>
        <div className="join-prompt__actions">
          <a
            className="button-primary"
            href={LESSON_URL}
            target="_blank"
            rel="noreferrer"
            onClick={() => {
              if (neverAsk) setSkipPrompt()
              onClose()
            }}
          >
            Ок
          </a>
          <button type="button" className="button-secondary" onClick={onClose}>
            Не сейчас
          </button>
        </div>
      </div>
    </Modal>
  )
}

export default function JoinLessonButton() {
  const [asking, setAsking] = useState(false)

  return (
    <>
      <a
        className="join-lesson"
        href={LESSON_URL}
        target="_blank"
        rel="noreferrer"
        aria-label="Присоединиться к уроку"
        onClick={(e) => {
          if (skipPrompt()) return
          e.preventDefault()
          setAsking(true)
        }}
      >
        <span className="join-lesson__icon">
          <Video size={18} />
          <span className="join-lesson__pulse" aria-hidden="true" />
        </span>
        <span className="join-lesson__text">
          <span className="join-lesson__full">Присоединиться к уроку</span>
          <span className="join-lesson__short">К уроку</span>
        </span>
      </a>
      {asking && <QuazarPrompt onClose={() => setAsking(false)} />}
    </>
  )
}

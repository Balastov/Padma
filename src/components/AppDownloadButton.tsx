import { Download } from 'lucide-react'
import { APP_APK_URL } from '../api'
import './JoinLessonButton.css'
import './AppDownloadButton.css'

/** Pill in the «Join the lesson» style; downloads the newest APK from GitHub. */
export default function AppDownloadButton() {
  return (
    <a
      className="join-lesson"
      href={APP_APK_URL}
      aria-label="Скачать приложение Padma для Android"
    >
      <span className="join-lesson__icon">
        <Download size={18} />
        <span className="join-lesson__pulse" aria-hidden="true" />
      </span>
      <span className="join-lesson__text">
        <span className="join-lesson__full">Скачать приложение</span>
        <span className="join-lesson__short">Приложение</span>
      </span>
    </a>
  )
}

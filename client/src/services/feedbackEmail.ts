// Feedback email launcher — sends suggestions via the user's own email app.
// Desktop: mailto: via Electron shell.openExternal (+ temp-folder staging for
// attachments). Android: FeedbackEmail plugin (mailto: / share intent with
// FileProvider URIs). Web fallback: window.location mailto:.

import { Capacitor, registerPlugin } from '@capacitor/core'

export const FEEDBACK_RECIPIENT = 'raymond.a.evans@gmail.com'

interface FeedbackEmailPlugin {
  compose(options: {
    to: string
    subject: string
    body: string
    attachments?: { name: string; base64: string }[]
  }): Promise<{ launched: boolean }>
}

const FeedbackEmail = registerPlugin<FeedbackEmailPlugin>('FeedbackEmail')

export interface FeedbackSendResult {
  mode: 'desktop' | 'android' | 'web'
  /** Desktop only: temp folder the user drags attachments from. */
  attachmentsFolder?: string
  /** True when the mailto body was truncated and the full body was copied to the clipboard. */
  clipboardFallback: boolean
}

const TRUNC_NOTE =
  '[Message truncated — full text copied to clipboard, please paste it here]'
const MAILTO_MAX = 1800

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const res = reader.result as string
      resolve(res.slice(res.indexOf(',') + 1))
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

function buildMailto(subject: string, body: string): { url: string; clipboardFallback: boolean } {
  const make = (b: string) =>
    `mailto:${FEEDBACK_RECIPIENT}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(b)}`
  let url = make(body)
  if (url.length <= MAILTO_MAX) return { url, clipboardFallback: false }
  let b = body
  while (b.length > 0 && url.length > MAILTO_MAX) {
    b = b.slice(0, Math.max(0, b.length - 200))
    url = make(b + (b ? '\n\n' + TRUNC_NOTE : TRUNC_NOTE))
  }
  return { url, clipboardFallback: true }
}

export async function sendFeedback(opts: {
  subject: string
  body: string
  replyTo?: string
  files?: File[]
}): Promise<FeedbackSendResult> {
  const files = opts.files ?? []
  const staged = await Promise.all(
    files.map(async f => ({ name: f.name, base64: await fileToBase64(f) }))
  )
  const electron = (window as any).electronAPI

  if (electron?.openExternal) {
    let attachmentsFolder: string | undefined
    if (staged.length && electron.stageFeedbackAttachments) {
      attachmentsFolder = await electron.stageFeedbackAttachments(staged)
    }
    const { url, clipboardFallback } = buildMailto(opts.subject, opts.body)
    if (clipboardFallback) {
      try {
        await navigator.clipboard.writeText(opts.body)
      } catch {
        /* clipboard may be unavailable — the mailto body is still usable */
      }
    }
    await electron.openExternal(url)
    return { mode: 'desktop', attachmentsFolder, clipboardFallback }
  }

  if (Capacitor.isNativePlatform()) {
    // Some email apps ignore EXTRA_EMAIL on share intents — put the
    // recipient in the body as well.
    const body = `To: ${FEEDBACK_RECIPIENT}\n\n${opts.body}`
    await FeedbackEmail.compose({
      to: FEEDBACK_RECIPIENT,
      subject: opts.subject,
      body,
      attachments: staged,
    })
    return { mode: 'android', clipboardFallback: false }
  }

  const { url, clipboardFallback } = buildMailto(opts.subject, opts.body)
  if (clipboardFallback) {
    try {
      await navigator.clipboard.writeText(opts.body)
    } catch {
      /* ignore */
    }
  }
  window.location.href = url
  return { mode: 'web', clipboardFallback }
}

import React, { useEffect, useRef, useState } from 'react'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { sendFeedback, FeedbackSendResult } from '../services/feedbackEmail'

interface SuggestionsModalProps {
  open: boolean
  onClose(): void
}

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const SuggestionsModal: React.FC<SuggestionsModalProps> = ({ open, onClose }) => {
  const [email, setEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<FeedbackSendResult | null>(null)
  const [version, setVersion] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  const isElectron = typeof window !== 'undefined' && !!(window as any).electronAPI
  const platform = isElectron ? 'desktop' : Capacitor.isNativePlatform() ? 'android' : 'web'

  // Resolve the app version the same way AppVersion/ConnectionStatus do.
  useEffect(() => {
    if (!open) return
    if ((window as any).electronAPI?.getAppVersion) {
      ;(window as any).electronAPI.getAppVersion().then((v: string) => setVersion(v)).catch(() => {})
    } else if (Capacitor.isNativePlatform()) {
      App.getInfo().then(info => setVersion(info.version)).catch(() => {})
    }
  }, [open])

  const totalSize = files.reduce((s, f) => s + f.size, 0)

  const addFiles = (list: FileList | null) => {
    if (!list) return
    const next = [...files, ...Array.from(list)]
    setFiles(next)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const removeFile = (idx: number) => {
    setFiles(prev => prev.filter((_, i) => i !== idx))
  }

  const validate = (): string[] => {
    const errs: string[] = []
    if (!subject.trim()) errs.push('Subject is required')
    if (!message.trim()) errs.push('Message is required')
    if (email.trim() && !EMAIL_RE.test(email.trim())) errs.push('Your email does not look valid')
    if (totalSize > MAX_ATTACHMENT_BYTES) errs.push('Attachments exceed the 10 MB total limit')
    return errs
  }

  const handleSend = async () => {
    const errs = validate()
    setErrors(errs)
    if (errs.length) return
    setSending(true)
    try {
      const body =
        `${message.trim()}\n\n---\n` +
        `Reply to: ${email.trim() || 'not provided'}\n` +
        `App version: ${version || 'unknown'}\n` +
        `Platform: ${platform}`
      const result = await sendFeedback({
        subject: subject.trim(),
        body,
        replyTo: email.trim() || undefined,
        files,
      })
      setSent(result)
    } catch (e: any) {
      setErrors([e?.message || 'Failed to open your email app. Please try again.'])
    } finally {
      setSending(false)
    }
  }

  const handleClose = () => {
    setSent(null)
    setErrors([])
    setSending(false)
    onClose()
  }

  if (!open) return null

  const successText = (() => {
    if (!sent) return ''
    if (sent.mode === 'android') return 'Choose your email app, then press Send.'
    if (sent.attachmentsFolder) {
      return `Your email app should now be open. Drag the files from the folder that just opened into the email: ${sent.attachmentsFolder}`
    }
    return 'Your email app should now be open — just press Send there.'
  })()

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-6 max-h-[90vh] overflow-y-auto">
        <h3 className="text-lg font-medium text-gray-900 mb-1">Send Suggestion</h3>
        <p className="text-sm text-gray-500 mb-4">
          Your email app opens with everything filled in — attachments must be added there.
        </p>

        {sent ? (
          <div>
            <div className="p-3 bg-green-50 border border-green-200 rounded-lg text-sm text-green-800">
              {successText}
              {sent.clipboardFallback && (
                <p className="mt-1 text-xs text-green-700">
                  The message was too long for a link — the full text is on your clipboard; paste it into the email.
                </p>
              )}
            </div>
            <div className="flex justify-end mt-4">
              <button type="button" className="btn-primary" onClick={handleClose}>
                Close
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={e => {
              e.preventDefault()
              handleSend()
            }}
            className="space-y-4"
          >
            {errors.length > 0 && (
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg">
                <ul className="text-sm text-red-700 list-disc list-inside">
                  {errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <label className="form-label">Your email (optional)</label>
              <input
                type="email"
                className="form-input"
                placeholder="you@example.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                disabled={sending}
              />
            </div>

            <div>
              <label className="form-label">Subject <span className="text-red-500">*</span></label>
              <input
                type="text"
                className="form-input"
                placeholder="e.g., Idea for the forecast chart"
                value={subject}
                onChange={e => setSubject(e.target.value)}
                disabled={sending}
              />
            </div>

            <div>
              <label className="form-label">Message <span className="text-red-500">*</span></label>
              <textarea
                className="form-input min-h-[120px]"
                placeholder="Describe your idea or the problem you ran into…"
                value={message}
                onChange={e => setMessage(e.target.value)}
                disabled={sending}
              />
            </div>

            <div>
              <label className="form-label">Attachments</label>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="block w-full text-sm text-gray-600 file:mr-3 file:py-1.5 file:px-3 file:rounded file:border-0 file:text-sm file:bg-gray-100 file:text-gray-700 hover:file:bg-gray-200"
                onChange={e => addFiles(e.target.files)}
                disabled={sending}
              />
              {files.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {files.map((f, i) => (
                    <li key={i} className="flex items-center justify-between text-xs text-gray-600 bg-gray-50 rounded px-2 py-1">
                      <span className="truncate">
                        {f.name} ({(f.size / 1024).toFixed(0)} KB)
                      </span>
                      <button
                        type="button"
                        className="text-red-500 hover:text-red-700 ml-2 flex-shrink-0"
                        onClick={() => removeFile(i)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-gray-400 mt-1">
                {(totalSize / 1024 / 1024).toFixed(1)} / 10 MB
                {platform === 'desktop' ? ' — files open in a folder to drag into the email' : ' — attached to the email automatically'}
              </p>
            </div>

            <div className="flex justify-end space-x-3 pt-1">
              <button type="button" className="btn-secondary" onClick={handleClose} disabled={sending}>
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={sending}>
                {sending ? 'Opening…' : 'Send'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

export default SuggestionsModal

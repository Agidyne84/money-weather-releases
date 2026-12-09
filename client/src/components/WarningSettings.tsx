import React, { useState } from 'react'
import { resetWarnings } from '../services/warnings'

const WarningSettings: React.FC = () => {
  const [justReset, setJustReset] = useState(false)
  const [busy, setBusy] = useState(false)

  const handleReset = async () => {
    setBusy(true)
    try {
      await resetWarnings()
      setJustReset(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h3 className="text-lg font-medium text-gray-900 mb-2">Warning Dialogs</h3>
      <p className="text-sm text-gray-600 mb-4">
        Some actions show a confirmation warning with a "Don't warn me again" option.
        Use this to bring those warnings back.
      </p>
      {justReset && (
        <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-md px-3 py-2 mb-3">
          All warning dialogs have been re-enabled.
        </p>
      )}
      <button
        onClick={handleReset}
        disabled={busy}
        className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md disabled:opacity-50"
      >
        {busy ? 'Re-enabling…' : 'Re-enable All Warning Dialogs'}
      </button>
    </div>
  )
}

export default WarningSettings

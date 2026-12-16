import React, { useEffect, useState } from 'react'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import SuggestionsModal from './SuggestionsModal'

const AppVersion: React.FC = () => {
  const [version, setVersion] = useState<string>('')
  const [showSuggestions, setShowSuggestions] = useState(false)

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return
    App.getInfo().then((info) => {
      setVersion(info.version)
    }).catch(() => {
      setVersion('')
    })
  }, [])

  if (!version) return null

  return (
    <div className="text-center text-xs text-gray-400 py-2 select-none">
      v{version}
      {' · '}
      <button
        type="button"
        className="underline hover:text-gray-600"
        onClick={() => setShowSuggestions(true)}
      >
        Send suggestion
      </button>
      <SuggestionsModal open={showSuggestions} onClose={() => setShowSuggestions(false)} />
    </div>
  )
}

export default AppVersion

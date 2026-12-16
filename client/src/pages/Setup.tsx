import React, { useState, useEffect } from 'react'
import AccountManager from '../components/AccountManager'
import BulkTransactionEntry from '../components/BulkTransactionImport'
import CategoryManager from '../components/CategoryManager'
import RulesManager from '../components/RulesManager'
import { rulesApi } from '../services/database'
import AppLockSettings from '../components/AppLockSettings'
import CloudSyncSettings from '../components/CloudSyncSettings'
import MobileUpdateChecker from '../components/MobileUpdateChecker'
import WarningSettings from '../components/WarningSettings'
import ResetAllData from '../components/ResetAllData'
import SuggestionsModal from '../components/SuggestionsModal'

const Setup: React.FC = () => {
  const [hasRules, setHasRules] = useState(false)
  const [showSuggestions, setShowSuggestions] = useState(false)

  useEffect(() => {
    rulesApi.getAll().then(rules => setHasRules(rules.length > 0)).catch(() => {})
  }, [])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Setup</h1>
        <p className="text-gray-600">Configure your accounts, categories, and transactions</p>
      </div>

      <div className="card">
        <CloudSyncSettings />
      </div>
      {hasRules && <RulesManager />}
      <AccountManager />
      <CategoryManager />
      <BulkTransactionEntry />
      {!hasRules && <RulesManager />}
      <AppLockSettings />
      <WarningSettings />
      <div className="card">
        <h3 className="text-lg font-medium text-gray-900 mb-1">Suggestions &amp; Feedback</h3>
        <p className="text-sm text-gray-600 mb-3">
          Have an idea or found a problem? Send it straight to the developer.
        </p>
        <button className="btn-primary" onClick={() => setShowSuggestions(true)}>
          Send Suggestion
        </button>
      </div>
      <MobileUpdateChecker />
      <ResetAllData />
      <SuggestionsModal open={showSuggestions} onClose={() => setShowSuggestions(false)} />
    </div>
  )
}

export default Setup

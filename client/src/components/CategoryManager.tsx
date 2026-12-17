import React, { useEffect, useRef, useState } from 'react'
import { Category } from '../types'
import { categoriesApi, transactionsApi, historyApi } from '../services/database'
import CategorySelector from './CategorySelector'
import InfoTip from './InfoTip'

const PRESET_COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#06B6D4', '#84CC16']

interface ReassignState {
  categoryToDelete: Category
  affectedTransactions: number
  affectedHistory: number
  selectedCategoryId: string
}

const CategoryManager: React.FC = () => {
  const [categories, setCategories] = useState<Category[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Edit-mode autosave state — every field saves itself via the partial
  // PUT; `drafts` holds in-progress name edits keyed by category id.
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [colorPickerFor, setColorPickerFor] = useState<string | null>(null)
  const [addingUnder, setAddingUnder] = useState<string | 'broad' | null>(null)
  const [addDraft, setAddDraft] = useState('')
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle')
  // Blur-on-unmount guards: Escape on a name field skips the blur-commit for
  // that row; an add input that already fired (Enter/Escape) can't double-fire
  // when the browser still dispatches blur during unmount.
  const skipBlurCommit = useRef<string | null>(null)
  const addSettled = useRef(false)

  // Delete / Reassign state
  const [reassign, setReassign] = useState<ReassignState | null>(null)
  const [actionLoading, setActionLoading] = useState(false)

  // View mode
  const [condensed, setCondensed] = useState(true)

  const loadCategories = async () => {
    setLoading(true)
    try {
      const data = await categoriesApi.getAll()
      setCategories(data)
      setError(null)
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to load categories')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadCategories()
  }, [])

  const parentCategories = categories.filter(c => !c.parentId)
  const childCategories = categories.filter(c => c.parentId)

  // Optimistic partial update — the server PUT only touches the keys sent,
  // so every field control can save itself independently.
  const patchCategory = async (id: string, patch: Partial<Category>) => {
    setCategories(prev => prev.map(c => (c.id === id ? { ...c, ...patch } : c)))
    setSaveStatus('saving')
    try {
      await categoriesApi.update(id, patch)
      setSaveStatus('saved')
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to update category')
      await loadCategories()
      setSaveStatus('idle')
    }
  }

  const commitName = (cat: Category) => {
    const draft = (drafts[cat.id] ?? cat.name).trim()
    setDrafts(prev => {
      const next = { ...prev }
      delete next[cat.id]
      return next
    })
    if (!draft || draft === cat.name) return
    patchCategory(cat.id, { name: draft })
  }

  const revertName = (id: string) => {
    setDrafts(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const commitAdd = async (parentId: string | null) => {
    if (addSettled.current) return
    addSettled.current = true
    const name = addDraft.trim()
    setAddingUnder(null)
    setAddDraft('')
    if (!name) return
    const maxSort = categories.length > 0
      ? Math.max(...categories.map(c => c.sortOrder || 0))
      : 0
    const parent = parentId ? categories.find(c => c.id === parentId) : undefined
    const color = parent?.color || PRESET_COLORS[parentCategories.length % PRESET_COLORS.length]
    setSaveStatus('saving')
    try {
      await categoriesApi.create({
        name,
        color,
        parentId: parentId || undefined,
        sortOrder: maxSort + 1,
      })
      await loadCategories()
      setSaveStatus('saved')
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to create category')
      setSaveStatus('idle')
    }
  }

  // Color picker popover: close on outside tap or Escape.
  useEffect(() => {
    if (!colorPickerFor) return
    const onDown = (e: PointerEvent) => {
      if (!(e.target as HTMLElement).closest('[data-color-picker]')) setColorPickerFor(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setColorPickerFor(null)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [colorPickerFor])

  const promptDelete = async (cat: Category) => {
    setActionLoading(true)
    try {
      // Count affected transactions and history rows
      const [allTransactions, allHistory] = await Promise.all([
        transactionsApi.getAll(10000, 0),
        historyApi.getAll({ limit: 10000, offset: 0 }),
      ])
      const txCount = allTransactions.filter(t => t.categoryId === cat.id).length
      const histCount = allHistory.filter(h => h.categoryId === cat.id).length

      if (txCount > 0 || histCount > 0) {
        setError(null)
        setReassign({
          categoryToDelete: cat,
          affectedTransactions: txCount,
          affectedHistory: histCount,
          selectedCategoryId: '',
        })
      } else {
        // No dependents — delete immediately
        await categoriesApi.delete(cat.id)
        await loadCategories()
      }
    } catch (err: any) {
      setError(err?.response?.data?.error || err?.message || 'Failed to delete category')
    } finally {
      setActionLoading(false)
    }
  }

  const executeReassignAndDelete = async () => {
    if (!reassign || !reassign.selectedCategoryId) return
    setActionLoading(true)
    setError(null)
    try {
      const catId = reassign.categoryToDelete.id
      const newCatId = reassign.selectedCategoryId

      // Fetch and update transactions — must preserve ALL fields because
      // the backend PUT /api/transactions/:id does not use COALESCE.
      const allTransactions = await transactionsApi.getAll(10000, 0)
      const txToUpdate = allTransactions.filter(t => t.categoryId === catId)
      const validTx = txToUpdate.filter(t => t.id)
      const nullTx = txToUpdate.filter(t => !t.id)
      if (nullTx.length > 0) {
        console.warn(`Skipping ${nullTx.length} transaction(s) with null id — restart the backend server to auto-fix`)
      }
      for (const t of validTx) {
        await transactionsApi.update(t.id, { ...t, categoryId: newCatId })
      }

      // Fetch and update history rows — COALESCE on the backend means we
      // can safely send only the changed field here.
      const allHistory = await historyApi.getAll({ limit: 10000, offset: 0 })
      const histToUpdate = allHistory.filter(h => h.categoryId === catId)
      await Promise.all(histToUpdate.map(h =>
        historyApi.update(h.id, { categoryId: newCatId })
      ))

      // Delete the category
      await categoriesApi.delete(catId)
      await loadCategories()
      setReassign(null)
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || 'Failed to reassign and delete category'
      console.error('Reassign & Delete error:', err)
      setError(msg)
    } finally {
      setActionLoading(false)
    }
  }

  const handleCategoryAdded = (cat: Category) => {
    setCategories(prev => [...prev, cat])
    if (reassign) {
      setReassign(prev => prev ? { ...prev, selectedCategoryId: cat.id } : null)
    }
  }

  const toggleFlexible = (cat: Category, value: boolean) =>
    patchCategory(cat.id, { isFlexible: value })

  const FLEXIBLE_TIP = "Discretionary spending you could cut if needed. Used by the 'Essentials only' forecast view."

  // Small checkbox toggle for a category row. Narrow categories that inherit
  // flexibility from their broad category show a disabled checked toggle.
  const flexibleToggle = (cat: Category) => {
    const parent = cat.parentId ? categories.find(c => c.id === cat.parentId) : undefined
    const inherited = !cat.isFlexible && !!parent?.isFlexible
    if (inherited) {
      return (
        <span
          className="inline-flex items-center gap-1 text-xs text-gray-400 flex-shrink-0"
          title={`Flexible — inherited from ${parent!.name}`}
        >
          <input type="checkbox" checked disabled className="rounded border-gray-300 text-blue-600" />
          Flexible (broad)
        </span>
      )
    }
    return (
      <label className="inline-flex items-center gap-1 text-xs text-gray-600 cursor-pointer flex-shrink-0">
        <input
          type="checkbox"
          className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          checked={!!cat.isFlexible}
          onChange={e => toggleFlexible(cat, e.target.checked)}
        />
        Flexible
      </label>
    )
  }

  const isFlexibleEffective = (cat: Category): boolean =>
    !!cat.isFlexible || !!(cat.parentId && categories.find(c => c.id === cat.parentId)?.isFlexible)

  const flexibleBadge = <span className="ml-1 text-[9px] px-1 py-0.5 rounded bg-amber-100 text-amber-700 align-middle">Flexible</span>

  // --- Edit-mode field controls (all autosave) ---

  const colorDot = (cat: Category) => (
    <span className="relative flex-shrink-0" data-color-picker>
      <button
        type="button"
        className="w-4 h-4 rounded-full border border-gray-300 inline-block align-middle"
        style={{ backgroundColor: cat.color || '#ccc' }}
        title="Change color"
        onClick={() => setColorPickerFor(colorPickerFor === cat.id ? null : cat.id)}
      />
      {colorPickerFor === cat.id && (
        <div className="absolute z-20 top-6 left-0 bg-white border border-gray-200 rounded-lg shadow-lg p-2 flex gap-1">
          {PRESET_COLORS.map(c => (
            <button
              key={c}
              type="button"
              className={`w-5 h-5 rounded-full border-2 ${cat.color === c ? 'border-gray-900' : 'border-transparent'}`}
              style={{ backgroundColor: c }}
              onClick={() => {
                patchCategory(cat.id, { color: c })
                setColorPickerFor(null)
              }}
            />
          ))}
        </div>
      )}
    </span>
  )

  const nameInput = (cat: Category, extraClass = '') => (
    <input
      type="text"
      className={`form-input text-sm py-1.5 flex-1 min-w-[8rem] ${extraClass}`}
      value={drafts[cat.id] ?? cat.name}
      onChange={e => setDrafts(prev => ({ ...prev, [cat.id]: e.target.value }))}
      onBlur={() => {
        // Escape marks the row to skip this blur — without it the revert
        // wouldn't flush before onBlur commits the old draft.
        if (skipBlurCommit.current === cat.id) {
          skipBlurCommit.current = null
          return
        }
        commitName(cat)
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.currentTarget.blur() // onBlur does the commit — exactly once
        } else if (e.key === 'Escape') {
          skipBlurCommit.current = cat.id
          revertName(cat.id)
          e.currentTarget.blur()
        }
      }}
    />
  )

  const deleteBtn = (cat: Category) => (
    <button
      type="button"
      title="Delete"
      className="w-7 h-7 flex items-center justify-center rounded text-gray-400 hover:text-red-600 hover:bg-red-50 flex-shrink-0"
      onClick={() => promptDelete(cat)}
    >
      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
      </svg>
    </button>
  )

  const narrowSelect = (child: Category) => (
    <select
      className="form-input text-xs py-1.5 w-24 flex-shrink-0"
      value={child.parentId || ''}
      onChange={e => {
        // null clears the parent — undefined would be dropped by JSON and,
        // under the partial-update API, leave parent_id unchanged.
        patchCategory(child.id, { parentId: e.target.value || null })
      }}
    >
      <option value="">— top-level —</option>
      {parentCategories.map(p => (
        <option key={p.id} value={p.id}>{p.name}</option>
      ))}
    </select>
  )

  const narrowRow = (child: Category) => (
    <div key={child.id} className="flex flex-wrap items-center gap-1.5">
      {colorDot(child)}
      {nameInput(child)}
      {deleteBtn(child)}
      {flexibleToggle(child)}
      {narrowSelect(child)}
    </div>
  )

  const addInput = (parentId: string | null, placeholder: string) => (
    <input
      autoFocus
      type="text"
      className="form-input text-sm py-1.5 w-full"
      placeholder={placeholder}
      value={addDraft}
      onChange={e => setAddDraft(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.currentTarget.blur() // onBlur runs commitAdd — settled ref dedupes
        } else if (e.key === 'Escape') {
          addSettled.current = true
          setAddingUnder(null)
          setAddDraft('')
        }
      }}
      onBlur={() => commitAdd(parentId)}
    />
  )

  if (loading && categories.length === 0) {
    return <div className="text-sm text-gray-500">Loading categories…</div>
  }

  return (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-900">Categories</h2>
        <div className="flex items-center gap-3">
          {!condensed && (
            <span className="text-xs text-gray-400">
              {saveStatus === 'saving' ? 'Saving…' : saveStatus === 'saved' ? 'Saved' : ''}
            </span>
          )}
          <button
            onClick={() => setCondensed(v => !v)}
            className="px-3 py-1.5 bg-blue-600 text-white text-sm rounded hover:bg-blue-700 disabled:opacity-50"
            disabled={actionLoading}
          >
            {condensed ? 'Edit' : 'Done'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 bg-red-50 border border-red-200 rounded text-sm text-red-700">
          {error}
        </div>
      )}

      {condensed ? (
        /* Mini card grid — one card per parent + its children */
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {parentCategories.map(parent => {
            const children = childCategories.filter(c => c.parentId === parent.id)
            return (
              <div
                key={parent.id}
                className="bg-gray-50 rounded-lg border border-gray-200 p-3 flex flex-col"
              >
                <div className="flex items-center gap-2 mb-2 pb-1 border-b border-gray-200">
                  <span
                    className="w-3 h-3 rounded-full inline-block"
                    style={{ backgroundColor: parent.color || '#ccc' }}
                  />
                  <span className="text-sm font-bold text-gray-900">{parent.name}</span>
                  {isFlexibleEffective(parent) && flexibleBadge}
                </div>
                {children.length > 0 ? (
                  <div className="flex flex-wrap gap-x-2 gap-y-1">
                    {children.map(child => (
                      <span key={child.id} className="text-xs text-gray-700">
                        {child.name}
                        {isFlexibleEffective(child) && flexibleBadge}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-xs text-gray-400 italic">No sub-categories</span>
                )}
              </div>
            )
          })}
          {/* Orphan children — display as a standalone card */}
          {(() => {
            const orphans = childCategories.filter(c => !parentCategories.find(p => p.id === c.parentId))
            if (orphans.length === 0) return null
            return (
              <div className="bg-red-50 rounded-lg border border-red-200 p-3 flex flex-col">
                <div className="flex items-center gap-2 mb-2 pb-1 border-b border-red-200">
                  <span className="w-3 h-3 rounded-full bg-red-400 inline-block" />
                  <span className="text-sm font-bold text-red-700">Unassigned</span>
                </div>
                <div className="flex flex-wrap gap-x-2 gap-y-1">
                  {orphans.map(child => (
                    <span key={child.id} className="text-xs text-gray-700">
                      {child.name}
                      {isFlexibleEffective(child) && flexibleBadge}
                    </span>
                  ))}
                </div>
              </div>
            )
          })()}
        </div>
      ) : (
        <>
          {/* Edit-mode hint */}
          <p className="text-xs text-gray-500 flex items-center gap-1">
            Edits save automatically. Flexible
            <InfoTip text={FLEXIBLE_TIP} />
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {parentCategories.map(parent => {
              const children = childCategories.filter(c => c.parentId === parent.id)
              return (
                <div key={parent.id} className="bg-gray-50 rounded-lg border border-gray-200 p-3 flex flex-col">
                  {/* Broad header: color, name, delete, flexible */}
                  <div className="flex flex-wrap items-center gap-2 mb-2 pb-2 border-b border-gray-200">
                    {colorDot(parent)}
                    {nameInput(parent, 'font-semibold')}
                    {deleteBtn(parent)}
                    {flexibleToggle(parent)}
                  </div>
                  {/* Narrow rows */}
                  <div className="space-y-1.5 flex-1">
                    {children.map(narrowRow)}
                    {children.length === 0 && (
                      <p className="text-xs text-gray-400 italic py-1">No narrow categories</p>
                    )}
                  </div>
                  {/* Inline add narrow */}
                  <div className="mt-2 pt-2 border-t border-gray-200">
                    {addingUnder === parent.id ? (
                      addInput(parent.id, 'Narrow category name')
                    ) : (
                      <button
                        type="button"
                        className="text-xs text-blue-600 hover:text-blue-800"
                        onClick={() => { addSettled.current = false; setAddingUnder(parent.id); setAddDraft('') }}
                      >
                        + Add narrow category
                      </button>
                    )}
                  </div>
                </div>
              )
            })}

            {/* Orphan narrow categories (broad was deleted) */}
            {(() => {
              const orphans = childCategories.filter(c => !parentCategories.find(p => p.id === c.parentId))
              if (orphans.length === 0) return null
              return (
                <div className="bg-red-50 rounded-lg border border-red-200 p-3 flex flex-col">
                  <div className="flex items-center gap-2 mb-2 pb-2 border-b border-red-200">
                    <span className="w-3 h-3 rounded-full bg-red-400 inline-block" />
                    <span className="text-sm font-bold text-red-700">Unassigned</span>
                  </div>
                  <div className="space-y-1.5">{orphans.map(narrowRow)}</div>
                </div>
              )
            })()}

            {/* Add broad category */}
            <div className="rounded-lg border-2 border-dashed border-gray-300 p-3 flex items-center justify-center min-h-[90px]">
              {addingUnder === 'broad' ? (
                addInput(null, 'Broad category name')
              ) : (
                <button
                  type="button"
                  className="text-sm text-gray-500 hover:text-blue-600"
                  onClick={() => { addSettled.current = false; setAddingUnder('broad'); setAddDraft('') }}
                >
                  + Add broad category
                </button>
              )}
            </div>
          </div>

      {/* Reassignment modal */}
      {reassign && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40 p-4">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 space-y-4">
            <h3 className="text-lg font-semibold text-gray-900">Reassign Transactions</h3>
            <p className="text-sm text-gray-600">
              <strong>{reassign.categoryToDelete.name}</strong> is used by:
            </p>
            <ul className="text-sm text-gray-700 list-disc list-inside">
              {reassign.affectedTransactions > 0 && (
                <li>{reassign.affectedTransactions} budget/forecast transaction{reassign.affectedTransactions !== 1 ? 's' : ''}</li>
              )}
              {reassign.affectedHistory > 0 && (
                <li>{reassign.affectedHistory} history row{reassign.affectedHistory !== 1 ? 's' : ''}</li>
              )}
            </ul>
            <p className="text-sm text-gray-600">Select or create a new category to assign them to:</p>

            {error && (
              <div className="p-2 bg-red-50 border border-red-200 rounded text-xs text-red-700">
                {error}
              </div>
            )}

            <CategorySelector
              categories={categories}
              selectedCategoryId={reassign.selectedCategoryId}
              onChange={(id: string) => setReassign(prev => prev ? { ...prev, selectedCategoryId: id } : null)}
              onCategoryAdded={handleCategoryAdded}
              className="form-input w-full"
            />

            {reassign.selectedCategoryId === reassign.categoryToDelete.id && (
              <p className="text-xs text-red-600">Cannot reassign to the same category being deleted.</p>
            )}

            <div className="flex gap-2 justify-end pt-2">
              <button
                onClick={() => { setReassign(null); setError(null) }}
                className="px-3 py-1.5 bg-white border border-gray-300 text-gray-700 text-sm rounded hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={executeReassignAndDelete}
                disabled={actionLoading || !reassign.selectedCategoryId || reassign.selectedCategoryId === reassign.categoryToDelete.id}
                className="px-3 py-1.5 bg-red-600 text-white text-sm rounded hover:bg-red-700 disabled:opacity-50"
              >
                {actionLoading ? 'Processing…' : 'Reassign & Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  )
}

export default CategoryManager

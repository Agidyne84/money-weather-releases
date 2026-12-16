import React, { useEffect, useRef, useState } from 'react'

interface InfoTipProps {
  text: string
}

/**
 * Small circled-"i" affordance for inline help. Desktop shows the tooltip on
 * hover/focus; touch toggles on tap and closes on a tap outside.
 */
const InfoTip: React.FC<InfoTipProps> = ({ text }) => {
  const [open, setOpen] = useState(false)
  const [flipLeft, setFlipLeft] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLSpanElement>(null)

  // Tap outside closes — pointerdown so it fires before the tap completes.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  // Flip to the left when the bubble would overflow the right edge.
  useEffect(() => {
    if (!open || !tipRef.current) return
    const r = tipRef.current.getBoundingClientRect()
    setFlipLeft(r.right > window.innerWidth - 8)
  }, [open])

  return (
    <span ref={wrapRef} className="relative inline-flex align-middle group">
      <button
        type="button"
        aria-label="More info"
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => {
          if (e.key === 'Escape') setOpen(false)
        }}
        className="inline-flex items-center justify-center w-[14px] h-[14px] rounded-full border border-gray-400 text-gray-400 hover:text-gray-500 hover:border-gray-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <span className="text-[9px] leading-none font-semibold">i</span>
      </button>
      <span
        ref={tipRef}
        role="tooltip"
        className={`absolute z-50 top-full mt-1.5 w-max max-w-[260px] px-2.5 py-1.5 rounded-md bg-gray-900 text-white text-xs leading-snug shadow-lg transition-opacity ${
          flipLeft ? 'right-0' : 'left-1/2 -translate-x-1/2'
        } ${
          open ? 'opacity-100' : 'opacity-0 pointer-events-none'
        } group-hover:opacity-100 group-focus-within:opacity-100`}
      >
        {text}
      </span>
    </span>
  )
}

export default InfoTip

import { useEffect } from 'react'

// yeeet.dev counts views of its home, mascot, promo and sign-in pages, without
// cookies. The dashboard and device sign-in are never reported, and neither is
// anything of an instance somebody else hosts.
const COUNTER =
  'https://app.bloodhog.com/t.js?k=bhp_ywWu4f41gw-z_cr3rXnbrVjblyWnbs0OPC3YHAfnZs8'

type Counter = { capture: (name: string) => void; page: () => void }
declare global {
  interface Window {
    bloodhog?: Counter | Array<[string]>
  }
}

// With this in place, a script that arrives late stops at once.
const off: Counter = { capture() {}, page() {} }
let counting = false

function show() {
  counting = true
  const counter = window.bloodhog
  if (counter === off) window.bloodhog = [['page']]
  else if (counter && !Array.isArray(counter)) counter.page()
  if (counter || window.location.hostname !== 'yeeet.dev') return

  window.bloodhog = [['page']]
  // The script also reports uncaught errors. Those of the console stay here.
  for (const type of ['error', 'unhandledrejection']) {
    window.addEventListener(
      type,
      (event) => {
        if (!counting) event.stopImmediatePropagation()
      },
      true,
    )
  }
  const tag = document.createElement('script')
  tag.referrerPolicy = 'no-referrer'
  tag.dataset.manual = ''
  tag.text = `(async u=>{try{await fetch(u,{referrerPolicy:"no-referrer"});await import(u)}catch{}})("${COUNTER}")`
  document.head.append(tag)
}

function hide() {
  counting = false
  if (Array.isArray(window.bloodhog)) window.bloodhog = off
}

/** For public pages only: counts a view while the component is on screen. */
export function useCountedPage() {
  useEffect(() => {
    show()
    return hide
  }, [])
}

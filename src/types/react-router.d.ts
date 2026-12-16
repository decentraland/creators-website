import type { NavigateOptions, To } from 'react-router'

// Under BrowserRouter `navigate` never returns a promise; the stock type also covers data routers.
declare module 'react-router' {
  interface NavigateFunction {
    (to: To, options?: NavigateOptions): void
    (delta: number): void
  }
}

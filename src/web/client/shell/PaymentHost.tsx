import { createContext, type ReactNode, useState } from 'react'
import { PaymentChrome, type PaymentChromeProps } from './PaymentChrome.tsx'

type Presentation = Omit<PaymentChromeProps, 'children'>
export const PaymentPresenter = createContext<(value: Presentation | null) => void>(() => {})

/** The active app can identify a request. Only the owner's shell renders its terms and decision controls. */
export function PaymentHost({ children }: { children: ReactNode }) {
  const [payment, present] = useState<Presentation | null>(null)
  return (
    <PaymentPresenter.Provider value={present}>
      <PaymentChrome {...(payment ?? { request: null })}>{children}</PaymentChrome>
    </PaymentPresenter.Provider>
  )
}

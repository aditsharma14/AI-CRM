// Email verification screens: the "check your email" notice with a resend button, and the page the emailed link opens.
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { apiErrorMessage } from '../../lib/utils.js'

const linkClasses = 'text-primary'

/**
 * Shown after registering, and under a sign-in refused as unconfirmed. The API answers a resend the same whether or not
 * the address has an account, and a request inside the one-minute cooldown sends nothing, so the wording promises neither.
 * @param {{ email: string }} props
 * @returns {import('react').ReactElement}
 */
export function CheckEmail({ email }) {
  const resend = useMutation({ mutationFn: () => api.post('/auth/resend-verification', { email }) })
  return (
    <div role="status" className="text-center text-sm">
      <h1 className="mb-2 font-serif text-lg font-semibold">Check your email</h1>
      <p className="mb-4">
        We sent a mail to {email}. Open it to finish signing up (a confirmation link works once and expires in 24
        hours). If you already had an account, the mail says so.
      </p>
      {resend.isSuccess ? (
        <p className="mb-4 text-muted">If that link was lost, a new one is on its way (one every minute at most).</p>
      ) : (
        <Button type="button" variant="secondary" disabled={resend.isPending} onClick={() => resend.mutate()}>
          {resend.isPending ? 'Sending…' : 'Send the link again'}
        </Button>
      )}
      {resend.isError && <ErrorAlert message={apiErrorMessage(resend.error)} />}
      <p className="mt-4">
        <Link to="/login" className={linkClasses}>
          Back to sign in
        </Link>
      </p>
    </div>
  )
}

/**
 * The page the link opens (`/verify-email?token=…`). The token is sent once on arrival; a reload would find it spent,
 * so the result stays on screen instead of being retried.
 * @returns {import('react').ReactElement}
 */
export function VerifyEmailPage() {
  const [params] = useSearchParams()
  const token = params.get('token')
  const verify = useMutation({ mutationFn: (/** @type {string} */ t) => api.post('/auth/verify-email', { token: t }) })
  const started = useRef(false)
  useEffect(() => {
    if (token && !started.current) {
      started.current = true
      verify.mutate(token)
    }
  }, [token, verify])

  if (!token || verify.isError) {
    return (
      <div className="text-center">
        <h1 className="mb-2 font-serif text-lg font-semibold">This link doesn’t work</h1>
        <p className="mb-4 text-sm text-muted">
          {token ? apiErrorMessage(verify.error) : 'The link is missing its token.'} Sign in to ask for a new one.
        </p>
        <Link to="/login" className={linkClasses}>
          Go to sign in
        </Link>
      </div>
    )
  }
  if (verify.isSuccess) {
    return (
      <div role="status" className="text-center">
        <h1 className="mb-2 font-serif text-lg font-semibold">Email confirmed</h1>
        <p className="mb-4 text-sm text-muted">Your address is confirmed. You can sign in now.</p>
        <Link to="/login" className={linkClasses}>
          Go to sign in
        </Link>
      </div>
    )
  }
  return (
    <p role="status" className="text-center text-sm text-muted">
      Confirming your email…
    </p>
  )
}

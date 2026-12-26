// Email verification screens: the "check your email" notice with a resend button, and the page the emailed link opens.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Link, useSearchParams } from 'react-router-dom'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { apiErrorMessage } from '../../lib/utils.js'
import { verifyEmailSchema } from '../../schemas/auth.js'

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
        We sent a mail to {email}. Open it and enter the password you chose to finish signing up (the link works once
        and expires in 24 hours). If you already had an account, the mail says so.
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
 * Under a refused sign-in. The refusal is the same for a wrong password and an address nobody confirmed, so this is offered
 * for every refusal, and the API answers it the same for every address (nothing says whether a link was sent).
 * @param {{ email: string }} props
 * @returns {import('react').ReactElement}
 */
export function ResendOffer({ email }) {
  const resend = useMutation({ mutationFn: () => api.post('/auth/resend-verification', { email }) })
  if (resend.isSuccess) {
    return (
      <p role="status" className="mb-4 text-sm text-muted">
        If that address has a sign-up waiting for its link, a new one is on its way (one every minute at most).
      </p>
    )
  }
  return (
    <p className="mb-4 text-sm text-muted">
      Signed up but never confirmed?{' '}
      <button
        type="button"
        className="text-primary underline underline-offset-2"
        disabled={resend.isPending}
        onClick={() => resend.mutate()}
      >
        Send the confirmation link again
      </button>
    </p>
  )
}

/**
 * The page the link opens (`/verify-email?token=…`). The link alone confirms nothing: it asks for the password the sign-up
 * was made with, so someone who registered an address that is not theirs cannot have it confirmed by its owner (ADR 0044).
 * Nothing is sent on arrival (a mail scanner that opens the link spends nothing).
 * @returns {import('react').ReactElement}
 */
export function VerifyEmailPage() {
  const [params] = useSearchParams()
  const token = params.get('token')
  const verify = useMutation({
    mutationFn: (/** @type {{ token: string, password: string }} */ body) => api.post('/auth/verify-email', body),
  })
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(verifyEmailSchema) })

  if (!token) {
    return (
      <div className="text-center">
        <h1 className="mb-2 font-serif text-lg font-semibold">This link doesn’t work</h1>
        <p className="mb-4 text-sm text-muted">The link is missing its token. Sign in to ask for a new one.</p>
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
    <form onSubmit={handleSubmit((values) => verify.mutate({ token, password: values.password }))}>
      <h1 className="mb-2 text-center font-serif text-lg font-semibold">Confirm your email</h1>
      <p className="mb-4 text-center text-sm text-muted">Enter the password you chose when you signed up.</p>
      <ErrorAlert message={verify.isError ? apiErrorMessage(verify.error) : null} />
      <FormField label="Password" htmlFor="verify-password" error={errors.password}>
        <input
          id="verify-password"
          type="password"
          autoComplete="current-password"
          className={inputClasses(errors.password)}
          {...register('password')}
        />
      </FormField>
      <Button type="submit" disabled={verify.isPending} className="w-full">
        {verify.isPending ? 'Confirming…' : 'Confirm email'}
      </Button>
      {verify.isError && (
        <p className="mt-4 text-center text-sm text-muted">
          The link may be spent or expired, or it is not yours to confirm.{' '}
          <Link to="/login" className={linkClasses}>
            Sign in to ask for a new one
          </Link>
        </p>
      )}
    </form>
  )
}

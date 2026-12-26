// Forgot-password and reset-password pages (split out of AuthPages.jsx).
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { useAppConfig, useMutationError } from '../../hooks.js'
import { PASSWORD_HINT } from '../../lib/password.js'
import { forgotSchema, resetSchema } from '../../schemas/auth.js'

const linkClasses = 'text-primary'

export function ForgotPasswordPage() {
  const { emailEnabled, isLoading } = useAppConfig()
  const send = useMutation({ mutationFn: (values) => api.post('/auth/forgot-password', values) })
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(forgotSchema) })

  if (isLoading) return null
  if (!emailEnabled) {
    return (
      <div className="text-center text-sm">
        <h1 className="mb-2 font-serif text-lg font-semibold">Password reset isn’t available yet</h1>
        <p className="mb-4 text-muted">
          This deployment can&apos;t send email, so there&apos;s no way to get you a reset link. Ask your
          organization&apos;s owner for help.
        </p>
        <Link to="/login" className={linkClasses}>
          Back to sign in
        </Link>
      </div>
    )
  }

  if (send.isSuccess) {
    // The API answers the same whether or not the email has an account, and so does this.
    return (
      <div role="status" className="text-center text-sm">
        <p className="mb-4">
          If an account exists for {send.variables.email}, we&apos;ve sent it a link to reset the password. The link
          works once and expires in 15 minutes.
        </p>
        <Link to="/login" className={linkClasses}>
          Back to sign in
        </Link>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit((values) => send.mutate(values))}>
      <h1 className="mb-4 font-serif text-lg font-semibold">Reset your password</h1>
      <ErrorAlert error={send.error} />
      <FormField label="Email" htmlFor="email" error={errors.email}>
        <input id="email" type="email" className={inputClasses(errors.email)} {...register('email')} />
      </FormField>
      <Button type="submit" disabled={send.isPending} className="w-full">
        {send.isPending ? 'Sending…' : 'Send reset link'}
      </Button>
      <p className="mt-4 text-center text-sm">
        <Link to="/login" className={linkClasses}>
          Back to sign in
        </Link>
      </p>
    </form>
  )
}

/** The missing-token and expired-token states: both end at a fresh email. */
function ResetLinkProblem({ title, children }) {
  return (
    <div className="text-center">
      <h1 className="mb-2 font-serif text-lg font-semibold">{title}</h1>
      <p className="mb-4 text-sm text-muted">{children}</p>
      <Link to="/forgot-password" className={linkClasses}>
        Request a new link
      </Link>
    </div>
  )
}

export function ResetPasswordPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  // Read once, then taken out of the address bar below; the form keeps it in state.
  const [token] = useState(() => searchParams.get('token'))
  useEffect(() => {
    // A token left in the URL lives on in history, synced tabs, screenshots and the Referer of any link followed
    // from here. replaceState removes it without a navigation (no re-render, no new history entry).
    if (new URLSearchParams(window.location.search).has('token')) {
      window.history.replaceState(window.history.state, '', window.location.pathname)
    }
  }, [])

  const [showPasswords, setShowPasswords] = useState(false)
  const reset = useMutation({
    mutationFn: (password) => api.post('/auth/reset-password', { token, password }),
    // The API says more when the address is still unconfirmed (the user can't sign in until it is, and may need a new link).
    onSuccess: (res) =>
      navigate('/login', {
        replace: true,
        state: { notice: res?.data?.data?.message ?? 'Password changed. Sign in with your new password.' },
      }),
  })
  const resetError = useMutationError(reset)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(resetSchema) })

  if (!token) {
    return (
      <ResetLinkProblem title="This reset link is incomplete">
        Open the link from your email again, or ask for a new one.
      </ResetLinkProblem>
    )
  }
  if (resetError.error?.response?.data?.error?.code === 'INVALID_RESET_TOKEN') {
    return (
      <ResetLinkProblem title="This reset link has expired">
        Reset links work once and expire after 15 minutes. Ask for a new one and use it within that time.
      </ResetLinkProblem>
    )
  }

  // A 400 on the password (the server's rule changed, say) shows under the field; anything else in the alert.
  const { fieldErrors, message } = resetError.forFields(['password'])
  const inputType = showPasswords ? 'text' : 'password'

  return (
    <form onSubmit={handleSubmit((values) => reset.mutate(values.password))}>
      <h1 className="mb-4 font-serif text-lg font-semibold">Choose a new password</h1>
      <ErrorAlert message={message} />
      <FormField
        label="New password"
        htmlFor="new-password"
        error={errors.password ?? fieldErrors.password}
        hint={PASSWORD_HINT}
      >
        <input
          id="new-password"
          type={inputType}
          autoComplete="new-password"
          className={inputClasses(errors.password ?? fieldErrors.password)}
          {...register('password')}
        />
      </FormField>
      <FormField label="Confirm new password" htmlFor="confirm-password" error={errors.confirmPassword}>
        <input
          id="confirm-password"
          type={inputType}
          autoComplete="new-password"
          className={inputClasses(errors.confirmPassword)}
          {...register('confirmPassword')}
        />
      </FormField>
      <button
        type="button"
        aria-pressed={showPasswords}
        onClick={() => setShowPasswords((shown) => !shown)}
        className="-mt-2 mb-4 text-sm text-primary"
      >
        Show passwords
      </button>
      <Button type="submit" disabled={reset.isPending} className="w-full">
        {reset.isPending ? 'Saving…' : 'Set new password'}
      </Button>
    </form>
  )
}

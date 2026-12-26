// Login, RegisterOrg, AcceptInvite, ForgotPassword and ResetPassword forms.
import { zodResolver } from '@hookform/resolvers/zod'
import { useCallback, useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'

import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { Toast } from '../../components/Toast.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { useSession } from '../../context/useSession.js'
import { useAppConfig, useDemoAccounts } from '../../hooks.js'
import { demoUi } from '../../lib/demo.js'
import { PASSWORD_HINT } from '../../lib/password.js'
import { apiErrorMessage } from '../../lib/utils.js'
import { acceptInviteSchema, loginSchema, registerSchema } from '../../schemas/auth.js'
import { CheckEmail, ResendOffer } from './VerifyEmailPages.jsx'

const linkClasses = 'text-primary'

export function LoginPage() {
  const { login } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const { emailEnabled } = useAppConfig()
  const { SignIn: DemoSignIn } = demoUi()
  const demoAccounts = useDemoAccounts(Boolean(DemoSignIn))
  const [serverError, setServerError] = useState(null)
  // The address of a refused sign-in: with email on, the refusal also offers the confirmation mail again, for every refusal.
  const [refusedEmail, setRefusedEmail] = useState(null)
  // A page that sends the user here (e.g. after a password reset) can pass a one-time notice in router state.
  const [notice, setNotice] = useState(() => location.state?.notice ?? null)
  const dismissNotice = useCallback(() => setNotice(null), [])
  useEffect(() => {
    // Drop it from history, so a reload or Back doesn't show it again.
    if (location.state?.notice)
      navigate(location.pathname, { replace: true, state: { ...location.state, notice: null } })
  }, [location, navigate])
  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(loginSchema) })

  const onSubmit = async (values) => {
    setServerError(null)
    setRefusedEmail(null)
    try {
      await login(values)
      navigate(location.state?.from?.pathname ?? '/', { replace: true })
    } catch (err) {
      setServerError(apiErrorMessage(err))
      if (err?.response?.data?.error?.code === 'INVALID_CREDENTIALS') setRefusedEmail(values.email)
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      {DemoSignIn && <DemoSignIn />}
      {demoAccounts.length > 0 && (
        <div className="mb-4" role="group" aria-label="Try the demo">
          <p className="mb-2 text-sm text-muted">This is a demo with sample data. Fill the form as:</p>
          <div className="flex gap-2">
            {demoAccounts.map((a) => (
              <Button
                key={a.role}
                type="button"
                variant="secondary"
                onClick={() => {
                  setValue('email', a.email, { shouldValidate: true })
                  setValue('password', a.password, { shouldValidate: true })
                }}
              >
                Try as {a.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      <ErrorAlert message={serverError} />
      {emailEnabled && refusedEmail && <ResendOffer email={refusedEmail} />}
      <FormField label="Email" htmlFor="email" error={errors.email}>
        <input id="email" type="email" className={inputClasses(errors.email)} {...register('email')} />
      </FormField>
      <FormField label="Password" htmlFor="password" error={errors.password}>
        <input id="password" type="password" className={inputClasses(errors.password)} {...register('password')} />
      </FormField>
      {/* Without email (S2.6) a reset link can't reach anyone, so don't offer one. */}
      {emailEnabled && (
        <p className="-mt-2 mb-4 text-right text-sm">
          <Link to="/forgot-password" className={linkClasses}>
            Forgot password?
          </Link>
        </p>
      )}
      <Button type="submit" disabled={isSubmitting} className="w-full">
        {isSubmitting ? 'Signing in…' : 'Sign in'}
      </Button>
      <Toast message={notice} onDismiss={dismissNotice} />
      <p className="mt-4 text-center text-sm text-muted">
        New organization?{' '}
        <Link to="/register" className="text-primary underline underline-offset-2">
          Create one
        </Link>
      </p>
    </form>
  )
}

export function RegisterOrgPage() {
  const { registerOrg } = useSession()
  const navigate = useNavigate()
  const [serverError, setServerError] = useState(null)
  const [sentTo, setSentTo] = useState(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(registerSchema) })

  const onSubmit = async (values) => {
    setServerError(null)
    try {
      const result = await registerOrg(values)
      if (result.verificationRequired) return setSentTo(values.email)
      navigate('/', { replace: true })
    } catch (err) {
      setServerError(apiErrorMessage(err))
    }
  }

  if (sentTo) return <CheckEmail email={sentTo} />

  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      <ErrorAlert message={serverError} />
      <FormField label="Organization name" htmlFor="orgName" error={errors.orgName}>
        <input id="orgName" className={inputClasses(errors.orgName)} {...register('orgName')} />
      </FormField>
      <FormField label="Your name" htmlFor="name" error={errors.name}>
        <input id="name" className={inputClasses(errors.name)} {...register('name')} />
      </FormField>
      <FormField label="Email" htmlFor="email" error={errors.email}>
        <input id="email" type="email" className={inputClasses(errors.email)} {...register('email')} />
      </FormField>
      <FormField label="Password" htmlFor="password" error={errors.password} hint={PASSWORD_HINT}>
        <input id="password" type="password" className={inputClasses(errors.password)} {...register('password')} />
      </FormField>
      <Button type="submit" disabled={isSubmitting} className="w-full">
        {isSubmitting ? 'Creating…' : 'Create organization'}
      </Button>
      <p className="mt-4 text-center text-sm text-muted">
        Already have an account?{' '}
        <Link to="/login" className="text-primary underline underline-offset-2">
          Sign in
        </Link>
      </p>
    </form>
  )
}

export function AcceptInvitePage() {
  const { acceptInvite } = useSession()
  const navigate = useNavigate()
  const { token } = useParams()
  const [serverError, setServerError] = useState(null)
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({ resolver: zodResolver(acceptInviteSchema) })

  const onSubmit = async (values) => {
    setServerError(null)
    try {
      await acceptInvite({ ...values, token })
      navigate('/', { replace: true })
    } catch (err) {
      setServerError(apiErrorMessage(err))
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      <ErrorAlert message={serverError} />
      <FormField label="Your name" htmlFor="name" error={errors.name}>
        <input id="name" className={inputClasses(errors.name)} {...register('name')} />
      </FormField>
      <FormField label="Choose a password" htmlFor="password" error={errors.password} hint={PASSWORD_HINT}>
        <input id="password" type="password" className={inputClasses(errors.password)} {...register('password')} />
      </FormField>
      <Button type="submit" disabled={isSubmitting} className="w-full">
        {isSubmitting ? 'Joining…' : 'Accept invite'}
      </Button>
    </form>
  )
}

// The recovery pages live in RecoveryPages.jsx; they stay importable from here.
export { ForgotPasswordPage, ResetPasswordPage } from './RecoveryPages.jsx'

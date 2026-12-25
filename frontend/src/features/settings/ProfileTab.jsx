// Settings → Profile: your name and password.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { useNavigate } from 'react-router-dom'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { useSession } from '../../context/useSession.js'
import { useMutationError } from '../../hooks.js'
import { PASSWORD_HINT } from '../../lib/password.js'
import { passwordSchema, profileSchema } from '../../schemas/org.js'

export default function ProfileTab() {
  const { user, updateLocalUser, logout } = useSession()
  const navigate = useNavigate()
  const [savedName, setSavedName] = useState(false)

  const profileForm = useForm({ resolver: zodResolver(profileSchema), defaultValues: { name: user?.name ?? '' } })
  const updateProfile = useMutation({
    mutationFn: async (values) => (await api.patch('/org/me', values)).data.data,
    onMutate: () => setSavedName(false),
    onSuccess: (updatedUser) => {
      updateLocalUser({ name: updatedUser.name })
      setSavedName(true)
    },
  })

  const passwordForm = useForm({ resolver: zodResolver(passwordSchema) })
  const changePassword = useMutation({
    mutationFn: (values) => api.patch('/org/me/password', values),
    // The server refuses every token signed before the change, this device's included: say so and sign in again.
    onSuccess: async () => {
      passwordForm.reset()
      await logout()
      navigate('/login', { replace: true, state: { notice: 'Password changed. Sign in with your new password.' } })
    },
  })

  const nameError = useMutationError(updateProfile)
  // A 400 on one of the password fields shows under that field; anything else goes in the alert.
  const passwordError = useMutationError(changePassword).forFields([
    'currentPassword',
    'newPassword',
    'confirmPassword',
  ])
  const passwordFieldError = (field) => passwordForm.formState.errors[field] ?? passwordError.fieldErrors[field]

  return (
    <div className="flex max-w-md flex-col gap-8">
      <form onSubmit={profileForm.handleSubmit((v) => updateProfile.mutate(v))}>
        <h2 className="mb-4 font-serif text-lg font-semibold">Your name</h2>
        <FormField label="Name" error={profileForm.formState.errors.name}>
          <input className={inputClasses(profileForm.formState.errors.name)} {...profileForm.register('name')} />
        </FormField>
        <ErrorAlert message={nameError.message} />
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={updateProfile.isPending}>
            Save name
          </Button>
          {savedName && <span className="text-sm text-success">Saved.</span>}
        </div>
      </form>

      <form onSubmit={passwordForm.handleSubmit((v) => changePassword.mutate(v))}>
        <h2 className="mb-4 font-serif text-lg font-semibold">Change password</h2>
        <FormField label="Current password" error={passwordFieldError('currentPassword')}>
          <input
            type="password"
            className={inputClasses(passwordFieldError('currentPassword'))}
            {...passwordForm.register('currentPassword')}
          />
        </FormField>
        <FormField label="New password" error={passwordFieldError('newPassword')} hint={PASSWORD_HINT}>
          <input
            type="password"
            className={inputClasses(passwordFieldError('newPassword'))}
            {...passwordForm.register('newPassword')}
          />
        </FormField>
        <FormField label="Confirm new password" error={passwordFieldError('confirmPassword')}>
          <input
            type="password"
            className={inputClasses(passwordFieldError('confirmPassword'))}
            {...passwordForm.register('confirmPassword')}
          />
        </FormField>
        <ErrorAlert message={passwordError.message} />
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={changePassword.isPending}>
            Change password
          </Button>
        </div>
      </form>
    </div>
  )
}
